// Applies database/schema.sql to the configured database (DB_* env vars).
// Safe to run repeatedly: every statement is CREATE TABLE IF NOT EXISTS.
// The CREATE DATABASE / USE lines are skipped — the target schema comes from
// DB_NAME, which matters on hosted MySQL (Railway) where the database name
// is assigned by the provider.
//
//   npm run db:init
import 'dotenv/config'
import fs from 'fs'
import path from 'path'
import { pool, execute } from '../db'
import { config } from '../config'

async function main() {
  const file = path.join(__dirname, '..', '..', 'database', 'schema.sql')
  const raw = fs.readFileSync(file, 'utf8')

  // strip comments FIRST — comments may contain ';' which would corrupt splitting
  const statements = raw
    .split('\n')
    .map((line) => {
      const code = line.replace(/--.*$/, '')
      return /^\s*(CREATE\s+DATABASE|USE)\b/i.test(code) ? '' : code
    })
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)

  console.log(`Applying ${statements.length} statements to database "${config.db.database}" @ ${config.db.host}:${config.db.port} ...`)
  for (const stmt of statements) {
    const label = stmt.split('\n').find((l) => /CREATE TABLE/i.test(l)) || stmt.slice(0, 50)
    await execute(stmt)
    console.log(`  ✓ ${label.trim()}`)
  }
  console.log('Schema applied.')
  await pool.end()
}

main().catch((e) => { console.error('db:init failed:', e.message); process.exit(1) })
