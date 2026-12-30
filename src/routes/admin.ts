import { Router } from 'express'
import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import { query, queryOne, execute } from '../db'
import { uid, parseJson, toBool, publicUser } from '../utils/helpers'
import { authRequired, loadAdmin } from '../middleware/auth'
import { getContent, getSite } from '../utils/siteConfig'
import { notify } from '../utils/notify'

const router = Router()
const admin = [authRequired(['admin']), loadAdmin]

/* ------------------------- seller applications ------------------------- */

router.get('/seller-applications', ...admin, async (_req, res) => {
  const rows = await query('SELECT * FROM seller_applications ORDER BY created_at DESC')
  res.json({ applications: rows.map((a) => ({ ...a, categories_focus: parseJson(a.categories_focus, []), documents: parseJson(a.documents, []) })) })
})

router.get('/seller-applications/:id', ...admin, async (req, res) => {
  const a = await queryOne('SELECT * FROM seller_applications WHERE id = ?', [req.params.id])
  if (!a) return res.status(404).json({ error: 'Application not found' })
  res.json({ application: { ...a, categories_focus: parseJson(a.categories_focus, []), documents: parseJson(a.documents, []) } })
})

// PATCH — { action: 'approve' | 'reject', reason? }
router.patch('/seller-applications/:id', ...admin, async (req, res) => {
  const { action, reason } = req.body || {}
  const app = await queryOne('SELECT * FROM seller_applications WHERE id = ?', [req.params.id])
  if (!app) return res.status(404).json({ error: 'Application not found' })
  if (app.status !== 'pending') return res.status(400).json({ error: `Application already ${app.status}` })

  if (action === 'reject') {
    await execute("UPDATE seller_applications SET status = 'rejected', reason = ? WHERE id = ?", [reason || '', app.id])
    return res.json({ application: { ...app, status: 'rejected', reason } })
  }
  if (action !== 'approve') return res.status(400).json({ error: 'action must be approve or reject' })

  // approve → create seller account with an auto-generated temporary password.
  // Seller logs in with it, then changes it via /auth/change-password.
  const sellerId = uid()
  const credentialToken = crypto.randomBytes(24).toString('hex')
  const tempPassword = `FF-${crypto.randomBytes(4).toString('hex')}${crypto.randomInt(10, 99)}`
  const passwordHash = await bcrypt.hash(tempPassword, 10)
  await execute(
    `INSERT INTO sellers (id, business_name, owner_name, email, phone, business_type, website,
       categories_focus, location, status, credential_token, password_hash)
     VALUES (?,?,?,?,?,?,?,?,?, 'approved', ?, ?)`,
    [sellerId, app.business_name, app.applicant_name, app.business_email, app.phone,
     app.business_type, '', JSON.stringify(parseJson(app.categories_focus, [])),
     [app.city, app.state].filter(Boolean).join(', '), credentialToken, passwordHash])
  await execute("UPDATE seller_applications SET status = 'approved', seller_id = ? WHERE id = ?", [sellerId, app.id])
  // NOTE: in production, email these credentials here instead of returning them
  res.json({
    application: { ...app, status: 'approved', seller_id: sellerId },
    credentialToken, // expose once so admin/dev can complete setup; remove in production
    tempPassword,    // share with seller once; they must change it after first login
    sellerEmail: app.business_email,
    setPasswordUrl: `/api/auth/seller/set-password`,
  })
})

/* --------------------------------- sellers ------------------------------ */

router.get('/sellers', ...admin, async (_req, res) => {
  const sellers = await query('SELECT * FROM sellers ORDER BY created_at DESC')
  const apps = await query("SELECT * FROM seller_applications WHERE status = 'pending' ORDER BY created_at DESC")
  res.json({
    sellers: sellers.map((s) => {
      const { password_hash, credential_token, ...safe } = s
      return { ...safe, kind: 'seller', categories_focus: parseJson(s.categories_focus, []),
        pickup_address: parseJson(s.pickup_address, null), return_address: parseJson(s.return_address, null),
        bank_details: parseJson(s.bank_details, null), settings: parseJson(s.settings, {}) }
    }),
    pendingApplications: apps.map((a) => ({ ...a, categories_focus: parseJson(a.categories_focus, []), documents: parseJson(a.documents, []) })),
  })
})

router.get('/sellers/:id', ...admin, async (req, res) => {
  const seller = await queryOne('SELECT * FROM sellers WHERE id = ?', [req.params.id])
  if (!seller) {
    const app = await queryOne('SELECT * FROM seller_applications WHERE id = ?', [req.params.id])
    if (!app) return res.status(404).json({ error: 'Seller not found' })
    return res.json({ seller: { ...app, kind: 'application', categories_focus: parseJson(app.categories_focus, []), documents: parseJson(app.documents, []) } })
  }
  const { password_hash, credential_token, ...safe } = seller
  const stats = await queryOne(
    `SELECT COUNT(DISTINCT order_id) AS orders, COALESCE(SUM(unit_price * qty),0) AS sales
     FROM order_items WHERE seller_id = ? AND fulfilment_status = 'delivered'`, [seller.id])
  const products = await queryOne("SELECT COUNT(*) AS n FROM products WHERE seller_id = ?", [seller.id])
  res.json({
    seller: {
      ...safe, kind: 'seller',
      categories_focus: parseJson(seller.categories_focus, []),
      pickup_address: parseJson(seller.pickup_address, null),
      return_address: parseJson(seller.return_address, null),
      bank_details: parseJson(seller.bank_details, null),
      settings: parseJson(seller.settings, {}),
      stats: { orders: stats?.orders || 0, sales: Number(stats?.sales || 0), products: products?.n || 0 },
    },
  })
})

// PATCH /api/admin/sellers/:id — { status?, commissionPct?, note? }
router.patch('/sellers/:id', ...admin, async (req, res) => {
  const { status, commissionPct, note } = req.body || {}
  const seller = await queryOne('SELECT * FROM sellers WHERE id = ?', [req.params.id])
  if (!seller) return res.status(404).json({ error: 'Seller not found' })
  const allowed = ['pending', 'approved', 'rejected', 'suspended']
  if (status && allowed.includes(status)) {
    await execute('UPDATE sellers SET status = ?, rejection_reason = ? WHERE id = ?',
      [status, status === 'rejected' ? (note || '') : null, seller.id])
  }
  if (commissionPct !== undefined) {
    await execute('UPDATE sellers SET commission_pct = ? WHERE id = ?',
      [commissionPct === '' || commissionPct === null ? null : Number(commissionPct), seller.id])
  }
  const updated = await queryOne('SELECT * FROM sellers WHERE id = ?', [seller.id])
  const { password_hash, credential_token, ...safe } = updated
  res.json({ seller: safe })
})

/* -------------------------------- customers ----------------------------- */

router.get('/customers', ...admin, async (req, res) => {
  const { q, status } = req.query as any
  const where = ['1=1']
  const params: any[] = []
  if (status && status !== 'all') { where.push('u.status = ?'); params.push(status) }
  if (q) { where.push('(u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)'); const like = `%${q}%`; params.push(like, like, like) }
  const users = await query(`SELECT * FROM users WHERE ${where.join(' AND ')} ORDER BY created_at DESC`, params)
  const out = []
  for (const u of users) {
    const stats = await queryOne(
      'SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS spend, MAX(created_at) AS last_order FROM orders WHERE user_id = ?', [u.id])
    out.push({ ...publicUser(u), orderCount: stats?.orders || 0, totalSpend: Number(stats?.spend || 0), lastOrder: stats?.last_order || null })
  }
  res.json({ customers: out })
})

router.get('/customers/:id', ...admin, async (req, res) => {
  const u = await queryOne('SELECT * FROM users WHERE id = ?', [req.params.id])
  if (!u) return res.status(404).json({ error: 'Customer not found' })
  const orders = await query('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC', [u.id])
  res.json({ customer: { ...publicUser(u), addresses: parseJson(u.addresses, []) }, orders: orders.map((o) => ({ ...o, total: Number(o.total) })) })
})

router.patch('/customers/:id', ...admin, async (req, res) => {
  const { status } = req.body || {}
  if (!['active', 'suspended'].includes(status)) return res.status(400).json({ error: 'Invalid status' })
  await execute('UPDATE users SET status = ? WHERE id = ?', [status, req.params.id])
  const u = await queryOne('SELECT * FROM users WHERE id = ?', [req.params.id])
  res.json({ customer: publicUser(u) })
})

/* -------------------------------- enquiries ----------------------------- */

// NOTE: public contact form POST lives at /api/enquiries (see index.ts)

router.get('/enquiries', ...admin, async (req, res) => {
  const rows = await query('SELECT * FROM enquiries ORDER BY created_at DESC')
  res.json({ enquiries: rows.map((e) => ({ ...e, replies: parseJson(e.replies, []) })) })
})

// PATCH /api/admin/enquiries/:id — { status?, reply? }
router.patch('/enquiries/:id', ...admin, async (req, res) => {
  const { status, reply } = req.body || {}
  const e = await queryOne('SELECT * FROM enquiries WHERE id = ?', [req.params.id])
  if (!e) return res.status(404).json({ error: 'Enquiry not found' })
  if (reply) {
    const replies = parseJson<any[]>(e.replies, [])
    replies.push({ text: reply, at: new Date().toISOString() })
    await execute("UPDATE enquiries SET replies = ?, status = 'replied' WHERE id = ?", [JSON.stringify(replies), e.id])
  } else if (status) {
    if (!['new', 'replied', 'closed'].includes(status)) return res.status(400).json({ error: 'Invalid status' })
    await execute('UPDATE enquiries SET status = ? WHERE id = ?', [status, e.id])
  }
  const updated = await queryOne('SELECT * FROM enquiries WHERE id = ?', [e.id])
  res.json({ enquiry: { ...updated, replies: parseJson(updated.replies, []) } })
})

/* -------------------------------- coupons ------------------------------- */

// NOTE: public coupon validation lives at GET /api/coupons/validate (index.ts)

router.get('/coupons', ...admin, async (_req, res) => {
  const rows = await query('SELECT * FROM coupons ORDER BY created_at DESC')
  res.json({ coupons: rows.map((c) => ({ ...c, value: Number(c.value), min_order: Number(c.min_order), product_ids: parseJson(c.product_ids, null), active: !!c.active })) })
})

router.post('/coupons', ...admin, async (req, res) => {
  const b = req.body || {}
  if (!b.code?.trim()) return res.status(400).json({ error: 'Coupon code is required' })
  const exists = await queryOne('SELECT id FROM coupons WHERE code = ?', [b.code.trim().toUpperCase()])
  if (exists) return res.status(409).json({ error: 'Coupon code already exists' })
  const type = ['percent', 'flat', 'shipping', 'free_shipping'].includes(b.type) ? b.type : 'percent'
  const value = Number(b.value) || 0
  if (type !== 'shipping' && type !== 'free_shipping' && value <= 0) {
    return res.status(400).json({ error: 'Discount value must be greater than 0' })
  }
  if (type === 'percent' && value > 100) {
    return res.status(400).json({ error: 'Percent discount cannot exceed 100' })
  }
  const minOrder = Number(b.minOrder) || 0
  if (minOrder < 0) return res.status(400).json({ error: 'Min order cannot be negative' })
  if (b.startsAt && b.endsAt && String(b.endsAt) < String(b.startsAt)) {
    return res.status(400).json({ error: 'End date cannot be before start date' })
  }
  if (b.usageLimit !== undefined && b.usageLimit !== null && b.usageLimit !== '') {
    const ul = Number(b.usageLimit)
    if (!Number.isInteger(ul) || ul <= 0) return res.status(400).json({ error: 'Usage limit must be a positive whole number' })
  }
  await execute(
    `INSERT INTO coupons (code, description, type, value, min_order, category_slug, product_ids, starts_at, ends_at, usage_limit, active)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [b.code.trim().toUpperCase(), b.description || '', type, value,
     minOrder, b.categorySlug || null, b.productIds ? JSON.stringify(b.productIds) : null,
     b.startsAt || null, b.endsAt || null, b.usageLimit || null, b.active === false ? 0 : 1])
  const c = await queryOne('SELECT * FROM coupons WHERE code = ?', [b.code.trim().toUpperCase()])
  res.status(201).json({ coupon: c })
})

router.patch('/coupons/:id', ...admin, async (req, res) => {
  const { active } = req.body || {}
  if (active === undefined) return res.status(400).json({ error: 'Provide active flag' })
  await execute('UPDATE coupons SET active = ? WHERE id = ?', [active ? 1 : 0, req.params.id])
  const c = await queryOne('SELECT * FROM coupons WHERE id = ?', [req.params.id])
  res.json({ coupon: c })
})

router.delete('/coupons/:id', ...admin, async (req, res) => {
  await execute('DELETE FROM coupons WHERE id = ?', [req.params.id])
  res.json({ message: 'Coupon deleted' })
})

/* --------------------------- content & settings ------------------------- */

// NOTE: public content/site reads live at GET /api/content and GET /api/site (index.ts)

router.get('/site-settings', ...admin, async (_req, res) => res.json({ site: await getSite() }))
router.put('/site-settings', ...admin, async (req, res) => {
  const current = await getSite()
  const merged = { ...current, ...(req.body || {}) }
  await execute('INSERT INTO site_settings (id, config) VALUES (1, ?) ON DUPLICATE KEY UPDATE config = VALUES(config)',
    [JSON.stringify(merged)])
  res.json({ site: merged })
})

router.get('/content/admin', ...admin, async (_req, res) => res.json({ content: await getContent() }))
router.put('/content/admin', ...admin, async (req, res) => {
  const current = await getContent()
  const merged = { ...current, ...(req.body || {}) }
  await execute('INSERT INTO content (id, data) VALUES (1, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)',
    [JSON.stringify(merged)])
  res.json({ content: merged })
})

/* -------------------------------- reports ------------------------------- */

router.get('/reports/overview', ...admin, async (req, res) => {
  const { from, to } = req.query as any
  const where = ['1=1']
  const params: any[] = []
  if (from) { where.push('o.created_at >= ?'); params.push(from) }
  if (to) { where.push('o.created_at <= ?'); params.push(`${to} 23:59:59`) }
  const w = where.join(' AND ')

  const kpis = await queryOne(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(o.total),0) AS gross,
            COALESCE(SUM(o.discount),0) AS discount, COALESCE(SUM(o.gst),0) AS gst
     FROM orders o WHERE ${w}`, params)
  const byStatus = await query(`SELECT status, COUNT(*) AS n FROM orders o WHERE ${w} GROUP BY status`, params)
  const topProducts = await query(
    `SELECT i.name, SUM(i.qty) AS qty, SUM(i.unit_price * i.qty) AS revenue
     FROM order_items i JOIN orders o ON o.id = i.order_id
     WHERE ${w.replace(/o\./g, 'o.')} GROUP BY i.name ORDER BY revenue DESC LIMIT 10`, params)
  const sellers = await query(
    `SELECT s.id, s.business_name, COUNT(DISTINCT i.order_id) AS orders,
            COALESCE(SUM(i.unit_price * i.qty),0) AS sales
     FROM sellers s LEFT JOIN order_items i ON i.seller_id = s.id
     LEFT JOIN orders o ON o.id = i.order_id AND ${w}
     GROUP BY s.id, s.business_name ORDER BY sales DESC`, params)
  const lowStock = await query(
    `SELECT id, name, stock, price, seller_id FROM products WHERE status = 'approved' AND stock <= 5 ORDER BY stock ASC LIMIT 50`)

  res.json({
    report: {
      kpis: {
        orders: kpis?.orders || 0, gross: Number(kpis?.gross || 0),
        discount: Number(kpis?.discount || 0), gst: Number(kpis?.gst || 0),
        avgOrderValue: kpis?.orders ? Number(kpis.gross) / kpis.orders : 0,
      },
      byStatus: Object.fromEntries(byStatus.map((r: any) => [r.status, r.n])),
      topProducts: topProducts.map((p: any) => ({ ...p, qty: Number(p.qty), revenue: Number(p.revenue) })),
      sellers: sellers.map((s: any) => ({ ...s, orders: Number(s.orders), sales: Number(s.sales) })),
      lowStock: lowStock.map((p: any) => ({ ...p, price: Number(p.price), stock: Number(p.stock) })),
    },
  })
})

router.get('/reports/:type.csv', ...admin, async (req, res) => {
  const { from, to } = req.query as any
  const where: string[] = ['1=1']
  const params: any[] = []
  if (from) { where.push('o.created_at >= ?'); params.push(from) }
  if (to) { where.push('o.created_at <= ?'); params.push(`${to} 23:59:59`) }
  let header = '', rows: any[] = []
  if (req.params.type === 'orders') {
    header = 'Order ID,Date,Customer,Phone,Status,Payment,Subtotal,Discount,Shipping,GST,Total'
    rows = await query(`SELECT * FROM orders o WHERE ${where.join(' AND ')} ORDER BY created_at DESC`, params)
    rows = rows.map((o) => [o.id, o.created_at, o.customer_name, o.customer_phone, o.status, o.payment_method, o.subtotal, o.discount, o.shipping, o.gst, o.total])
  } else if (req.params.type === 'sellers') {
    header = 'Seller ID,Business Name,Email,Status,Commission %'
    rows = (await query('SELECT * FROM sellers')).map((s) => [s.id, s.business_name, s.email, s.status, s.commission_pct ?? 'global'])
  } else if (req.params.type === 'customers') {
    header = 'Customer ID,Name,Email,Phone,Status,Orders,Total Spend,Last Order,Joined'
    const users = await query('SELECT * FROM users ORDER BY created_at DESC')
    rows = []
    for (const u of users) {
      const stats = await queryOne(
        'SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS spend, MAX(created_at) AS last_order FROM orders WHERE user_id = ?', [u.id])
      rows.push([u.id, u.name, u.email, u.phone, u.status, stats?.orders || 0, stats?.spend || 0, stats?.last_order || '', u.created_at])
    }
  } else if (req.params.type === 'inventory') {
    header = 'Product ID,Name,Seller ID,Stock,Price,Status'
    rows = (await query("SELECT id, name, seller_id, stock, price, status FROM products WHERE stock <= 5 ORDER BY stock ASC"))
      .map((p) => [p.id, p.name, p.seller_id, p.stock, p.price, p.status])
  } else {
    return res.status(404).json({ error: 'Unknown report type' })
  }
  const esc = (v: any) => `"${String(v ?? '').replaceAll('"', '""')}"`
  res.setHeader('Content-Type', 'text/csv')
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.type}-report.csv"`)
  res.send([header, ...rows.map((r) => r.map(esc).join(','))].join('\n'))
})

// POST /api/admin/payouts — release seller earnings.
// body: { sellerId } for one seller, or { all: true } for every seller with a balance.
// optional: { amount } partial payout (defaults to full balance), { note } reference/method.
router.post('/payouts', ...admin, async (req, res) => {
  const { sellerId, all, amount, note } = req.body || {}
  const targets = all
    ? await query('SELECT id, business_name FROM sellers')
    : [await queryOne('SELECT id, business_name FROM sellers WHERE id = ?', [sellerId || ''])].filter(Boolean) as any[]
  if (!targets.length) return res.status(404).json({ error: 'Seller not found' })

  const payOne = async (s: any) => {
    const txns = await query('SELECT * FROM transactions WHERE seller_id = ?', [s.id])
    const gross = txns.filter((t) => t.type === 'sale').reduce((a, t) => a + Number(t.gross), 0)
    const commission = txns.filter((t) => t.type === 'commission').reduce((a, t) => a + Math.abs(Number(t.net)), 0)
    const refunds = txns.filter((t) => t.type === 'refund').reduce((a, t) => a + Math.abs(Number(t.net)), 0)
    const paid = txns.filter((t) => t.type === 'payout').reduce((a, t) => a + Math.abs(Number(t.net)), 0)
    const balance = gross - commission - refunds - paid
    if (balance <= 0) return { sellerId: s.id, businessName: s.business_name, skipped: 'no pending balance' }
    const pay = amount !== undefined ? Math.min(Number(amount), balance) : balance
    if (!(pay > 0)) return { sellerId: s.id, businessName: s.business_name, skipped: 'invalid amount' }
    await execute(
      `INSERT INTO transactions (seller_id, type, order_id, description, gross, commission, net, status)
       VALUES (?, 'payout', NULL, ?, 0, 0, ?, 'completed')`,
      [s.id, `Payout${note ? ` — ${note}` : ''}`, -pay])
    notify('seller', s.id, 'payout', 'Payout processed',
      `₹${pay.toLocaleString('en-IN')} has been released to your account`, '/seller/finance')
    return { sellerId: s.id, businessName: s.business_name, paid: pay, balanceAfter: balance - pay }
  }

  const payouts = []
  for (const s of targets) payouts.push(await payOne(s))
  res.json({ payouts })
})

export default router
