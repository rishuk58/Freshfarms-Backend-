import { Router } from 'express'
import { query, queryOne, execute, pool } from '../db'
import { orderId as genOrderId, parseJson, uid, todayKey } from '../utils/helpers'
import { authRequired, optionalAuth, loadUser, loadSeller, loadAdmin } from '../middleware/auth'
import { notify, notifyAdmins, notifyCustomer } from '../utils/notify'
import { sendInvoicePdf } from '../utils/invoicePdf'
import { bumpVariantStock } from '../utils/stock'

const router = Router()

/* ------------------------------ helpers -------------------------------- */

const DEFAULT_SITE = {
  freeAbove: 499, standardCharge: 49, expressCharge: 99, taxRate: 0.05,
  returnWindowDays: 7, autoDeliverDays: 3,
}

async function getSiteConfig() {
  const row = await queryOne('SELECT config FROM site_settings WHERE id = 1')
  return { ...DEFAULT_SITE, ...(parseJson(row?.config, {}) || {}) }
}

async function getCoupon(code: string) {
  if (!code) return null
  const c = await queryOne('SELECT * FROM coupons WHERE code = ? AND active = 1', [code.toUpperCase()])
  if (!c) return null
  const today = todayKey()
  if (c.starts_at && today < String(c.starts_at).slice(0, 10)) return null
  if (c.ends_at && today > String(c.ends_at).slice(0, 10)) return null
  if (c.usage_limit && c.used_count >= c.usage_limit) return null
  return c
}

function couponDiscount(c: any, subtotal: number, shippingCharge: number) {
  if (!c) return { discount: 0, freeShipping: false }
  if (c.type === 'free_shipping' || c.type === 'shipping') return { discount: 0, freeShipping: true }
  if (c.type === 'percent') return { discount: Math.min(subtotal, Math.round(subtotal * Number(c.value) / 100)) }
  return { discount: Math.min(subtotal, Number(c.value)), freeShipping: false }
}

const shapeItem = (i: any) => ({
  ...i,
  qty: Number(i.qty), unit_price: Number(i.unit_price),
  unitPrice: Number(i.unit_price),
})

const shapeOrder = (o: any, items: any[] = []) => ({
  ...o,
  subtotal: Number(o.subtotal), discount: Number(o.discount), shipping: Number(o.shipping),
  gst: Number(o.gst), total: Number(o.total),
  items: items.map(shapeItem),
  address: parseJson(o.address, {}),
})

async function orderWithItems(orderId: string) {
  const o = await queryOne('SELECT * FROM orders WHERE id = ?', [orderId])
  if (!o) return null
  const items = await query('SELECT * FROM order_items WHERE order_id = ?', [orderId])
  return shapeOrder(o, items)
}

// derive overall order status from its fulfilment items
function deriveStatus(items: any[]) {
  if (items.every((i) => i.fulfilment_status === 'cancelled')) return 'cancelled'
  if (items.every((i) => i.fulfilment_status === 'delivered')) return 'delivered'
  if (items.some((i) => i.fulfilment_status === 'shipped' || i.fulfilment_status === 'out_for_delivery')) return 'shipped'
  if (items.some((i) => i.fulfilment_status === 'packed')) return 'packed'
  if (items.some((i) => i.fulfilment_status === 'processing' || i.fulfilment_status === 'confirmed')) return 'processing'
  return 'pending'
}

/* ------------------------------ place --------------------------------- */

// POST /api/orders — optional customer auth (guest checkout allowed)
router.post('/orders', optionalAuth, async (req, res) => {
  const b = req.body || {}
  const { items, address, paymentMethod = 'cod', shippingOption = 'standard', couponCode } = b
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Cart is empty' })
  const a = address || {}
  const cleanAddr = {
    label: String(a.label || 'Delivery').slice(0, 40),
    name: String(a.name || '').trim().slice(0, 120),
    phone: String(a.phone || '').replace(/[\s-]/g, '').slice(0, 15),
    line1: String(a.line1 || '').trim().slice(0, 300),
    line2: String(a.line2 || '').trim().slice(0, 300),
    city: String(a.city || '').trim().slice(0, 120),
    district: String(a.district || '').trim().slice(0, 120),
    state: String(a.state || '').trim().slice(0, 120),
    landmark: String(a.landmark || '').trim().slice(0, 200),
    pincode: String(a.pincode || '').trim(),
  }
  if (!cleanAddr.name || cleanAddr.name.length < 2 || !cleanAddr.line1 || !cleanAddr.city || !cleanAddr.state) {
    return res.status(400).json({ error: 'Delivery address is incomplete' })
  }
  if (!/^\d{6}$/.test(cleanAddr.pincode)) {
    return res.status(400).json({ error: 'Valid 6-digit pincode is required' })
  }
  if (cleanAddr.phone && !/^[6-9]\d{9}$/.test(cleanAddr.phone)) {
    return res.status(400).json({ error: 'Valid 10-digit phone number is required' })
  }

  const site = await getSiteConfig()
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()

    // validate + price items, group by seller
    const groups = new Map<string, any[]>()
    const reserved = new Map<string, number>() // `${productId}|${variant}` → qty already claimed in this order
    let subtotal = 0
    for (const item of items) {
      const product = await queryOne(
        `SELECT p.*, s.status AS seller_status FROM products p JOIN sellers s ON s.id = p.seller_id
         WHERE p.id = ? AND p.status = 'approved' FOR UPDATE`, [item.productId])
      if (!product) throw Object.assign(new Error(`Product unavailable: ${item.productId}`), { status: 400 })
      if (product.seller_status !== 'approved') throw Object.assign(new Error('Seller account is not active'), { status: 400 })

      // variant-aware pricing/stock: if the product defines variants and the
      // cart picked one, price + stock come from that variant
      const variants = parseJson(product.variants, [])
      const variantLabel = item.variant || ''
      let variant: any = null
      let unitPrice = Number(product.price)
      let available = Number(product.stock)
      if (variants.length) {
        if (!variantLabel) throw Object.assign(new Error(`Please choose a variant for ${product.name}`), { status: 400 })
        variant = variants.find((v: any) => v.label === variantLabel)
        if (!variant) throw Object.assign(new Error(`Variant "${variantLabel}" unavailable for ${product.name}`), { status: 400 })
        unitPrice = Number(variant.price ?? product.price)
        available = Number(variant.stock ?? product.stock)
      }
      const key = `${product.id}|${variantLabel}`
      const alreadyReserved = reserved.get(key) || 0
      if (available - alreadyReserved < Number(item.qty)) {
        throw Object.assign(new Error(`Insufficient stock for ${product.name}${variantLabel ? ` (${variantLabel})` : ''}`), { status: 400 })
      }
      reserved.set(key, alreadyReserved + Number(item.qty))

      subtotal += unitPrice * Number(item.qty)
      const sellerItems = groups.get(product.seller_id) || []
      sellerItems.push({
        product, qty: Number(item.qty), unitPrice, variant,
        variantLabel, sku: item.sku || variant?.sku || product.sku || '',
        image: item.image || product.image || '',
      })
      groups.set(product.seller_id, sellerItems)
    }

    // coupon
    const coupon = couponCode ? await getCoupon(couponCode) : null
    if (couponCode && !coupon) throw Object.assign(new Error('Invalid or expired coupon'), { status: 400 })
    const shipOpt = shippingOption === 'express' ? site.expressCharge : site.standardCharge
    const baseShipping = subtotal >= Number(site.freeAbove ?? 499) ? 0 : shipOpt
    const { discount, freeShipping } = couponDiscount(coupon, subtotal, baseShipping)
    const shipping = freeShipping ? 0 : baseShipping
    const gst = Math.round((subtotal - discount) * Number(site.taxRate || 0.05))
    const total = subtotal - discount + shipping + gst

    // create order
    const id = genOrderId()
    const userId = req.auth?.role === 'customer' ? req.auth.sub : null
    await conn.execute(
      `INSERT INTO orders (id, user_id, customer_name, customer_phone, address, status, payment_method,
         subtotal, discount, shipping, gst, total, coupon_code, shipping_option)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, userId, cleanAddr.name, cleanAddr.phone, JSON.stringify(cleanAddr), 'pending', paymentMethod,
       subtotal, discount, shipping, gst, total, coupon?.code || null, shippingOption])

    // items + stock decrement
    for (const [sellerId, sellerItems] of groups) {
      for (const it of sellerItems) {
        await conn.execute(
          `INSERT INTO order_items (order_id, product_id, seller_id, name, image, variant_label, sku, qty, unit_price)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [id, it.product.id, sellerId, it.product.name, it.image, it.variantLabel, it.sku, it.qty, it.unitPrice])
        await conn.execute('UPDATE products SET stock = stock - ? WHERE id = ?', [it.qty, it.product.id])
        // if a variant was purchased, decrement its stock inside the variants JSON too
        if (it.variant) {
          const vs = parseJson(it.product.variants, []).map((v: any) =>
            v.label === it.variantLabel ? { ...v, stock: Math.max(0, Number(v.stock ?? it.product.stock) - it.qty) } : v)
          await conn.execute('UPDATE products SET variants = ? WHERE id = ?', [JSON.stringify(vs), it.product.id])
        }
        await conn.execute(
          `INSERT INTO inventory_log (seller_id, product_id, variant_label, delta, stock_after, note)
           VALUES (?,?,?,?,?,?)`,
          [sellerId, it.product.id, it.variantLabel, -it.qty,
           (it.variant ? Number(it.variant.stock ?? it.product.stock) : Number(it.product.stock)) - it.qty,
           `Order ${id}`])
      }
    }

    // coupon usage
    if (coupon) {
      await conn.execute('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?', [coupon.id])
    }

    await conn.commit()

    // notifications: each seller gets their order slice; admins get a heads-up
    for (const [sellerId, sellerItems] of groups) {
      const itemCount = sellerItems.reduce((s, i) => s + i.qty, 0)
      const value = sellerItems.reduce((s, i) => s + i.unitPrice * i.qty, 0)
      notify('seller', sellerId, 'new_order', `New order ${id}`,
        `${itemCount} item(s) worth ₹${value.toLocaleString('en-IN')} — fulfil from your Orders page`, `/seller/orders/${id}`)
    }
    notifyAdmins('new_order', `New order ${id} received`, `${address.name} · ₹${total.toLocaleString('en-IN')}`, '/admin/orders')

    const order = await orderWithItems(id)
    res.status(201).json({ order })
  } catch (err: any) {
    await conn.rollback()
    res.status(err.status || 500).json({ error: err.message || 'Order failed' })
  } finally {
    conn.release()
  }
})

/* --------------------------- customer orders --------------------------- */

router.get('/orders', authRequired(['customer']), loadUser, async (req, res) => {
  const rows = await query('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC', [req.user.id])
  const out = []
  for (const o of rows) {
    const items = await query('SELECT * FROM order_items WHERE order_id = ?', [o.id])
    out.push(shapeOrder(o, items))
  }
  res.json({ orders: out })
})

// GET /api/orders/track/:id — public order tracking by ID (frontend TrackOrder)
// GET /api/coupons — public list of currently-valid coupons for the deals section
router.get('/coupons', async (_req, res) => {
  const rows = await query('SELECT * FROM coupons WHERE active = 1 ORDER BY created_at DESC')
  const today = todayKey()
  const coupons = rows
    .filter((c: any) =>
      (!c.starts_at || today >= String(c.starts_at).slice(0, 10)) &&
      (!c.ends_at || today <= String(c.ends_at).slice(0, 10)) &&
      !(c.usage_limit && c.used_count >= c.usage_limit))
    .map((c: any) => ({
      code: c.code,
      description: c.description || c.desc || '',
      type: c.type,
      value: Number(c.value),
      minOrder: Number(c.min_order || 0),
      endsAt: c.ends_at || null,
    }))
  res.json({ coupons })
})

router.get('/orders/track/:id', async (req, res) => {
  const order = await orderWithItems(req.params.id)
  if (!order) return res.status(404).json({ error: 'Order not found' })
  res.json({ order })
})

router.get('/orders/:id', authRequired(['customer', 'seller', 'admin']), async (req, res) => {
  const order = await orderWithItems(req.params.id)
  if (!order) return res.status(404).json({ error: 'Order not found' })
  const { role, sub } = req.auth!
  if (role === 'customer' && order.user_id !== sub) return res.status(403).json({ error: 'Not your order' })
  if (role === 'seller' && !order.items.some((i: any) => i.seller_id === sub)) {
    return res.status(403).json({ error: 'Order does not contain your items' })
  }
  res.json({ order })
})

// invoice access: logged-in roles as below; guests prove ownership with ?phone= matching the order phone
const normPhone = (p: any) => String(p || '').replace(/\D/g, '').slice(-10)
const guestOk = (order: any, phone: any) => {
  const p = normPhone(phone)
  return !!p && p === normPhone(order.customer_phone)
}

// invoice data — customer/seller/admin token, or guest with matching phone
router.get('/orders/:id/invoice', optionalAuth, async (req, res) => {
  const order = await orderWithItems(req.params.id)
  if (!order) return res.status(404).json({ error: 'Order not found' })
  const role = req.auth?.role, sub = req.auth?.sub
  if (!role && !guestOk(order, req.query.phone)) {
    return res.status(403).json({ error: 'Login or provide the phone number used at checkout' })
  }
  if (role === 'customer' && order.user_id !== sub) return res.status(403).json({ error: 'Not your order' })
  if (role === 'seller' && !order.items.some((i: any) => i.seller_id === sub)) {
    return res.status(403).json({ error: 'Order does not contain your items' })
  }
  const site = await getSiteConfig()
  res.json({
    invoice: {
      order: { ...order, created_at: order.created_at },
      seller: role === 'seller' ? await queryOne('SELECT * FROM sellers WHERE id = ?', [sub]) : null,
      site: { contactEmail: 'support@freshfarms.com', contactPhone: '', ...site },
    },
  })
})

// GET /api/orders/:id/invoice/pdf — downloadable PDF invoice (same access rules)
router.get('/orders/:id/invoice/pdf', optionalAuth, async (req, res) => {
  const order = await orderWithItems(req.params.id)
  if (!order) return res.status(404).json({ error: 'Order not found' })
  const role = req.auth?.role, sub = req.auth?.sub
  if (!role && !guestOk(order, req.query.phone)) {
    return res.status(403).json({ error: 'Login or provide the phone number used at checkout' })
  }
  if (role === 'customer' && order.user_id !== sub) return res.status(403).json({ error: 'Not your order' })
  const sellerScope = role === 'seller' ? sub : undefined
  if (role === 'seller' && !order.items.some((i: any) => i.seller_id === sub)) {
    return res.status(403).json({ error: 'Order does not contain your items' })
  }
  const sellerIds = [...new Set(order.items.map((i: any) => i.seller_id))]
  const sellers = sellerIds.length
    ? await query(`SELECT * FROM sellers WHERE id IN (${sellerIds.map(() => '?').join(',')})`, sellerIds)
    : []
  const site = await getSiteConfig()
  sendInvoicePdf(res, { order, sellers, site, scopeSellerId: sellerScope })
})

/* --------------------- cancel / return requests ------------------------ */

for (const type of ['cancel', 'return'] as const) {
  router.post(`/orders/:id/${type}-request`, authRequired(['customer']), loadUser, async (req, res) => {
    const order = await queryOne('SELECT * FROM orders WHERE id = ? AND user_id = ?', [req.params.id, req.user.id])
    if (!order) return res.status(404).json({ error: 'Order not found' })
    const existing = await queryOne('SELECT id FROM order_requests WHERE order_id = ? AND type = ? AND status = ?',
      [order.id, type, 'new'])
    if (existing) return res.status(409).json({ error: 'A request is already pending for this order' })
    const id = uid()
    await execute('INSERT INTO order_requests (id, order_id, user_id, type, reason) VALUES (?,?,?,?,?)',
      [id, order.id, req.user.id, type, req.body?.reason || ''])
    notifyAdmins('order_request', `${type === 'cancel' ? 'Cancellation' : 'Return/refund'} request — ${order.id}`,
      req.body?.reason || 'No reason given', '/admin/order-requests')
    res.status(201).json({ request: { id, orderId: order.id, type, status: 'new' } })
  })
}

// GET /api/orders/:id/requests — customer sees status of their own cancel/return requests
router.get('/orders/:id/requests', authRequired(['customer']), loadUser, async (req, res) => {
  const order = await queryOne('SELECT id FROM orders WHERE id = ? AND user_id = ?', [req.params.id, req.user.id])
  if (!order) return res.status(404).json({ error: 'Order not found' })
  const rows = await query('SELECT * FROM order_requests WHERE order_id = ? ORDER BY created_at DESC', [order.id])
  res.json({ requests: rows })
})

/* ------------------------------ seller --------------------------------- */

// GET /api/seller/orders — orders containing this seller's items
router.get('/seller/orders', authRequired(['seller']), loadSeller, async (req, res) => {
  const rows = await query(
    `SELECT DISTINCT o.* FROM orders o
     JOIN order_items i ON i.order_id = o.id
     WHERE i.seller_id = ? ORDER BY o.created_at DESC`, [req.seller.id])
  const out = []
  for (const o of rows) {
    const items = await query('SELECT * FROM order_items WHERE order_id = ? AND seller_id = ?', [o.id, req.seller.id])
    out.push({ ...shapeOrder(o, items), myGroups: items })
  }
  res.json({ orders: out })
})

router.get('/seller/orders/:id', authRequired(['seller']), loadSeller, async (req, res) => {
  const order = await orderWithItems(req.params.id)
  if (!order) return res.status(404).json({ error: 'Order not found' })
  const myItems = order.items.filter((i: any) => i.seller_id === req.seller.id)
  if (!myItems.length) return res.status(403).json({ error: 'Order does not contain your items' })
  res.json({ order: { ...order, myGroups: myItems, items: myItems } })
})

// PATCH /api/seller/orders/:id/fulfilment
// body: { status: 'confirmed'|'processing'|'packed'|'shipped'|'delivered'|'cancelled', courier?, tracking? }
router.patch('/seller/orders/:id/fulfilment', authRequired(['seller']), loadSeller, async (req, res) => {
  const { status, courier, tracking } = req.body || {}
  const allowed = ['confirmed', 'processing', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'cancelled']
  if (!allowed.includes(status)) return res.status(400).json({ error: `Invalid fulfilment status: ${status}` })
  if (status === 'shipped' && (!courier || !tracking)) {
    return res.status(400).json({ error: 'Courier name and tracking number are required to ship' })
  }

  const items = await query(
    'SELECT * FROM order_items WHERE order_id = ? AND seller_id = ?', [req.params.id, req.seller.id])
  if (!items.length) return res.status(404).json({ error: 'No items of yours in this order' })

  // unpaid online orders can't move forward — COD is exempt (pay on delivery)
  if (status !== 'cancelled') {
    const ord = await queryOne('SELECT payment_method, payment_status FROM orders WHERE id = ?', [req.params.id])
    if (ord && ord.payment_method !== 'cod' && ord.payment_status !== 'paid') {
      return res.status(400).json({ error: 'Order is not paid yet — fulfilment is blocked until payment is confirmed' })
    }
  }

  // state machine per seller group: pending/confirmed → processing → packed → shipped → delivered
  const flow: Record<string, string[]> = {
    pending: ['confirmed', 'cancelled'],
    confirmed: ['processing', 'cancelled'],
    processing: ['packed', 'cancelled'],
    packed: ['shipped'],
    shipped: ['out_for_delivery', 'delivered'],
    out_for_delivery: ['delivered'],
    delivered: [],
    cancelled: [],
  }
  const current = items[0].fulfilment_status
  const permitted = flow[current] || []
  // all seller items must be at the same stage to advance together
  const uniform = items.every((i) => i.fulfilment_status === current)
  if (!uniform) return res.status(400).json({ error: 'Your items are at mixed fulfilment stages' })
  if (!permitted.includes(status)) {
    return res.status(400).json({ error: `Cannot move from "${current}" to "${status}"` })
  }

  if (status === 'cancelled') {
    // restock items (product total + the purchased variant)
    const items = await query('SELECT * FROM order_items WHERE order_id = ? AND seller_id = ?', [req.params.id, req.seller.id])
    for (const i of items) {
      await execute('UPDATE products SET stock = stock + ? WHERE id = ?', [i.qty, i.product_id])
      const prod = await queryOne('SELECT variants FROM products WHERE id = ?', [i.product_id])
      const vs = bumpVariantStock(prod?.variants, i.variant_label, i.qty)
      if (vs) await execute('UPDATE products SET variants = ? WHERE id = ?', [vs, i.product_id])
    }
  }

  await execute(
    `UPDATE order_items SET fulfilment_status = ?, courier = COALESCE(?, courier),
       tracking = COALESCE(?, tracking), fulfilled_at = IF(? = 'delivered', NOW(), fulfilled_at),
       status_changed_at = NOW()
     WHERE order_id = ? AND seller_id = ?`,
    [status, courier || null, tracking || null, status, req.params.id, req.seller.id])

  // record finance transaction on delivery
  if (status === 'delivered') {
    const gross = items.reduce((s, i) => s + Number(i.unit_price) * i.qty, 0)
    const commPct = req.seller.commission_pct != null ? Number(req.seller.commission_pct) / 100 : 0.12
    const commission = Math.round(gross * commPct)
    await execute(
      `INSERT INTO transactions (seller_id, type, order_id, description, gross, commission, net, status)
       VALUES (?,?,?,?,?,?,?,'completed')`,
      [req.seller.id, 'sale', req.params.id, `Order ${req.params.id} fulfilled`, gross, commission, gross - commission])
    await execute(
      `INSERT INTO transactions (seller_id, type, order_id, description, gross, commission, net, status)
       VALUES (?,?,?,?,0,0,?,'completed')`,
      [req.seller.id, 'commission', req.params.id, `Commission on order ${req.params.id}`, -commission])
  }

  // refresh overall order status
  const allItems = await query('SELECT * FROM order_items WHERE order_id = ?', [req.params.id])
  const derived = deriveStatus(allItems)
  await execute('UPDATE orders SET status = ? WHERE id = ?', [derived, req.params.id])

  // notify the customer on shipment/delivery (guest orders have no user_id)
  const ord = await queryOne('SELECT user_id, customer_name FROM orders WHERE id = ?', [req.params.id])
  if (ord?.user_id) {
    if (status === 'shipped') {
      notifyCustomer(ord.user_id, 'order_shipped', `Order ${req.params.id} shipped`,
        courier ? `Via ${courier}${tracking ? ` · Tracking: ${tracking}` : ''}` : 'Your order is on the way', `/track-order`)
    } else if (status === 'delivered') {
      notifyCustomer(ord.user_id, 'order_delivered', `Order ${req.params.id} delivered`,
        'Enjoy your order! Raise a return within the return window if needed.', `/account/orders/${req.params.id}`)
    }
  }

  // keep admins in the loop when a seller ships an order
  if (status === 'shipped') {
    notifyAdmins('order_shipped', `Order ${req.params.id} shipped`,
      `${req.seller.business_name || 'A seller'} marked it shipped`, '/admin/orders')
  }

  const order = await orderWithItems(req.params.id)
  res.json({ order })
})

/* ------------------------------ admin ---------------------------------- */

router.get('/admin/orders', authRequired(['admin']), loadAdmin, async (req, res) => {
  const { status, q, seller, from, to } = req.query as any
  const where: string[] = ['1=1']
  const params: any[] = []
  if (status && status !== 'all') { where.push('o.status = ?'); params.push(status) }
  if (q) { where.push('(o.id LIKE ? OR o.customer_name LIKE ?)'); const like = `%${q}%`; params.push(like, like) }
  if (from) { where.push('o.created_at >= ?'); params.push(from) }
  if (to) { where.push('o.created_at <= ?'); params.push(`${to} 23:59:59`) }
  let sql = `SELECT DISTINCT o.* FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${where.join(' AND ')}`
  const p2 = [...params]
  if (seller && seller !== 'all') { sql += ' AND i.seller_id = ?'; p2.push(seller) }
  sql += ' ORDER BY o.created_at DESC LIMIT 500'
  const rows = await query(sql, p2)
  const out = []
  for (const o of rows) {
    const items = await query('SELECT * FROM order_items WHERE order_id = ?', [o.id])
    out.push(shapeOrder(o, items))
  }
  res.json({ orders: out })
})

router.get('/admin/orders/:id', authRequired(['admin']), loadAdmin, async (req, res) => {
  const order = await orderWithItems(req.params.id)
  if (!order) return res.status(404).json({ error: 'Order not found' })
  res.json({ order })
})

// PATCH /api/admin/orders/:id — cancel / mark refunded (mirrors allowedOrderActions)
router.patch('/admin/orders/:id', authRequired(['admin']), loadAdmin, async (req, res) => {
  const { status, note } = req.body || {}
  const order = await queryOne('SELECT * FROM orders WHERE id = ?', [req.params.id])
  if (!order) return res.status(404).json({ error: 'Order not found' })
  const cancellable = ['pending', 'confirmed', 'processing', 'packed', 'shipped', 'out_for_delivery'].includes(order.status)
  if (status === 'cancelled' && !cancellable) {
    return res.status(400).json({ error: `Cannot cancel an order in "${order.status}" status` })
  }
  if (status === 'refunded' && !['delivered', 'cancelled'].includes(order.status)) {
    return res.status(400).json({ error: 'Only delivered or cancelled orders can be refunded' })
  }
  const allowed = ['cancelled', 'refunded']
  if (!allowed.includes(status)) return res.status(400).json({ error: `Invalid admin action: ${status}` })

  if (status === 'cancelled') {
    // restock items (product total + the purchased variant)
    const items = await query('SELECT * FROM order_items WHERE order_id = ?', [order.id])
    for (const i of items) {
      await execute('UPDATE products SET stock = stock + ? WHERE id = ?', [i.qty, i.product_id])
      const prod = await queryOne('SELECT variants FROM products WHERE id = ?', [i.product_id])
      const vs = bumpVariantStock(prod?.variants, i.variant_label, i.qty)
      if (vs) await execute('UPDATE products SET variants = ? WHERE id = ?', [vs, i.product_id])
      await execute('UPDATE order_items SET fulfilment_status = ? WHERE id = ?', ['cancelled', i.id])
    }
  }
  await execute('UPDATE orders SET status = ? WHERE id = ?', [status, order.id])
  const updated = await orderWithItems(order.id)
  res.json({ order: updated, note })
})

/* ------------------------- admin: order requests ------------------------ */

router.get('/admin/order-requests', authRequired(['admin']), loadAdmin, async (req, res) => {
  const rows = await query('SELECT * FROM order_requests ORDER BY created_at DESC LIMIT 200')
  res.json({ requests: rows.map((r) => ({ ...r, reason: r.reason || '' })) })
})

router.patch('/admin/order-requests/:id', authRequired(['admin']), loadAdmin, async (req, res) => {
  const { status } = req.body || {}
  if (!['approved', 'rejected', 'new'].includes(status)) return res.status(400).json({ error: 'Invalid status' })
  await execute('UPDATE order_requests SET status = ? WHERE id = ?', [status, req.params.id])
  const row = await queryOne('SELECT * FROM order_requests WHERE id = ?', [req.params.id])
  res.json({ request: row })
})

/* --------------------- auto-deliver stale shipments -------------------- */

// marks items stuck in shipped/out_for_delivery beyond site.autoDeliverDays as delivered.
// runs on a timer from index.ts — same finance + notification side-effects as manual delivery.
export async function autoDeliverStaleOrders() {
  const site = await getSiteConfig()
  const days = Number(site.autoDeliverDays ?? 3)
  if (!(days > 0)) return { delivered: 0 }

  const stale = await query(
    `SELECT * FROM order_items
     WHERE fulfilment_status IN ('shipped','out_for_delivery')
       AND TIMESTAMPDIFF(HOUR, COALESCE(status_changed_at, created_at), NOW()) >= ?
     LIMIT 300`, [days * 24])
  if (!stale.length) return { delivered: 0 }

  // group stale items by order+seller so finance is recorded once per seller slice
  const groups = new Map<string, any[]>()
  for (const i of stale) {
    const k = `${i.order_id}|${i.seller_id}`
    groups.set(k, [...(groups.get(k) || []), i])
  }

  let delivered = 0
  for (const [key, items] of groups) {
    const [orderId, sellerId] = key.split('|')
    const seller = await queryOne('SELECT * FROM sellers WHERE id = ?', [sellerId])
    if (!seller) continue

    const gross = items.reduce((s, i) => s + Number(i.unit_price) * i.qty, 0)
    const commPct = seller.commission_pct != null ? Number(seller.commission_pct) / 100 : 0.12
    const commission = Math.round(gross * commPct)

    for (const i of items) {
      await execute(
        `UPDATE order_items SET fulfilment_status = 'delivered', fulfilled_at = COALESCE(fulfilled_at, NOW()),
           status_changed_at = NOW() WHERE id = ?`, [i.id])
    }
    await execute(
      `INSERT INTO transactions (seller_id, type, order_id, description, gross, commission, net, status)
       VALUES (?, 'sale', ?, ?, ?, ?, ?, 'completed')`,
      [sellerId, orderId, `Order ${orderId} auto-delivered`, gross, commission, gross - commission])
    await execute(
      `INSERT INTO transactions (seller_id, type, order_id, description, gross, commission, net, status)
       VALUES (?, 'commission', ?, ?, 0, 0, ?, 'completed')`,
      [sellerId, orderId, `Commission on order ${orderId}`, -commission])

    const allItems = await query('SELECT fulfilment_status FROM order_items WHERE order_id = ?', [orderId])
    await execute('UPDATE orders SET status = ? WHERE id = ?', [deriveStatus(allItems), orderId])

    const ord = await queryOne('SELECT user_id FROM orders WHERE id = ?', [orderId])
    if (ord?.user_id) {
      notifyCustomer(ord.user_id, 'order_delivered', `Order ${orderId} delivered`,
        'Auto-confirmed after the delivery window. Enjoy your order!', `/account/orders/${orderId}`)
    }
    delivered += items.length
  }
  return { delivered }
}

export default router
