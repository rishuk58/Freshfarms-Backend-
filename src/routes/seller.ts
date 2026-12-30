import { Router } from 'express'
import { query, queryOne, execute } from '../db'
import { uid, parseJson } from '../utils/helpers'
import { authRequired, loadSeller } from '../middleware/auth'
import { notifyAdmins } from '../utils/notify'

const router = Router()
const sellerAuth = [authRequired(['seller']), loadSeller]

/* ------------------------ seller applications -------------------------- */

// POST /api/seller/applications — public (replaces saveSellerApp / /become-seller)
router.post('/applications', async (req, res) => {
  const b = req.body || {}
  if (!b.applicantName?.trim() || !b.businessName?.trim() || !b.businessEmail) {
    return res.status(400).json({ error: 'Name, business name and email are required' })
  }
  const dup = await queryOne('SELECT id FROM seller_applications WHERE business_email = ? AND status = ?', [b.businessEmail, 'pending'])
  if (dup) return res.status(409).json({ error: 'An application with this email is already pending' })
  const id = uid()
  await execute(
    `INSERT INTO seller_applications (id, applicant_name, business_name, business_email, phone,
       business_type, categories_focus, city, state, description, documents, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, 'pending')`,
    [id, b.applicantName.trim(), b.businessName.trim(), b.businessEmail,
     b.phone || '', b.businessType || '', JSON.stringify(b.categoriesFocus || []),
     b.city || '', b.state || '', b.description || '', JSON.stringify(b.documents || [])])
  notifyAdmins('seller_application', `New seller application: ${b.businessName}`,
    `${b.applicantName} · ${b.businessEmail}`, '/admin/sellers')
  res.status(201).json({ application: { id, status: 'pending' } })
})

// GET /api/seller/applications?email= — public status lookup for applicants
router.get('/applications', async (req, res) => {
  const email = String(req.query.email || '').trim()
  if (!email) return res.status(400).json({ error: 'email query param required' })
  const rows = await query(
    'SELECT id, business_name, applicant_name, business_email, phone, business_type, categories_focus, city, state, description, documents, status, reason, created_at FROM seller_applications WHERE business_email = ? ORDER BY created_at DESC',
    [email]
  )
  res.json({ applications: rows.map((a) => ({ ...a, categories_focus: parseJson(a.categories_focus, []), documents: parseJson(a.documents, []) })) })
})

/* ----------------------------- seller settings -------------------------- */

router.get('/settings', ...sellerAuth, async (req, res) => {
  res.json({ settings: parseJson(req.seller.settings, {}) })
})

router.patch('/settings', ...sellerAuth, async (req, res) => {
  const b = req.body || {}
  // profile fields
  const profileFields = ['business_name', 'owner_name', 'phone', 'business_type', 'website', 'location'] as const
  const sets: string[] = []
  const params: any[] = []
  const map: Record<string, string> = {
    name: 'business_name', businessName: 'business_name', ownerName: 'owner_name',
    phone: 'phone', businessType: 'business_type', website: 'website', location: 'location',
  }
  for (const [k, col] of Object.entries(map)) {
    if (b[k] !== undefined) { sets.push(`${col} = ?`); params.push(b[k]) }
  }
  if (b.categoriesFocus !== undefined) { sets.push('categories_focus = ?'); params.push(JSON.stringify(b.categoriesFocus)) }
  if (b.pickupAddress !== undefined) { sets.push('pickup_address = ?'); params.push(JSON.stringify(b.pickupAddress)) }
  if (b.returnAddress !== undefined) { sets.push('return_address = ?'); params.push(JSON.stringify(b.returnAddress)) }
  if (b.bankDetails !== undefined) { sets.push('bank_details = ?'); params.push(JSON.stringify(b.bankDetails)) }
  if (b.notificationPrefs !== undefined || b.settings !== undefined) {
    const merged = { ...parseJson(req.seller.settings, {}), ...(b.notificationPrefs || b.settings || {}) }
    sets.push('settings = ?'); params.push(JSON.stringify(merged))
  }
  if (sets.length) {
    params.push(req.seller.id)
    await execute(`UPDATE sellers SET ${sets.join(', ')} WHERE id = ?`, params)
  }
  const updated = await queryOne('SELECT * FROM sellers WHERE id = ?', [req.seller.id])
  const { password_hash, credential_token, ...safe } = updated
  res.json({ seller: safe })
})

/* ------------------------------- inventory ------------------------------ */

// GET /api/seller/inventory — products with stock + recent adjustment log
router.get('/inventory', ...sellerAuth, async (req, res) => {
  const products = await query('SELECT * FROM products WHERE seller_id = ?', [req.seller.id])
  const log = await query(
    'SELECT * FROM inventory_log WHERE seller_id = ? ORDER BY created_at DESC LIMIT 100', [req.seller.id])
  res.json({
    products: products.map((p) => ({
      ...p, price: Number(p.price), mrp: Number(p.mrp), stock: Number(p.stock),
      gallery: parseJson(p.gallery, []), ingredients: parseJson(p.ingredients, []),
      allergens: parseJson(p.allergens, []), nutrition: parseJson(p.nutrition, null),
      is_new: !!p.is_new, featured: !!p.featured,
    })),
    log,
  })
})

// PATCH /api/seller/inventory/:productId — { variantLabel?, delta? | stock?, price? }
// For products with variants[], stock changes must target a variantLabel;
// product.stock is then kept as the sum of variant stocks.
router.patch('/inventory/:productId', ...sellerAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ? AND seller_id = ?', [req.params.productId, req.seller.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  const { delta, stock, price, variantLabel = '' } = req.body || {}

  const variants: any[] = parseJson(p.variants, [])
  const hasVariants = Array.isArray(variants) && variants.length > 0
  const wantsStockChange = stock !== undefined || delta !== undefined

  if (hasVariants && wantsStockChange) {
    if (!variantLabel) return res.status(400).json({ error: 'variantLabel is required — this product has variants' })
    const v = variants.find((x: any) => x.label === variantLabel)
    if (!v) return res.status(404).json({ error: `Variant "${variantLabel}" not found` })
    v.stock = stock !== undefined ? Math.max(0, Number(stock)) : Math.max(0, Number(v.stock ?? 0) + Number(delta))
    const newStock = variants.reduce((s: number, x: any) => s + Number(x.stock ?? 0), 0)
    const sets = ['stock = ?', 'variants = ?']
    const params: any[] = [newStock, JSON.stringify(variants)]
    if (price !== undefined) { sets.push('price = ?'); params.push(Number(price)) }
    params.push(p.id)
    await execute(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`, params)
    await execute(
      'INSERT INTO inventory_log (seller_id, product_id, variant_label, delta, stock_after, note) VALUES (?,?,?,?,?,?)',
      [req.seller.id, p.id, variantLabel, newStock - Number(p.stock), newStock, 'Manual adjustment'])
    const updated = await queryOne('SELECT * FROM products WHERE id = ?', [p.id])
    return res.json({ product: { ...updated, variants, price: Number(updated.price), mrp: Number(updated.mrp), stock: Number(updated.stock) } })
  }
  if (hasVariants && !wantsStockChange) {
    // price-only change on a variant product — still allowed at product level
  }

  let newStock = Number(p.stock)
  if (stock !== undefined) newStock = Math.max(0, Number(stock))
  else if (delta !== undefined) newStock = Math.max(0, newStock + Number(delta))
  const sets: string[] = ['stock = ?']
  const params: any[] = [newStock]
  if (price !== undefined) { sets.push('price = ?'); params.push(Number(price)) }
  params.push(p.id)
  await execute(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`, params)
  await execute(
    'INSERT INTO inventory_log (seller_id, product_id, variant_label, delta, stock_after, note) VALUES (?,?,?,?,?,?)',
    [req.seller.id, p.id, variantLabel, newStock - Number(p.stock), newStock, 'Manual adjustment'])
  const updated = await queryOne('SELECT * FROM products WHERE id = ?', [p.id])
  res.json({ product: { ...updated, price: Number(updated.price), mrp: Number(updated.mrp), stock: Number(updated.stock) } })
})

/* ------------------------------- finance -------------------------------- */

router.get('/finance/transactions', ...sellerAuth, async (req, res) => {
  const { from, to, type, status } = req.query as any
  const where = ['seller_id = ?']
  const params: any[] = [req.seller.id]
  if (from) { where.push('created_at >= ?'); params.push(from) }
  if (to) { where.push('created_at <= ?'); params.push(`${to} 23:59:59`) }
  if (type) { where.push('type = ?'); params.push(type) }
  if (status) { where.push('status = ?'); params.push(status) }
  const rows = await query(
    `SELECT * FROM transactions WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 1000`, params)
  res.json({
    transactions: rows.map((t) => ({
      ...t, gross: Number(t.gross), commission: Number(t.commission), net: Number(t.net),
    })),
  })
})

router.get('/finance/summary', ...sellerAuth, async (req, res) => {
  const txns = await query('SELECT * FROM transactions WHERE seller_id = ?', [req.seller.id])
  const gross = txns.filter((t) => t.type === 'sale').reduce((s, t) => s + Number(t.gross), 0)
  const commission = txns.filter((t) => t.type === 'commission').reduce((s, t) => s + Math.abs(Number(t.net)), 0)
  const refunds = txns.filter((t) => t.type === 'refund').reduce((s, t) => s + Math.abs(Number(t.net)), 0)
  const payouts = txns.filter((t) => t.type === 'payout').reduce((s, t) => s + Math.abs(Number(t.net)), 0)
  res.json({
    summary: {
      grossSales: gross, commission, refunds,
      netBalance: gross - commission - refunds - payouts,
      estimatedPayout: gross - commission - refunds - payouts,
      paidOut: payouts,
    },
  })
})

router.get('/finance/export.csv', ...sellerAuth, async (req, res) => {
  const rows = await query('SELECT * FROM transactions WHERE seller_id = ? ORDER BY created_at DESC', [req.seller.id])
  const esc = (v: any) => `"${String(v ?? '').replaceAll('"', '""')}"`
  const csv = [
    'Date,Type,Reference,Description,Gross,Commission,Net,Status',
    ...rows.map((t) => [
      t.created_at, t.type, t.order_id || '', t.description || '',
      t.gross, t.commission, t.net, t.status,
    ].map(esc).join(',')),
  ].join('\n')
  res.setHeader('Content-Type', 'text/csv')
  res.setHeader('Content-Disposition', `attachment; filename="finance-${req.seller.id}.csv"`)
  res.send(csv)
})

/* ------------------------------ analytics -------------------------------- */

router.get('/analytics', ...sellerAuth, async (req, res) => {
  const items = await query(
    `SELECT i.*, o.created_at AS order_date, o.status AS order_status
     FROM order_items i JOIN orders o ON o.id = i.order_id
     WHERE i.seller_id = ? ORDER BY o.created_at DESC`, [req.seller.id])
  const delivered = items.filter((i) => i.fulfilment_status === 'delivered')
  const revenue = delivered.reduce((s, i) => s + Number(i.unit_price) * i.qty, 0)
  const byStatus: Record<string, number> = {}
  for (const i of items) byStatus[i.fulfilment_status] = (byStatus[i.fulfilment_status] || 0) + 1
  // monthly buckets
  const monthly: Record<string, { revenue: number; orders: number }> = {}
  for (const i of delivered) {
    const d = new Date(i.order_date)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    monthly[key] = monthly[key] || { revenue: 0, orders: 0 }
    monthly[key].revenue += Number(i.unit_price) * i.qty
    monthly[key].orders += 1
  }
  res.json({
    analytics: {
      totalOrders: new Set(items.map((i) => i.order_id)).size,
      totalRevenue: revenue,
      pipeline: byStatus,
      monthly: Object.entries(monthly).map(([month, v]) => ({ month, ...v })),
      fulfilmentRate: items.length ? Math.round((delivered.length / items.length) * 100) : 0,
    },
  })
})

export default router
