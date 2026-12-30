import { Router } from 'express'
import { query, queryOne, execute } from '../db'
import { uid } from '../utils/helpers'
import { authRequired, loadUser } from '../middleware/auth'
import { notify } from '../utils/notify'

const router = Router()

// recompute aggregate rating/review-count on the product row
async function refreshProductRating(productId: string) {
  const row = await queryOne('SELECT COUNT(*) AS n, COALESCE(AVG(rating),0) AS avg FROM reviews WHERE product_id = ?', [productId])
  await execute('UPDATE products SET rating = ?, reviews = ? WHERE id = ?',
    [Math.round(Number(row?.avg || 0) * 10) / 10, Number(row?.n || 0), productId])
}

const shapeReview = (r: any) => ({
  ...r,
  rating: Number(r.rating),
})

/* ------------------------------ write ---------------------------------- */

// POST /api/reviews — customer only; order must be delivered and contain the product
// body: { productId, orderId, rating (1-5), title?, comment? }
// one review per customer per product — resubmitting updates it
router.post('/reviews', authRequired(['customer']), loadUser, async (req, res) => {
  const { productId, orderId, rating, title = '', comment = '' } = req.body || {}
  const score = Number(rating)
  if (!productId || !orderId) return res.status(400).json({ error: 'productId and orderId are required' })
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    return res.status(400).json({ error: 'Rating must be a whole number 1-5' })
  }

  // order must belong to this customer, be delivered, and contain the product
  const order = await queryOne(
    `SELECT o.id, o.status FROM orders o
     JOIN order_items i ON i.order_id = o.id
     WHERE o.id = ? AND o.user_id = ? AND i.product_id = ?`,
    [orderId, req.user.id, productId])
  if (!order) return res.status(404).json({ error: 'Order not found or does not contain this product' })
  if (order.status !== 'delivered') {
    return res.status(400).json({ error: 'You can review a product after the order is delivered' })
  }

  const existing = await queryOne('SELECT id FROM reviews WHERE product_id = ? AND user_id = ?',
    [productId, req.user.id])
  let id = existing?.id
  if (id) {
    await execute('UPDATE reviews SET rating = ?, title = ?, comment = ?, order_id = ? WHERE id = ?',
      [score, String(title).slice(0, 160), String(comment).slice(0, 2000), orderId, id])
  } else {
    id = uid()
    await execute('INSERT INTO reviews (id, product_id, user_id, order_id, rating, title, comment) VALUES (?,?,?,?,?,?,?)',
      [id, productId, req.user.id, orderId, score, String(title).slice(0, 160), String(comment).slice(0, 2000)])
  }
  await refreshProductRating(productId)

  // let the seller know their product got a review (new reviews only)
  if (!existing) {
    const prod = await queryOne('SELECT name, seller_id FROM products WHERE id = ?', [productId])
    if (prod?.seller_id) {
      const snippet = String(comment || title || '').slice(0, 80)
      notify('seller', prod.seller_id, 'new_review', `New ${score}★ review on "${prod.name}"`,
        snippet ? `${snippet}${snippet.length >= 80 ? '…' : ''}` : 'A customer reviewed your product', '/seller/products')
    }
  }

  const review = await queryOne(
    `SELECT r.*, u.name AS user_name FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.id = ?`, [id])
  res.status(existing ? 200 : 201).json({ review: shapeReview(review) })
})

/* ------------------------------ read ----------------------------------- */

// GET /api/products/:id/reviews — public list, newest first
router.get('/products/:id/reviews', async (req, res) => {
  const rows = await query(
    `SELECT r.id, r.rating, r.title, r.comment, r.created_at, u.name AS user_name
     FROM reviews r JOIN users u ON u.id = r.user_id
     WHERE r.product_id = ? ORDER BY r.created_at DESC LIMIT 100`, [req.params.id])
  res.json({ reviews: rows.map(shapeReview) })
})

// GET /api/reviews — public latest reviews across the marketplace (home marquee)
router.get('/reviews', async (_req, res) => {
  const rows = await query(
    `SELECT r.id, r.rating, r.title, r.comment, r.created_at, u.name AS user_name, p.name AS product_name
     FROM reviews r JOIN users u ON u.id = r.user_id JOIN products p ON p.id = r.product_id
     ORDER BY r.created_at DESC LIMIT 24`)
  res.json({ reviews: rows.map(shapeReview) })
})

// GET /api/reviews/mine?productId= — customer's own reviews (for "already reviewed" state)
router.get('/reviews/mine', authRequired(['customer']), loadUser, async (req, res) => {
  const { productId, orderId } = req.query as any
  const where = ['r.user_id = ?']
  const params: any[] = [req.user.id]
  if (productId) { where.push('r.product_id = ?'); params.push(productId) }
  if (orderId) { where.push('r.order_id = ?'); params.push(orderId) }
  const rows = await query(
    `SELECT r.*, p.name AS product_name FROM reviews r JOIN products p ON p.id = r.product_id
     WHERE ${where.join(' AND ')} ORDER BY r.created_at DESC`, params)
  res.json({ reviews: rows.map(shapeReview) })
})

export default router
