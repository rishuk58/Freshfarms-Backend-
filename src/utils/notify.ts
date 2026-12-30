import { execute, query } from '../db'
import { uid } from './helpers'

type Role = 'customer' | 'seller' | 'admin'

// insert one notification for a specific user
export async function notify(userType: Role, userId: string, type: string, title: string, description = '', link = '') {
  try {
    await execute(
      'INSERT INTO notifications (id, user_type, user_id, type, title, description, link) VALUES (?,?,?,?,?,?,?)',
      [uid(), userType, userId, type, title, description, link])
  } catch (e) {
    console.error('notify() failed:', e)
  }
}

// notify every approved seller
export async function notifySellers(type: string, title: string, description = '', link = '') {
  const sellers = await query("SELECT id FROM sellers WHERE status = 'approved'")
  for (const s of sellers) await notify('seller', s.id, type, title, description, link)
}

// notify every admin
export async function notifyAdmins(type: string, title: string, description = '', link = '') {
  const admins = await query('SELECT id FROM admins')
  for (const a of admins) await notify('admin', a.id, type, title, description, link)
}

// notify a specific customer
export const notifyCustomer = (userId: string, type: string, title: string, description = '', link = '') =>
  notify('customer', userId, type, title, description, link)
