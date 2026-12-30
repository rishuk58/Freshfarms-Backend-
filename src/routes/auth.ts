import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { query, queryOne, execute } from '../db'
import { uid, publicUser, publicSeller } from '../utils/helpers'
import { signToken, authRequired, loadUser, loadSeller, loadAdmin } from '../middleware/auth'
import { config } from '../config'

const router = Router()

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/* ------------------------------ customers ------------------------------ */

router.post('/register', async (req, res) => {
  const { name, email, phone, password } = req.body || {}
  if (!name?.trim()) return res.status(400).json({ error: 'Name is required' })
  if (!EMAIL_RE.test(email || '')) return res.status(400).json({ error: 'Valid email is required' })
  if (!password || password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' })
  const existing = await queryOne('SELECT id FROM users WHERE email = ?', [email.trim().toLowerCase()])
  if (existing) return res.status(409).json({ error: 'An account with this email already exists' })
  const id = uid()
  const hash = await bcrypt.hash(password, 10)
  await execute('INSERT INTO users (id, name, email, phone, password_hash) VALUES (?,?,?,?,?)',
    [id, name.trim(), email.trim().toLowerCase(), phone || '', hash])
  const user = await queryOne('SELECT * FROM users WHERE id = ?', [id])
  const token = signToken({ sub: id, role: 'customer', email: user!.email })
  res.status(201).json({ user: publicUser(user), token })
})

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {}
  const user = await queryOne('SELECT * FROM users WHERE email = ?', [(email || '').trim().toLowerCase()])
  if (!user) return res.status(401).json({ error: 'No account found with this email' })
  const ok = await bcrypt.compare(password || '', user.password_hash)
  if (!ok) return res.status(401).json({ error: 'Incorrect password' })
  if (user.status !== 'active') return res.status(403).json({ error: 'Account suspended' })
  const token = signToken({ sub: user.id, role: 'customer', email: user.email })
  res.json({ user: publicUser(user), token })
})

router.get('/me', authRequired(['customer']), loadUser, async (req, res) => {
  res.json({ user: publicUser(req.user) })
})

router.patch('/me', authRequired(['customer']), loadUser, async (req, res) => {
  const { name, phone, addresses } = req.body || {}
  await execute('UPDATE users SET name = COALESCE(?, name), phone = COALESCE(?, phone), addresses = COALESCE(?, addresses) WHERE id = ?',
    [name?.trim() || null, phone || null, addresses ? JSON.stringify(addresses) : null, req.user.id])
  const user = await queryOne('SELECT * FROM users WHERE id = ?', [req.user.id])
  res.json({ user: publicUser(user) })
})

/* ------------------------------ sellers ------------------------------- */

router.post('/seller/login', async (req, res) => {
  const { email, password } = req.body || {}
  const seller = await queryOne('SELECT * FROM sellers WHERE email = ?', [(email || '').trim().toLowerCase()])
  if (!seller || !seller.password_hash) {
    return res.status(401).json({ error: 'No seller account with this email — apply first or set your password' })
  }
  const ok = await bcrypt.compare(password || '', seller.password_hash)
  if (!ok) return res.status(401).json({ error: 'Incorrect password' })
  if (seller.status === 'pending') return res.status(403).json({ error: 'Your seller account is still pending approval' })
  if (seller.status === 'rejected') return res.status(403).json({ error: `Application rejected${seller.rejection_reason ? `: ${seller.rejection_reason}` : ''}` })
  if (seller.status === 'suspended') return res.status(403).json({ error: 'Seller account suspended' })
  const token = signToken({ sub: seller.id, role: 'seller', email: seller.email })
  res.json({ seller: publicSeller(seller), token })
})

// set password via credential token (sent after admin approval)
router.post('/seller/set-password', async (req, res) => {
  const { token, password } = req.body || {}
  if (!token || !password || password.length < 6) {
    return res.status(400).json({ error: 'Token and password (min 6 chars) are required' })
  }
  const seller = await queryOne('SELECT * FROM sellers WHERE credential_token = ?', [token])
  if (!seller) return res.status(400).json({ error: 'Invalid or expired setup link' })
  const hash = await bcrypt.hash(password, 10)
  await execute('UPDATE sellers SET password_hash = ?, credential_token = NULL WHERE id = ?', [hash, seller.id])
  res.json({ message: 'Password set — you can now log in' })
})

router.get('/seller/me', authRequired(['seller']), loadSeller, async (req, res) => {
  res.json({ seller: publicSeller(req.seller) })
})

/* ------------------------------ admin --------------------------------- */

router.post('/admin/login', async (req, res) => {
  const { email, password } = req.body || {}
  const admin = await queryOne('SELECT * FROM admins WHERE email = ?', [(email || '').trim().toLowerCase()])
  if (!admin) return res.status(401).json({ error: 'Invalid admin credentials' })
  const ok = await bcrypt.compare(password || '', admin.password_hash)
  if (!ok) return res.status(401).json({ error: 'Invalid admin credentials' })
  const token = signToken({ sub: admin.id, role: 'admin', email: admin.email })
  const { password_hash, ...safe } = admin
  res.json({ admin: safe, token })
})

router.get('/admin/me', authRequired(['admin']), loadAdmin, async (req, res) => {
  const { password_hash, ...safe } = req.admin
  res.json({ admin: safe })
})

/* ------------------------ password management -------------------------- */

const ROLE_TABLES = { customer: 'users', seller: 'sellers', admin: 'admins' } as const

// POST /api/auth/change-password — any logged-in role; { currentPassword, newPassword }
router.post('/change-password', authRequired(['customer', 'seller', 'admin']), async (req, res) => {
  const { currentPassword, newPassword } = req.body || {}
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' })
  }
  const table = ROLE_TABLES[req.auth!.role]
  const row = await queryOne(`SELECT id, password_hash FROM ${table} WHERE id = ?`, [req.auth!.sub])
  if (!row?.password_hash) return res.status(400).json({ error: 'No password set on this account' })
  const ok = await bcrypt.compare(currentPassword || '', row.password_hash)
  if (!ok) return res.status(401).json({ error: 'Current password is incorrect' })
  const hash = await bcrypt.hash(newPassword, 10)
  await execute(`UPDATE ${table} SET password_hash = ? WHERE id = ?`, [hash, row.id])
  res.json({ message: 'Password updated' })
})

// POST /api/auth/forgot-password — { email, role? } → creates reset token.
// Dev mode: returns resetUrl/token in the response. Production: email the link instead.
router.post('/forgot-password', async (req, res) => {
  const { email, role } = req.body || {}
  const mail = (email || '').trim().toLowerCase()
  if (!EMAIL_RE.test(mail)) return res.status(400).json({ error: 'Valid email is required' })

  const roles = role && role in ROLE_TABLES ? [role as keyof typeof ROLE_TABLES] : (Object.keys(ROLE_TABLES) as (keyof typeof ROLE_TABLES)[])
  let found: { role: keyof typeof ROLE_TABLES; id: string } | null = null
  for (const r of roles) {
    const row = await queryOne(`SELECT id FROM ${ROLE_TABLES[r]} WHERE email = ?`, [mail])
    if (row) { found = { role: r, id: row.id }; break }
  }

  const generic = { message: 'If an account exists for this email, a reset link has been sent' }
  if (!found) return res.json(generic)

  const token = `${uid()}${uid()}`
  const expires = new Date(Date.now() + 30 * 60 * 1000) // 30 minutes
  await execute('INSERT INTO password_resets (id, role, user_id, token, expires_at) VALUES (?,?,?,?,?)',
    [uid(), found.role, found.id, token, expires])

  // TODO(email): send this link via email once mail infra exists
  res.json({ ...generic, resetUrl: `/reset-password?token=${token}`, token, role: found.role })
})

// POST /api/auth/reset-password — { token, password }
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body || {}
  if (!token || !password || password.length < 6) {
    return res.status(400).json({ error: 'Token and password (min 6 chars) are required' })
  }
  const reset = await queryOne('SELECT * FROM password_resets WHERE token = ? AND used = 0', [token])
  if (!reset) return res.status(400).json({ error: 'Invalid reset link' })
  if (new Date(reset.expires_at) < new Date()) return res.status(400).json({ error: 'Reset link expired — request a new one' })
  const hash = await bcrypt.hash(password, 10)
  await execute(`UPDATE ${ROLE_TABLES[reset.role as keyof typeof ROLE_TABLES]} SET password_hash = ? WHERE id = ?`,
    [hash, reset.user_id])
  await execute('UPDATE password_resets SET used = 1 WHERE id = ?', [reset.id])
  res.json({ message: 'Password updated — you can now log in' })
})

export default router
