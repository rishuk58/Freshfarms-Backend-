import { Router } from 'express'
import { query, queryOne, execute } from '../db'
import { uid, slugify, parseJson, toBool, publicSeller } from '../utils/helpers'
import { authRequired, loadSeller, loadAdmin } from '../middleware/auth'
import { notify } from '../utils/notify'

const router = Router()
const sellerAuth = [authRequired(['seller']), loadSeller]
const adminAuth = [authRequired(['admin']), loadAdmin]

const shape = (p: any) => ({
  ...p,
  price: Number(p.price), mrp: Number(p.mrp), stock: Number(p.stock),
  rating: Number(p.rating), reviews: Number(p.reviews),
  gallery: parseJson(p.gallery, p.image ? [p.image] : []),
  ingredients: parseJson(p.ingredients, []),
  allergens: parseJson(p.allergens, []),
  nutrition: parseJson(p.nutrition, null),
  variants: parseJson(p.variants, []),
  isNew: toBool(p.is_new), featured: toBool(p.featured),
  unit: p.unit || '100 g pack',
})

const withSellerName = async (rows: any[]) => {
  if (!rows.length) return []
  const ids = [...new Set(rows.map((r) => r.seller_id))]
  const sellers = await query(`SELECT id, business_name, location, rating FROM sellers WHERE id IN (${ids.map(() => '?').join(',')})`, ids)
  const map = new Map(sellers.map((s: any) => [s.id, s]))
  return rows.map((r) => ({ ...shape(r), sellerName: map.get(r.seller_id)?.business_name || 'FreshFarms Seller', sellerLocation: map.get(r.seller_id)?.location || '' }))
}

const isSellerActive = async (sellerId: string) => {
  const s = await queryOne('SELECT status FROM sellers WHERE id = ?', [sellerId])
  return s?.status === 'approved'
}

/* --------------------------- public catalog ---------------------------- */

// GET /api/products — filters mirror Shop.jsx
router.get('/products', async (req, res) => {
  const { category, subcategory, seller, q, min, max, size, sort, inStock } = req.query as any
  const where: string[] = ['p.status = ?', 's.status = ?']
  const params: any[] = ['approved', 'approved']
  if (category) { where.push('p.category_slug = ?'); params.push(category) }
  if (subcategory) { where.push('p.subcategory = ?'); params.push(subcategory) }
  if (seller) { where.push('p.seller_id = ?'); params.push(seller) }
  if (q) {
    where.push('(p.name LIKE ? OR p.description LIKE ? OR p.sku LIKE ?)')
    const like = `%${q}%`; params.push(like, like, like)
  }
  if (min !== undefined && min !== '') { where.push('p.price >= ?'); params.push(Number(min)) }
  if (max !== undefined && max !== '') { where.push('p.price <= ?'); params.push(Number(max)) }
  if (size) { where.push('p.unit LIKE ?'); params.push(`%${size}%`) }
  if (inStock === '1') { where.push('p.stock > 0') }

  let orderBy = 'p.featured DESC, p.rating DESC, p.reviews DESC'
  if (sort === 'price_asc') orderBy = 'p.price ASC'
  else if (sort === 'price_desc') orderBy = 'p.price DESC'
  else if (sort === 'newest') orderBy = 'p.created_at DESC'

  const rows = await query(
    `SELECT p.*, s.business_name AS seller_name FROM products p
     JOIN sellers s ON s.id = p.seller_id
     WHERE ${where.join(' AND ')} ORDER BY ${orderBy} LIMIT 200`, params)
  res.json({ products: await withSellerName(rows) })
})

// GET /api/products/:id
router.get('/products/:id', async (req, res) => {
  const p = await queryOne(
    `SELECT p.*, s.business_name AS seller_name, s.location AS seller_location, s.rating AS seller_rating
     FROM products p JOIN sellers s ON s.id = p.seller_id WHERE p.id = ?`, [req.params.id])
  if (!p || p.status !== 'approved' || !(await isSellerActive(p.seller_id))) {
    return res.status(404).json({ error: 'Product not found' })
  }
  const shaped = shape(p)
  shaped.sellerName = p.seller_name
  shaped.seller = { id: p.seller_id, name: p.seller_name, location: p.seller_location, rating: Number(p.seller_rating) }
  res.json({ product: shaped })
})

/* --------------------------- seller CRUD ------------------------------- */

// GET /api/seller/products
router.get('/seller/products', ...sellerAuth, async (req, res) => {
  const rows = await query('SELECT * FROM products WHERE seller_id = ? ORDER BY created_at DESC', [req.seller.id])
  res.json({ products: rows.map(shape) })
})

// POST /api/seller/products — body mirrors SellerProductForm buildPayload
router.post('/seller/products', ...sellerAuth, async (req, res) => {
  const b = req.body || {}
  if (!b.name?.trim()) return res.status(400).json({ error: 'Product name is required' })
  if (!b.category) return res.status(400).json({ error: 'Category is required' })
  if (!b.subcategory) return res.status(400).json({ error: 'Subcategory is required' })
  if (!b.description || b.description.trim().length < 20) return res.status(400).json({ error: 'Description needs at least 20 characters' })
  const price = Number(b.price), mrp = Number(b.mrp) || Number(b.price)
  if (!price || price <= 0) return res.status(400).json({ error: 'Valid selling price is required' })
  if (mrp < price) return res.status(400).json({ error: 'MRP cannot be below selling price' })
  if (b.stock === undefined || Number(b.stock) < 0) return res.status(400).json({ error: 'Stock quantity is required' })
  const gallery = Array.isArray(b.gallery) ? b.gallery : (b.image ? [b.image] : [])
  if (!gallery.length) return res.status(400).json({ error: 'At least one product image is required' })

  const id = b.id || uid()
  await execute(
    `INSERT INTO products (id, seller_id, name, category_slug, subcategory, description, sku, unit,
       price, mrp, stock, image, gallery, ingredients, allergens, nutrition, variants, storage, shelf_life, origin,
       rating, reviews, is_new, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,1,?)
     ON DUPLICATE KEY UPDATE name=VALUES(name), category_slug=VALUES(category_slug), subcategory=VALUES(subcategory),
       description=VALUES(description), sku=VALUES(sku), unit=VALUES(unit), price=VALUES(price), mrp=VALUES(mrp),
       stock=VALUES(stock), image=VALUES(image), gallery=VALUES(gallery), ingredients=VALUES(ingredients),
       allergens=VALUES(allergens), nutrition=VALUES(nutrition), variants=VALUES(variants), storage=VALUES(storage),
       shelf_life=VALUES(shelf_life), origin=VALUES(origin), status=VALUES(status)`,
    [id, req.seller.id, b.name.trim(), b.category, b.subcategory || '', b.description.trim(),
     (b.sku || '').trim().toUpperCase() || `${req.seller.id.slice(0, 2).toUpperCase()}-${String(Date.now()).slice(-5)}`,
     b.unit || `${b.packG || 100} g pack`, price, mrp, Number(b.stock), gallery[0], JSON.stringify(gallery),
     JSON.stringify(b.ingredients || []), JSON.stringify(b.allergens || []),
     b.nutrition ? JSON.stringify(b.nutrition) : null,
     b.variants ? JSON.stringify(b.variants) : null,
     b.storage || '', b.shelfLife || '', b.origin || '', b.status || 'pending_approval'])
  const product = await queryOne('SELECT * FROM products WHERE id = ?', [id])
  res.status(201).json({ product: shape(product) })
})

router.get('/seller/products/:id', ...sellerAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ? AND seller_id = ?', [req.params.id, req.seller.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  res.json({ product: shape(p) })
})

router.patch('/seller/products/:id', ...sellerAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ? AND seller_id = ?', [req.params.id, req.seller.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  const b = req.body || {}
  // editing an approved product resubmits for approval (mirrors frontend override flow)
  const newStatus = ['approved', 'unpublished'].includes(p.status) ? 'pending_approval' : p.status
  await execute(
    `UPDATE products SET name=?, category_slug=?, subcategory=?, description=?, sku=?, unit=?,
       price=?, mrp=?, stock=?, image=?, gallery=?, ingredients=?, allergens=?, nutrition=?, variants=?,
       storage=?, shelf_life=?, origin=?, status=?, rejection_reason=NULL WHERE id=?`,
    [b.name?.trim() || p.name, b.category || p.category_slug, b.subcategory ?? p.subcategory,
     b.description?.trim() || p.description, b.sku ?? p.sku, b.unit || p.unit,
     b.price !== undefined ? Number(b.price) : p.price, b.mrp !== undefined ? Number(b.mrp) : p.mrp,
     b.stock !== undefined ? Number(b.stock) : p.stock,
     b.image ?? p.image,
     b.gallery ? JSON.stringify(b.gallery) : p.gallery,
     b.ingredients ? JSON.stringify(b.ingredients) : p.ingredients,
     b.allergens ? JSON.stringify(b.allergens) : p.allergens,
     b.nutrition ? JSON.stringify(b.nutrition) : p.nutrition,
     b.variants ? JSON.stringify(b.variants) : p.variants,
     b.storage ?? p.storage, b.shelfLife ?? p.shelf_life, b.origin ?? p.origin,
     newStatus, p.id])
  const updated = await queryOne('SELECT * FROM products WHERE id = ?', [p.id])
  res.json({ product: shape(updated) })
})

router.delete('/seller/products/:id', ...sellerAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ? AND seller_id = ?', [req.params.id, req.seller.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  if (!['draft', 'rejected', 'changes_requested'].includes(p.status)) {
    return res.status(400).json({ error: 'Only draft/rejected products can be deleted — unpublish or wait for admin' })
  }
  await execute('DELETE FROM products WHERE id = ?', [p.id])
  res.json({ message: 'Product deleted' })
})

router.post('/seller/products/:id/submit', ...sellerAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ? AND seller_id = ?', [req.params.id, req.seller.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  if (!['draft', 'changes_requested', 'rejected'].includes(p.status)) {
    return res.status(400).json({ error: `Cannot submit from status "${p.status}"` })
  }
  await execute("UPDATE products SET status = 'pending_approval', rejection_reason = NULL WHERE id = ?", [p.id])
  const updated = await queryOne('SELECT * FROM products WHERE id = ?', [p.id])
  res.json({ product: shape(updated) })
})

router.post('/seller/products/:id/withdraw', ...sellerAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ? AND seller_id = ?', [req.params.id, req.seller.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  if (p.status !== 'pending_approval') return res.status(400).json({ error: 'Only pending products can be withdrawn' })
  await execute("UPDATE products SET status = 'draft' WHERE id = ?", [p.id])
  const updated = await queryOne('SELECT * FROM products WHERE id = ?', [p.id])
  res.json({ product: shape(updated) })
})

/* ---------------------------- admin moderation -------------------------- */

router.get('/admin/products', ...adminAuth, async (req, res) => {
  const { status, q, category } = req.query as any
  const where: string[] = ['1=1']
  const params: any[] = []
  if (status && status !== 'all') { where.push('p.status = ?'); params.push(status) }
  if (category && category !== 'all') { where.push('p.category_slug = ?'); params.push(category) }
  if (q) { where.push('(p.name LIKE ? OR p.sku LIKE ?)'); const like = `%${q}%`; params.push(like, like) }
  const rows = await query(
    `SELECT p.*, s.business_name AS seller_name FROM products p
     JOIN sellers s ON s.id = p.seller_id
     WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC LIMIT 500`, params)
  res.json({ products: await withSellerName(rows) })
})

// PATCH /api/admin/products/:id — status/reason/featured or field edits
router.patch('/admin/products/:id', ...adminAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ?', [req.params.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  const b = req.body || {}
  const sets: string[] = []
  const params: any[] = []
  const allowedStatus = ['draft', 'pending_approval', 'approved', 'rejected', 'changes_requested', 'unpublished']
  if (b.status && allowedStatus.includes(b.status)) { sets.push('status = ?'); params.push(b.status) }
  if (b.reason !== undefined) { sets.push('rejection_reason = ?'); params.push(b.reason || null) }
  if (b.featured !== undefined) { sets.push('featured = ?'); params.push(b.featured ? 1 : 0) }
  for (const f of ['name', 'description', 'category_slug', 'subcategory', 'sku', 'unit', 'price', 'mrp', 'stock', 'image', 'storage', 'shelf_life', 'origin'] as const) {
    const key = f === 'category_slug' ? 'category' : f === 'shelf_life' ? 'shelfLife' : f
    if (b[key] !== undefined) { sets.push(`${f} = ?`); params.push(b[key]) }
  }
  if (b.variants !== undefined) { sets.push('variants = ?'); params.push(JSON.stringify(b.variants)) }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to update' })
  params.push(p.id)
  await execute(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`, params)

  // notify the seller on moderation decisions
  if (b.status && b.status !== p.status) {
    const labels: Record<string, string> = {
      approved: 'approved — your product is now live',
      rejected: 'rejected',
      changes_requested: 'changes requested',
      unpublished: 'unpublished',
      pending_approval: 'resubmitted for review',
    }
    notify('seller', p.seller_id, 'product_status', `Product "${p.name}" ${labels[b.status] || b.status}`,
      b.reason || '', `/seller/products`)
  }

  const updated = await queryOne('SELECT * FROM products WHERE id = ?', [p.id])
  res.json({ product: shape(updated) })
})

router.delete('/admin/products/:id', ...adminAuth, async (req, res) => {
  const p = await queryOne('SELECT * FROM products WHERE id = ?', [req.params.id])
  if (!p) return res.status(404).json({ error: 'Product not found' })
  await execute('DELETE FROM products WHERE id = ?', [p.id])
  res.json({ message: 'Product deleted' })
})

export default router
