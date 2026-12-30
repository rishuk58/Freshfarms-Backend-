import { Router } from 'express'
import crypto from 'crypto'
import { execute } from '../db'

const router = Router()

const KEY_ID = process.env.RAZORPAY_KEY_ID || ''
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || ''
const configured = () => !!(KEY_ID && KEY_SECRET && KEY_ID.startsWith('rzp_'))

// GET /api/payments/config — public; key_id is safe to expose (it's public by design)
router.get('/config', (_req, res) => {
  res.json({ keyId: configured() ? KEY_ID : '', configured: configured() })
})

// POST /api/payments/order — create a Razorpay order
// body: { amount (INR), receipt?, notes? } → { orderId, amount (paise), currency, keyId }
router.post('/order', async (req, res) => {
  if (!configured()) return res.status(503).json({ error: 'Razorpay is not configured' })
  const amountINR = Number(req.body?.amount)
  if (!Number.isFinite(amountINR) || amountINR <= 0) {
    return res.status(400).json({ error: 'Valid amount required' })
  }
  const amountPaise = Math.round(amountINR * 100)
  try {
    const r = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64'),
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt: String(req.body?.receipt || `ff_${Date.now()}`).slice(0, 40),
        notes: req.body?.notes || {},
      }),
    })
    const data: any = await r.json()
    if (!r.ok) return res.status(502).json({ error: data?.error?.description || 'Razorpay order failed' })
    res.json({ orderId: data.id, amount: data.amount, currency: data.currency, keyId: KEY_ID })
  } catch (e: any) {
    res.status(502).json({ error: e?.message || 'Could not reach Razorpay' })
  }
})

// POST /api/payments/verify — verify checkout signature, then mark our order paid
// body: { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId? (our FF- id) }
router.post('/verify', async (req, res) => {
  if (!configured()) return res.status(503).json({ error: 'Razorpay is not configured' })
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId } = req.body || {}
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Missing payment fields' })
  }
  const expected = crypto
    .createHmac('sha256', KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex')
  if (expected !== razorpay_signature) {
    return res.status(400).json({ error: 'Payment verification failed' })
  }
  // signature valid → if our order id was passed, mark it paid
  if (orderId) {
    await execute(
      `UPDATE orders SET payment_status = 'paid', payment_method = 'razorpay',
         razorpay_order_id = ?, razorpay_payment_id = ? WHERE id = ?`,
      [razorpay_order_id, razorpay_payment_id, orderId])
  }
  res.json({ verified: true })
})

export default router
