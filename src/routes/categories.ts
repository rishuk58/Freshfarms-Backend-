import { Router } from 'express'
import { query, queryOne, execute } from '../db'
import { slugify, parseJson } from '../utils/helpers'
import { authRequired, loadAdmin } from '../middleware/auth'

const router = Router()
const admin = [authRequired(['admin']), loadAdmin]

const shape = (c: any) => ({
  ...c,
  subcategories: parseJson(c.subcategories, []),
  hidden: !!c.hidden,
})

// GET /api/categories — public, used by Home/Shop/About/seller form
router.get('/categories', async (_req, res) => {
  const rows = await query('SELECT * FROM categories WHERE hidden = 0 ORDER BY sort_order, id')
  res.json({ categories: rows.map(shape) })
})

// POST /api/admin/categories
router.post('/admin/categories', ...admin, async (req, res) => {
  const { name, tagline, subcategories, tint, accent, image } = req.body || {}
  if (!name?.trim()) return res.status(400).json({ error: 'Category name is required' })
  const slug = slugify(name)
  const exists = await queryOne('SELECT id FROM categories WHERE slug = ?', [slug])
  if (exists) return res.status(409).json({ error: 'A category with this name already exists' })
  const palette = [
    { tint: '#f6e3c2', accent: '#d98e32' },
    { tint: '#f3d9e0', accent: '#a34d68' },
    { tint: '#fbe3d3', accent: '#ee7b4b' },
    { tint: '#e2ecd8', accent: '#5b8c3e' },
    { tint: '#e0e8f5', accent: '#3e6bb8' },
  ]
  const p = palette[Math.floor(Math.random() * palette.length)]
  const subs = Array.isArray(subcategories)
    ? subcategories
    : String(subcategories || '').split(',').map((s: string) => s.trim()).filter(Boolean)
  await execute(
    'INSERT INTO categories (slug, name, tagline, image, tint, accent, subcategories) VALUES (?,?,?,?,?,?,?)',
    [slug, name.trim(), tagline || '', image || '', tint || p.tint, accent || p.accent, JSON.stringify(subs)],
  )
  const cat = await queryOne('SELECT * FROM categories WHERE slug = ?', [slug])
  res.status(201).json({ category: shape(cat) })
})

// PATCH /api/admin/categories/:slug
router.patch('/admin/categories/:slug', ...admin, async (req, res) => {
  const { name, tagline, subcategories, tint, accent, image, hidden } = req.body || {}
  const cat = await queryOne('SELECT * FROM categories WHERE slug = ?', [req.params.slug])
  if (!cat) return res.status(404).json({ error: 'Category not found' })
  const subs = subcategories === undefined ? undefined
    : Array.isArray(subcategories) ? JSON.stringify(subcategories)
    : JSON.stringify(String(subcategories).split(',').map((s: string) => s.trim()).filter(Boolean))
  await execute(
    `UPDATE categories SET
       name = COALESCE(?, name), tagline = COALESCE(?, tagline), image = COALESCE(?, image),
       tint = COALESCE(?, tint), accent = COALESCE(?, accent),
       subcategories = COALESCE(?, subcategories), hidden = COALESCE(?, hidden)
     WHERE slug = ?`,
    [name?.trim() || null, tagline ?? null, image ?? null, tint ?? null, accent ?? null,
     subs ?? null, hidden === undefined ? null : (hidden ? 1 : 0), req.params.slug],
  )
  const updated = await queryOne('SELECT * FROM categories WHERE slug = ?', [req.params.slug])
  res.json({ category: shape(updated) })
})

// DELETE /api/admin/categories/:slug — soft-delete (hidden) if products use it
router.delete('/admin/categories/:slug', ...admin, async (req, res) => {
  const slug = req.params.slug
  const inUse = await queryOne('SELECT COUNT(*) AS n FROM products WHERE category_slug = ?', [slug])
  if (inUse && inUse.n > 0) {
    await execute('UPDATE categories SET hidden = 1 WHERE slug = ?', [slug])
    return res.json({ message: 'Category hidden — products still reference it', hidden: true })
  }
  await execute('DELETE FROM categories WHERE slug = ?', [slug])
  res.json({ message: 'Category deleted' })
})

export default router
