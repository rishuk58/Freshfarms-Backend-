import { randomUUID } from 'crypto'

export const uid = () => randomUUID()

export const orderId = () => `FF-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1296).toString(36).toUpperCase().padStart(2, '0')}`

export const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

export const todayKey = () => new Date().toISOString().slice(0, 10)

export const parseJson = <T = any>(v: any, fallback: T): T => {
  if (v == null) return fallback
  if (typeof v === 'object') return v as T
  try { return JSON.parse(v) } catch { return fallback }
}

export const toBool = (v: any) => v === 1 || v === true || v === '1'

// strip sensitive fields from DB rows before sending to clients
export const publicUser = (u: any) => {
  if (!u) return u
  const { password_hash, ...rest } = u
  return rest
}
export const publicSeller = (s: any) => {
  if (!s) return s
  const { password_hash, credential_token, ...rest } = s
  return rest
}
