import 'express-async-errors'
import express from 'express'
import cors from 'cors'
import path from 'path'
import fs from 'fs'
import { config } from './config'
import authRoutes from './routes/auth'
import categoryRoutes from './routes/categories'
import productRoutes from './routes/products'
import orderRoutes from './routes/orders'
import sellerRoutes from './routes/seller'
import adminRoutes from './routes/admin'
import uploadRoutes from './routes/uploads'
import notificationRoutes from './routes/notifications'
import reviewRoutes from './routes/reviews'
import paymentRoutes from './routes/payments'
import locationRoutes from './routes/locations'
import cartRoutes from './routes/cart'
import { autoDeliverStaleOrders } from './routes/orders'
import { notifyAdmins } from './utils/notify'
import { getContent, getSite } from './utils/siteConfig'
import { pool, queryOne, execute } from './db'
import { uid } from './utils/helpers'

const app = express()

app.use(cors())
app.use(express.json({ limit: '10mb' }))

// uploaded files (product images, seller documents)
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads')
fs.mkdirSync(UPLOAD_DIR, { recursive: true })
app.use('/uploads', express.static(UPLOAD_DIR))

// ---------- public reads (no auth) ----------
app.get('/api/content', async (_req, res) => {
  res.json({ content: await getContent() })
})
app.get('/api/site', async (_req, res) => {
  res.json({ site: await getSite() })
})
app.get('/api/coupons/validate', async (req, res) => {
  const { code, subtotal = 0 } = req.query as any
  const c = await queryOne('SELECT * FROM coupons WHERE code = ? AND active = 1', [(code || '').toUpperCase()])
  if (!c) return res.status(404).json({ error: 'Invalid coupon code' })
  const today = new Date().toISOString().slice(0, 10)
  if (c.starts_at && today < String(c.starts_at).slice(0, 10)) return res.status(400).json({ error: 'Coupon not active yet' })
  if (c.ends_at && today > String(c.ends_at).slice(0, 10)) return res.status(400).json({ error: 'Coupon expired' })
  if (c.usage_limit && c.used_count >= c.usage_limit) return res.status(400).json({ error: 'Coupon usage limit reached' })
  if (Number(subtotal) < Number(c.min_order)) return res.status(400).json({ error: `Minimum order ₹${c.min_order} required` })
  res.json({ coupon: { code: c.code, type: c.type, value: Number(c.value), description: c.description } })
})

// public contact form → admin Enquiries
app.post('/api/enquiries', async (req, res) => {
  const { name, email, orderId, subject, message } = req.body || {}
  if (!name || !email || !subject || !message) return res.status(400).json({ error: 'All fields are required' })
  const id = uid()
  await execute('INSERT INTO enquiries (id, name, email, order_id, subject, message) VALUES (?,?,?,?,?,?)',
    [id, name, email, orderId || '', subject, message])
  notifyAdmins('enquiry', `New enquiry: ${subject}`, `${name} (${email})`, '/admin/enquiries')
  res.status(201).json({ enquiry: { id, status: 'new' } })
})

app.use('/api/auth', authRoutes)
app.use('/api', categoryRoutes)             // /categories + /admin/categories
app.use('/api', productRoutes)              // /products + /seller/products + /admin/products
app.use('/api', orderRoutes)                // /orders + /seller/orders + /admin/orders + requests
app.use('/api', reviewRoutes)               // /reviews + /products/:id/reviews
app.use('/api/seller', sellerRoutes)        // /seller/applications + /seller/settings + /seller/inventory + /seller/finance + /seller/analytics
app.use('/api/admin', adminRoutes)          // admin panel endpoints
app.use('/api/uploads', uploadRoutes)
app.use('/api/notifications', notificationRoutes)
app.use('/api/payments', paymentRoutes)      // razorpay: config + create order + verify signature
app.use('/api/locations', locationRoutes)    // location/address search proxy (key stays server-side)
app.use('/api/cart', cartRoutes)             // customer server-side cart

// 404 + error handler
app.use((_req, res) => res.status(404).json({ error: 'Not found' }))
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err)
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' })
})

async function main() {
  // verify DB connectivity
  await pool.query('SELECT 1')
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`FreshFarms API running on http://0.0.0.0:${config.port}/api`)
  })

  // auto-deliver: items stuck in shipped/out_for_delivery beyond site.autoDeliverDays
  const runAutoDeliver = () => autoDeliverStaleOrders()
    .then((r) => { if (r.delivered) console.log(`auto-deliver: ${r.delivered} item(s) marked delivered`) })
    .catch((e) => console.error('auto-deliver failed:', e.message))
  setTimeout(runAutoDeliver, 30_000)          // first pass shortly after boot
  setInterval(runAutoDeliver, 60 * 60 * 1000) // then hourly
}

main().catch((err) => {
  console.error('Failed to start server:', err.message)
  console.error('→ Check .env DB credentials and that schema.sql has been run.')
  process.exit(1)
})
