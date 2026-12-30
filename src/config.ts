import dotenv from 'dotenv'
dotenv.config()

export const config = {
  port: Number(process.env.PORT || 5000),
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'freshfarms',
    // TLS — only enable if the MySQL server supports it (Railway private network does NOT)
    ssl: process.env.DB_SSL === 'true'
      ? { rejectUnauthorized: process.env.DB_SSL_VERIFY !== 'false' }
      : undefined,
    // PEM-encoded RSA public key of the MySQL server. Required for
    // caching_sha2_password auth over non-TLS connections (e.g. Railway MySQL
    // private network) — pins the key so the password exchange can't be MITM'd.
    // Retrieve once with: npm run db:key
    // PEM may arrive with literal \n escapes if pasted as a single line — normalize
    serverPublicKey: process.env.DB_SERVER_PUBLIC_KEY
      ? process.env.DB_SERVER_PUBLIC_KEY.replace(/\\n/g, '\n').trim()
      : undefined,
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'dev_secret_change_me',
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
  },
  adminSeed: {
    email: process.env.ADMIN_EMAIL || 'admin@freshfarms.com',
    password: process.env.ADMIN_PASSWORD || 'admin123',
  },
  locationApi: {
    baseUrl: process.env.LOCATION_API_BASE_URL || '',
    key: process.env.LOCATION_API_KEY || '',
    // path appended to base URL for address search, e.g. '/api/v1/addresses/search'
    searchPath: process.env.LOCATION_API_SEARCH_PATH || '/api/surfsync/v1/search',
  },
}
