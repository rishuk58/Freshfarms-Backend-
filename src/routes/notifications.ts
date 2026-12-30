import { Router } from 'express'
import { query, queryOne, execute } from '../db'
import { authRequired } from '../middleware/auth'

const router = Router()

// GET /api/notifications?unread=1 — own notifications for the token's role+id
router.get('/', authRequired(['customer', 'seller', 'admin']), async (req, res) => {
  const { role, sub } = req.auth!
  const unreadOnly = req.query.unread === '1'
  const rows = await query(
    `SELECT * FROM notifications WHERE user_type = ? AND user_id = ?
     ${unreadOnly ? 'AND is_read = 0' : ''} ORDER BY created_at DESC LIMIT 100`,
    [role, sub])
  const unread = await queryOne(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_type = ? AND user_id = ? AND is_read = 0',
    [role, sub])
  res.json({
    notifications: rows.map((n) => ({ ...n, is_read: !!n.is_read })),
    unreadCount: unread?.n || 0,
  })
})

// PATCH /api/notifications/:id/read
router.patch('/:id/read', authRequired(['customer', 'seller', 'admin']), async (req, res) => {
  const { role, sub } = req.auth!
  await execute('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_type = ? AND user_id = ?',
    [req.params.id, role, sub])
  res.json({ message: 'Marked as read' })
})

// POST /api/notifications/read-all
router.post('/read-all', authRequired(['customer', 'seller', 'admin']), async (req, res) => {
  const { role, sub } = req.auth!
  await execute('UPDATE notifications SET is_read = 1 WHERE user_type = ? AND user_id = ? AND is_read = 0',
    [role, sub])
  res.json({ message: 'All marked as read' })
})

export default router
