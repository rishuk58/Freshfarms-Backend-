import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { config } from '../config'
import { queryOne } from '../db'

export interface AuthPayload {
  sub: string
  role: 'customer' | 'seller' | 'admin'
  email?: string
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthPayload
      user?: any
      seller?: any
      admin?: any
    }
  }
}

export const signToken = (payload: AuthPayload) =>
  jwt.sign(payload, config.jwt.secret, { expiresIn: config.jwt.expiresIn } as jwt.SignOptions)

export const authRequired = (roles?: AuthPayload['role'][]) =>
  async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization || ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : null
    if (!token) return res.status(401).json({ error: 'Authentication required' })
    try {
      const payload = jwt.verify(token, config.jwt.secret) as AuthPayload
      if (roles && !roles.includes(payload.role)) {
        return res.status(403).json({ error: 'Insufficient permissions' })
      }
      req.auth = payload
      next()
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' })
    }
  }

// optional auth — attaches req.auth when a valid token is present, never fails
export const optionalAuth = async (req: Request, _res: Response, next: NextFunction) => {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (token) {
    try { req.auth = jwt.verify(token, config.jwt.secret) as AuthPayload } catch { /* ignore */ }
  }
  next()
}

export const loadUser = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.auth || req.auth.role !== 'customer') return res.status(401).json({ error: 'Customer login required' })
  const user = await queryOne('SELECT * FROM users WHERE id = ?', [req.auth.sub])
  if (!user || user.status !== 'active') return res.status(401).json({ error: 'Account not found or suspended' })
  req.user = user
  next()
}

export const loadSeller = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.auth || req.auth.role !== 'seller') return res.status(401).json({ error: 'Seller login required' })
  const seller = await queryOne('SELECT * FROM sellers WHERE id = ?', [req.auth.sub])
  if (!seller) return res.status(401).json({ error: 'Seller account not found' })
  if (seller.status === 'suspended' || seller.status === 'pending' || seller.status === 'rejected') {
    return res.status(403).json({ error: `Seller account is ${seller.status}` })
  }
  req.seller = seller
  next()
}

export const loadAdmin = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.auth || req.auth.role !== 'admin') return res.status(401).json({ error: 'Admin login required' })
  const admin = await queryOne('SELECT * FROM admins WHERE id = ?', [req.auth.sub])
  if (!admin) return res.status(401).json({ error: 'Admin account not found' })
  req.admin = admin
  next()
}
