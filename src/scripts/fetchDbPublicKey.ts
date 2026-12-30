// One-off utility: retrieves the MySQL server's RSA public key used by
// caching_sha2_password authentication, so it can be pinned via
// DB_SERVER_PUBLIC_KEY. This makes the password exchange safe on non-TLS
// connections (Railway MySQL private network has no TLS certificates).
//
// Run it ONCE against the PUBLIC endpoint (Railway: enable Public Access on
// the MySQL service → Settings → Networking, then use MYSQL_PUBLIC_URL parts):
//
//   DB_HOST=... DB_PORT=... DB_USER=... DB_PASSWORD=... DB_NAME=... \
//     npx tsx src/scripts/fetchDbPublicKey.ts
//
// Then set DB_SERVER_PUBLIC_KEY on the backend service in Railway and
// redeploy. You can disable Public Access afterwards.
import 'dotenv/config'
import mysql from 'mysql2/promise'
import { authPlugins } from 'mysql2'

async function main() {
  let captured = ''
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'freshfarms',
    allowPublicKeyRetrieval: true, // one-off key retrieval only — never in the app pool
    authPlugins: {
      caching_sha2_password: authPlugins.caching_sha2_password({
        onServerPublicKey: (key: Buffer) => { captured = key.toString('utf8') },
      }),
    },
  })
  await conn.query('SELECT 1')
  await conn.end()

  if (!captured) {
    console.error('Connected, but the server did not send an RSA public key.')
    console.error('The account may already use fast-auth caching or a different plugin.')
    process.exit(1)
  }
  console.log('\n=== Server RSA public key — copy EVERYTHING below into DB_SERVER_PUBLIC_KEY ===\n')
  console.log(captured.trim())
  console.log('\n=== End of key ===\n')
}

main().catch((e) => { console.error('Failed:', e.message); process.exit(1) })
