// Seed script — creates the default admin + demo seller + sample categories.
// Run: npm run seed   (requires DB + schema.sql already applied)
import bcrypt from 'bcryptjs'
import { config } from './config'
import { pool, queryOne, execute } from './db'
import { uid } from './utils/helpers'

const DEMO_SELLER = {
  id: 'sahyadri',
  businessName: 'Sahyadri Farms',
  ownerName: 'Sahyadri Farms',
  email: 'sahyadri@freshfarms.demo',
  phone: '+91 90000 00001',
  password: 'seller123',
  location: 'Bengaluru, Karnataka',
}

const CATEGORIES = [
  { slug: 'dehydrated-fruits', name: 'Dehydrated Fruits', tagline: 'Freeze-dried fruits bursting with natural flavour', tint: '#f6e3c2', accent: '#d98e32', subcategories: ['Freeze-dried mango', 'Freeze-dried berries', 'Fruit leather'] },
  { slug: 'fruit-powders', name: 'Fruit Powders', tagline: 'Pure fruit powders for smoothies, baking and wellness', tint: '#f3d9e0', accent: '#a34d68', subcategories: ['Berry blends', 'Tropical powders', 'Superfood mixes'] },
  { slug: 'dry-fruits', name: 'Dry Fruits', tagline: 'Premium nuts and dried fruits, chemical-free', tint: '#e2ecd8', accent: '#5b8c3e', subcategories: ['Nuts', 'Dates & raisins', 'Trail mixes'] },
  { slug: 'snacks', name: 'Healthy Snacks', tagline: 'Wholesome munching, minus the junk', tint: '#fbe3d3', accent: '#ee7b4b', subcategories: ['Candies', 'Bars', 'Crunchy bites'] },
]

async function main() {
  // admin
  const existingAdmin = await queryOne('SELECT id FROM admins WHERE email = ?', [config.adminSeed.email])
  if (!existingAdmin) {
    await execute('INSERT INTO admins (id, name, email, password_hash) VALUES (?,?,?,?)',
      [uid(), 'Administrator', config.adminSeed.email, await bcrypt.hash(config.adminSeed.password, 10)])
    console.log(`✓ Admin created: ${config.adminSeed.email} / ${config.adminSeed.password}`)
  } else {
    console.log('• Admin already exists')
  }

  // demo seller (approved, password set — for testing seller login)
  const existingSeller = await queryOne('SELECT id FROM sellers WHERE email = ?', [DEMO_SELLER.email])
  if (!existingSeller) {
    await execute(
      `INSERT INTO sellers (id, business_name, owner_name, email, phone, password_hash, status, location)
       VALUES (?,?,?,?,?,?, 'approved', ?)`,
      [DEMO_SELLER.id, DEMO_SELLER.businessName, DEMO_SELLER.ownerName, DEMO_SELLER.email,
       DEMO_SELLER.phone, await bcrypt.hash(DEMO_SELLER.password, 10), DEMO_SELLER.location])
    console.log(`✓ Demo seller created: ${DEMO_SELLER.email} / ${DEMO_SELLER.password}`)
  } else {
    console.log('• Demo seller already exists')
  }

  // categories
  for (const c of CATEGORIES) {
    const exists = await queryOne('SELECT id FROM categories WHERE slug = ?', [c.slug])
    if (!exists) {
      await execute(
        'INSERT INTO categories (slug, name, tagline, tint, accent, subcategories) VALUES (?,?,?,?,?,?)',
        [c.slug, c.name, c.tagline, c.tint, c.accent, JSON.stringify(c.subcategories)])
      console.log(`✓ Category: ${c.name}`)
    }
  }

  // default site settings + content rows
  await execute('INSERT IGNORE INTO site_settings (id, config) VALUES (1, JSON_OBJECT())')
  await execute('INSERT IGNORE INTO content (id, data) VALUES (1, JSON_OBJECT())')

  console.log('Seed complete.')
  await pool.end()
}

main().catch((e) => { console.error(e); process.exit(1) })
