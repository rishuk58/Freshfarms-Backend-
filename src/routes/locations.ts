import { Router } from 'express'
import { config } from '../config'

const router = Router()

// GET /api/locations/search?q=... — proxies the SurfSync location API.
// The API key stays server-side; the browser only talks to us.
router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim()
  if (q.length < 3) return res.json({ results: [] })

  const { baseUrl, key, searchPath } = config.locationApi
  if (!baseUrl || !key || key.includes('YOUR_')) {
    return res.json({ results: [], configured: false })
  }

  try {
    const url = `${baseUrl.replace(/\/$/, '')}${searchPath}?q=${encodeURIComponent(q)}&limit=8`
    const upstream = await fetch(url, {
      headers: { 'X-API-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    })
    if (!upstream.ok) {
      return res.status(502).json({ error: 'Location API error', results: [] })
    }
    const data: any = await upstream.json()
    // Pass through common list shapes: {results:[...]}, {data:[...]}, {addresses:[...]}, or bare array
    const results = Array.isArray(data) ? data
      : data.results || data.data || data.addresses || data.items || []
    res.json({ results, configured: true })
  } catch {
    res.status(502).json({ error: 'Location API unreachable', results: [] })
  }
})

export default router
