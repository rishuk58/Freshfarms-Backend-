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
