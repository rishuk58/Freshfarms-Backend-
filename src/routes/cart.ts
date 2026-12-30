import { Router } from 'express'
import { query, execute } from '../db'
import { authRequired, loadUser } from '../middleware/auth'

const router = Router()
const auth = [authRequired(['customer']), loadUser]

// ensure table exists (idempotent — also in schema.sql for fresh installs)
const ensure = () => execute(`CREATE TABLE IF NOT EXISTS cart_items (
  user_id        VARCHAR(36)  NOT NULL,
  product_id     VARCHAR(64)  NOT NULL,
  variant_label  VARCHAR(120) NOT NULL DEFAULT '',
  qty            INT          NOT NULL DEFAULT 1,
  updated_at     TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, product_id, variant_label)
)`).catch(() => {})

// GET /api/cart — customer's server-side cart
router.get('/', ...auth, async (req, res) => {
  await ensure()
  const rows = await query<any>(
    'SELECT product_id, variant_label, qty FROM cart_items WHERE user_id = ? ORDER BY updated_at DESC',
    [req.user!.id],
  )
  res.json({
    items: rows.map((r) => ({ productId: r.product_id, variant: r.variant_label || null, qty: r.qty })),
  })
})

// PUT /api/cart — replace whole cart { items: [{productId, variant, qty}] }
router.put('/', ...auth, async (req, res) => {
  await ensure()
  const items = Array.isArray(req.body?.items) ? req.body.items : []
  const conn = await (await import('../db')).pool.getConnection()
  try {
    await conn.beginTransaction()
    await conn.execute('DELETE FROM cart_items WHERE user_id = ?', [req.user!.id])
    for (const it of items.slice(0, 100)) {
      const productId = String(it.productId || '').slice(0, 64)
      const variant = String(it.variant || '').slice(0, 120)
      const qty = Math.max(1, Math.min(99, parseInt(it.qty, 10) || 1))
      if (!productId) continue
      await conn.execute(
        'INSERT INTO cart_items (user_id, product_id, variant_label, qty) VALUES (?,?,?,?)',
        [req.user!.id, productId, variant, qty],
      )
    }
    await conn.commit()
    res.json({ ok: true })
  } catch (e) {
    await conn.rollback()
    throw e
  } finally {
    conn.release()
  }
})

// DELETE /api/cart — clear cart
router.delete('/', ...auth, async (req, res) => {
  await ensure()
  await execute('DELETE FROM cart_items WHERE user_id = ?', [req.user!.id])
  res.json({ ok: true })
})

export default router

// ------------------------- wishlist (per-account) -------------------------
const ensureWish = () => execute(`CREATE TABLE IF NOT EXISTS wishlist_items (
  user_id     VARCHAR(36) NOT NULL,
  product_id  VARCHAR(64) NOT NULL,
  created_at  TIMESTAMP   DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, product_id)
)`).catch(() => {})

router.get('/wishlist', ...auth, async (req, res) => {
  await ensureWish()
  const rows = await query<any>('SELECT product_id FROM wishlist_items WHERE user_id = ?', [req.user!.id])
  res.json({ items: rows.map((r) => r.product_id) })
})

router.put('/wishlist', ...auth, async (req, res) => {
  await ensureWish()
  const ids = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500).map((x: any) => String(x).slice(0, 64)) : []
  const conn = await (await import('../db')).pool.getConnection()
  try {
    await conn.beginTransaction()
    await conn.execute('DELETE FROM wishlist_items WHERE user_id = ?', [req.user!.id])
    for (const pid of ids) {
      if (!pid) continue
      await conn.execute('INSERT IGNORE INTO wishlist_items (user_id, product_id) VALUES (?,?)', [req.user!.id, pid])
    }
    await conn.commit()
    res.json({ ok: true })
  } catch (e) {
    await conn.rollback()
    throw e
  } finally {
    conn.release()
  }
})

// --------------------------- saved cart (per-account) ----------------------
const ensureSaved = () => execute(`CREATE TABLE IF NOT EXISTS saved_carts (
  user_id     VARCHAR(36)  NOT NULL PRIMARY KEY,
  items       JSON         NOT NULL,
  saved_at    VARCHAR(40)  NOT NULL,
  updated_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
)`).catch(() => {})

router.get('/saved', ...auth, async (req, res) => {
  await ensureSaved()
  const row = await query<any>('SELECT items, saved_at FROM saved_carts WHERE user_id = ?', [req.user!.id])
  const r = row[0]
  res.json(r ? { savedAt: r.saved_at, items: JSON.parse(r.items) } : { savedAt: null, items: [] })
})

router.put('/saved', ...auth, async (req, res) => {
  await ensureSaved()
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 100) : []
  const savedAt = String(req.body?.savedAt || new Date().toISOString()).slice(0, 40)
  await execute(
    'INSERT INTO saved_carts (user_id, items, saved_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE items = VALUES(items), saved_at = VALUES(saved_at)',
    [req.user!.id, JSON.stringify(items), savedAt],
  )
  res.json({ ok: true })
})

router.delete('/saved', ...auth, async (req, res) => {
  await ensureSaved()
  await execute('DELETE FROM saved_carts WHERE user_id = ?', [req.user!.id])
  res.json({ ok: true })
})
