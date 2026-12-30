import PDFDocument from 'pdfkit'
import { Response } from 'express'
import { parseJson } from './helpers'

const INK = '#1F2937'
const SOFT = '#6B7280'
const GREEN = '#285B43'
const LINE = '#E5E7EB'
const CREAM = '#F7F8FA'

const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN')}`
const fmtDate = (d: any) => {
  const dt = d ? new Date(d) : new Date()
  return isNaN(dt.getTime()) ? String(d) : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

interface InvoiceData {
  order: any
  sellers: any[]           // seller rows for all sellers in the order
  site?: any
  scopeSellerId?: string   // when seller views invoice — only their items
}

export function sendInvoicePdf(res: Response, { order, sellers, site, scopeSellerId }: InvoiceData) {
  const sellerMap = new Map(sellers.map((s) => [s.id, s]))
  let items = order.items || []
  if (scopeSellerId) items = items.filter((i: any) => i.seller_id === scopeSellerId)

  // group items by seller, preserving order
  const groups = new Map<string, any[]>()
  for (const i of items) {
    const arr = groups.get(i.seller_id) || []
    arr.push(i)
    groups.set(i.seller_id, arr)
  }

  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Invoice ${order.id}` } })
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `inline; filename="invoice-${order.id}.pdf"`)
  doc.pipe(res)

  const W = doc.page.width - 100 // usable width
  const left = 50
  let y = 50

  const ensureSpace = (need = 40) => {
    if (y + need > doc.page.height - 70) { doc.addPage(); y = 50 }
  }

  /* ------------------------------- header ------------------------------- */
  doc.font('Helvetica-Bold').fontSize(22).fillColor(GREEN).text('FreshFarms', left, y)
  doc.font('Helvetica').fontSize(9).fillColor(SOFT)
    .text('Farm-fresh groceries, delivered', left, y + 26)
  doc.font('Helvetica-Bold').fontSize(18).fillColor(INK)
    .text('TAX INVOICE', left, y, { width: W, align: 'right' })
  doc.font('Helvetica').fontSize(9).fillColor(SOFT)
    .text(`Invoice No: ${order.id}`, { width: W, align: 'right' })
    .text(`Date: ${fmtDate(order.created_at)}`, { width: W, align: 'right' })
    .text(`Order status: ${String(order.status || '').toUpperCase()}`, { width: W, align: 'right' })
  y += 60
  doc.moveTo(left, y).lineTo(left + W, y).lineWidth(1).strokeColor(LINE).stroke()
  y += 18

  /* --------------------------- billed to / payment ---------------------- */
  const addr = parseJson(order.address, {}) as any
  doc.font('Helvetica-Bold').fontSize(8).fillColor(SOFT).text('BILLED TO', left, y)
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(addr.name || order.customer_name || '', left, y + 14)
  doc.font('Helvetica').fontSize(9).fillColor(INK)
  const addrLines = [addr.line1, addr.line2, [addr.city, addr.state, addr.pincode].filter(Boolean).join(', ')]
    .filter(Boolean)
  addrLines.forEach((l: string, i: number) => doc.text(l, left, y + 28 + i * 12))
  if (order.customer_phone || addr.phone) {
    doc.text(`Ph: ${order.customer_phone || addr.phone}`, left, y + 28 + addrLines.length * 12)
  }

  const payX = left + W * 0.55
  doc.font('Helvetica-Bold').fontSize(8).fillColor(SOFT).text('PAYMENT', payX, y)
  doc.font('Helvetica').fontSize(9).fillColor(INK)
    .text(`Method: ${String(order.payment_method || 'cod').toUpperCase()}`, payX, y + 14)
    .text(`Status: ${String(order.payment_status || 'pending').toUpperCase()}`, payX, y + 26)
  if (order.coupon_code) doc.text(`Coupon: ${order.coupon_code}`, payX, y + 38)
  y += 90

  /* ------------------------------ items --------------------------------- */
  for (const [sellerId, sellerItems] of groups) {
    const seller = sellerMap.get(sellerId)
    ensureSpace(60)
    // seller banner
    doc.roundedRect(left, y, W, 22, 4).fillAndStroke(CREAM, LINE)
    doc.font('Helvetica-Bold').fontSize(9).fillColor(GREEN)
      .text(`Sold by: ${seller?.business_name || 'FreshFarms Seller'}`, left + 10, y + 7)
    doc.font('Helvetica').fontSize(8).fillColor(SOFT)
      .text(seller?.location || '', left + W - 160, y + 8, { width: 150, align: 'right' })
    y += 30

    // table header
    doc.font('Helvetica-Bold').fontSize(8).fillColor(SOFT)
    doc.text('Item', left, y)
    doc.text('Qty', left + 320, y, { width: 40, align: 'right' })
    doc.text('Rate', left + 370, y, { width: 60, align: 'right' })
    doc.text('Amount', left + W - 80, y, { width: 80, align: 'right' })
    y += 12
    doc.moveTo(left, y).lineTo(left + W, y).lineWidth(0.5).strokeColor(LINE).stroke()
    y += 8

    for (const i of sellerItems) {
      ensureSpace(30)
      const name = i.variant_label ? `${i.name} (${i.variant_label})` : i.name
      const amount = Number(i.unit_price) * Number(i.qty)
      // item name (may wrap)
      doc.font('Helvetica').fontSize(9.5).fillColor(INK)
      doc.text(name, left, y, { width: 300 })
      if (i.sku) {
        doc.font('Helvetica').fontSize(7.5).fillColor(SOFT).text(`SKU: ${i.sku}`, left, doc.y + 1)
      }
      const rowH = Math.max(doc.y - y, 14) + 4
      doc.font('Helvetica').fontSize(9.5).fillColor(INK)
      doc.text(String(i.qty), left + 320, y + 2, { width: 40, align: 'right' })
      doc.text(inr(i.unit_price), left + 370, y + 2, { width: 60, align: 'right' })
      doc.text(inr(amount), left + W - 80, y + 2, { width: 80, align: 'right' })
      y += rowH
      doc.moveTo(left, y - 4).lineTo(left + W, y - 4).lineWidth(0.3).strokeColor('#F1F3F5').stroke()
    }
    y += 14
  }

  /* ------------------------------- totals ------------------------------- */
  ensureSpace(120)
  const totalsX = left + W * 0.5
  const row = (label: string, value: string, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 9)
      .fillColor(bold ? INK : SOFT)
    doc.text(label, totalsX, y, { width: 120 })
    doc.fillColor(INK).text(value, totalsX + 120, y, { width: 90, align: 'right' })
    y += bold ? 18 : 15
  }
  // when scoped to one seller, show that seller's share of totals proportionally is complex —
  // show order-level totals with a note for seller-scoped invoices
  row('Subtotal', inr(order.subtotal))
  if (Number(order.discount) > 0) row('Discount', `- ${inr(order.discount)}`)
  row('Shipping', Number(order.shipping) === 0 ? 'FREE' : inr(order.shipping))
  row(site?.taxLabel || 'GST', inr(order.gst))
  doc.moveTo(totalsX, y).lineTo(totalsX + 210, y).lineWidth(0.8).strokeColor(LINE).stroke()
  y += 8
  doc.font('Helvetica-Bold').fontSize(13).fillColor(GREEN)
    .text('Total', totalsX, y, { width: 120 })
    .text(inr(order.total), totalsX + 120, y, { width: 90, align: 'right' })
  y += 34

  if (scopeSellerId) {
    doc.font('Helvetica').fontSize(8).fillColor(SOFT)
      .text('Note: amounts shown are order-level totals. Your payable share is calculated after marketplace commission.', left, y, { width: W })
    y += 20
  }

  /* -------------------------------- footer ------------------------------ */
  ensureSpace(80)
  doc.moveTo(left, y).lineTo(left + W, y).lineWidth(0.5).strokeColor(LINE).stroke()
  y += 12
  doc.font('Helvetica').fontSize(8).fillColor(SOFT)
    .text('This is a computer-generated invoice and does not require a signature.', left, y, { width: W })
    .text('FreshFarms · Fresh groceries, delivered · support@freshfarms.com', left, doc.y + 4, { width: W })
    .text('GST invoice fields (seller GSTIN, SAC/HSN codes, CGST/SGST split) will be added with the tax-compliance update.', left, doc.y + 4, { width: W })

  doc.end()
}
