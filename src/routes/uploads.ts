import { Router } from 'express'
import multer from 'multer'
import crypto from 'crypto'
import { authRequired } from '../middleware/auth'
import { queryOne, execute } from '../db'

const router = Router()

// images/files live in MySQL (uploaded_files.data) — no local disk needed,
// so uploads survive redeploys and work on serverless/ephemeral hosts.
const ensure = () => execute(`CREATE TABLE IF NOT EXISTS uploaded_files (
  id            VARCHAR(36) PRIMARY KEY,
  mime          VARCHAR(80) NOT NULL,
  original_name VARCHAR(255) NOT NULL DEFAULT '',
  size          INT NOT NULL DEFAULT 0,
  data          LONGBLOB NOT NULL,
  created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)`).catch(() => {})

const memory = multer.memoryStorage()
const fileFilter = (_req: any, file: any, cb: any) => {
  if (/^image\//.test(file.mimetype) || file.mimetype === 'application/pdf') cb(null, true)
  else cb(new Error('Only images and PDF files are allowed'))
}
const upload = multer({ storage: memory, limits: { fileSize: 5 * 1024 * 1024 }, fileFilter })

async function storeFile(f: Express.Multer.File) {
  const id = crypto.randomUUID()
  await execute(
    'INSERT INTO uploaded_files (id, mime, original_name, size, data) VALUES (?,?,?,?,?)',
    [id, f.mimetype, String(f.originalname || '').slice(0, 255), f.size, f.buffer],
  )
  return { id, url: `/api/uploads/${id}`, name: f.originalname, size: f.size }
}

// GET /api/uploads/:id — public; serves the stored blob with its mime type
router.get('/:id', async (req, res) => {
  const row = await queryOne<any>('SELECT mime, data FROM uploaded_files WHERE id = ?', [req.params.id])
  if (!row) return res.status(404).json({ error: 'File not found' })
  res.type(row.mime).send(row.data)
})

// POST /api/uploads/application-doc — public; field name "file"; single doc per call
router.post('/application-doc', upload.single('file'), async (req, res) => {
  const f = req.file
  if (!f) return res.status(400).json({ error: 'No file uploaded' })
  await ensure()
  const stored = await storeFile(f)
  res.status(201).json(stored)
})

// POST /api/uploads — seller/admin auth; field name "file" (or "files" for multiple)
router.post('/', authRequired(['seller', 'admin']), upload.array('files', 3), async (req, res) => {
  const files = (req.files as Express.Multer.File[]) || []
  if (!files.length) return res.status(400).json({ error: 'No files uploaded' })
  await ensure()
  const stored = await Promise.all(files.map(storeFile))
  res.status(201).json({ files: stored })
})

export default router
