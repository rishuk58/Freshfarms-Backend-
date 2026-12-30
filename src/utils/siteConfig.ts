import { queryOne } from '../db'
import { parseJson } from './helpers'

export const DEFAULT_CONTENT = {
  faqs: [
    { q: 'How long does delivery take?', a: 'Standard shipping takes 3–5 business days across India.' },
    { q: 'What is your return policy?', a: 'Raise a return request within 7 days of delivery for damaged or incorrect items.' },
  ],
  policies: {},
}

export const DEFAULT_SITE = {
  announcement: '', freeAbove: 499, standardCharge: 49, expressCharge: 99, taxRate: 0.05,
  contactEmail: 'support@freshfarms.com', contactPhone: '', contactHours: '', contactAddress: '',
  heroBanner: { enabled: false, text: '', link: '/shop', cta: 'Shop now' },
  disabledPayments: [], returnWindowDays: 7, autoDeliverDays: 3,
  commissionRate: 0.12,
  // checkout definitions — mirror frontend CHECKOUT_CONFIG (data.js)
  shippingOptions: [
    { id: 'standard', label: 'Standard', eta: '3–5 business days', charge: 49, freeAbove: 499 },
    { id: 'express', label: 'Express', eta: '1–2 business days', charge: 99, freeAbove: null },
  ],
  paymentMethods: [
    { id: 'upi', label: 'UPI', desc: 'GPay, PhonePe, Paytm & more' },
    { id: 'card', label: 'Credit / Debit card', desc: 'Visa, Mastercard, RuPay' },
    { id: 'netbanking', label: 'Net banking', desc: 'All major banks' },
    { id: 'cod', label: 'Cash on delivery', desc: 'Pay when your order arrives' },
  ],
}

export async function getContent() {
  const row = await queryOne('SELECT data FROM content WHERE id = 1')
  return { ...DEFAULT_CONTENT, ...(parseJson(row?.data, {}) || {}) }
}

export async function getSite() {
  const row = await queryOne('SELECT config FROM site_settings WHERE id = 1')
  return { ...DEFAULT_SITE, ...(parseJson(row?.config, {}) || {}) }
}
