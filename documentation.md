# FreshFarms Backend — Setup & Postman Testing Guide

Node.js + Express + TypeScript + MySQL (mysql2). Base URL: `http://localhost:5000/api`

---

## 1. Setup (one time)

```bash
cd "E-Commerce backend"
npm install
```

### Configure database

1. Create the database in MySQL (e.g. via phpMyAdmin or CLI):

```sql
CREATE DATABASE freshfarms CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

2. Edit `.env` — fill in your MySQL credentials:

```
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_password
DB_NAME=freshfarms        ← change if your DB has a different name
JWT_SECRET=any_long_random_string
JWT_EXPIRES_IN=7d             # token lifetime (30m, 12h, 7d...)
```

3. Create all tables:

```bash
mysql -u root -p freshfarms < database/schema.sql
```

(or open `database/schema.sql` in phpMyAdmin → SQL tab → paste → Go)

> **Already ran schema before?** Three things were added since — run just these in your DB:
> ```sql
> ALTER TABLE products ADD COLUMN variants JSON DEFAULT NULL AFTER nutrition;
> CREATE TABLE IF NOT EXISTS password_resets (
>   id VARCHAR(36) PRIMARY KEY, role ENUM('customer','seller','admin') NOT NULL,
>   user_id VARCHAR(36) NOT NULL, token VARCHAR(80) NOT NULL,
>   expires_at TIMESTAMP NOT NULL, used TINYINT(1) NOT NULL DEFAULT 0,
>   created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_token (token)
> ) ENGINE=InnoDB;
> -- fulfilment_status gained 'out_for_delivery' — old DBs need:
> ALTER TABLE order_items MODIFY fulfilment_status
>   ENUM('pending','confirmed','processing','packed','shipped','out_for_delivery','delivered','cancelled')
>   NOT NULL DEFAULT 'pending';
> ```

4. Seed demo data (admin + seller + categories):

```bash
npm run seed
```

This creates:
- **Admin:** `admin@freshfarms.com` / `admin123` (from `.env` ADMIN_EMAIL/ADMIN_PASSWORD)
- **Demo seller:** `sahyadri@freshfarms.demo` / `seller123`
- **4 categories:** Dehydrated Fruits, Fruit Powders, Dry Fruits, Healthy Snacks

5. Run the server:

```bash
npm run dev        # development (auto-reload)
# or
npm run build && npm start   # production
```

You should see: `FreshFarms API running on http://localhost:5000/api`

---

## 2. Postman testing — step by step

### Tip: use Postman Environments
Create an environment `FreshFarms` with variables:
- `baseUrl` = `http://localhost:5000/api`
- `token` = (paste after login)
- `sellerToken`, `adminToken` = same idea

Then use `{{baseUrl}}/auth/login` etc. in URLs and `Bearer {{token}}` in the Authorization tab.

### 2.1 Admin login → get adminToken

```
POST {{baseUrl}}/auth/admin/login
Body (JSON):
{
  "email": "admin@freshfarms.com",
  "password": "admin123"
}
→ { "admin": {...}, "token": "eyJ..." }
```
Copy `token` → set `adminToken`.

### 2.2 Customer register + login

```
POST {{baseUrl}}/auth/register
{ "name": "Test Customer", "email": "test@example.com", "phone": "9999999999", "password": "test123" }

POST {{baseUrl}}/auth/login
{ "email": "test@example.com", "password": "test123" }
→ save token as `token`
```

### 2.3 Seller login → get sellerToken

```
POST {{baseUrl}}/auth/seller/login
{ "email": "sahyadri@freshfarms.demo", "password": "seller123" }
→ save token as `sellerToken`
```

### 2.4 Public catalog (no auth needed)

```
GET {{baseUrl}}/categories
GET {{baseUrl}}/products
GET {{baseUrl}}/products?category=dehydrated-fruits&sort=newest
GET {{baseUrl}}/content          ← FAQs + policies (public)
GET {{baseUrl}}/site             ← announcement, shipping config (public)
```

*(Products will be empty until a seller adds one — next step.)*

### 2.5 Seller creates a product

```
POST {{baseUrl}}/seller/products
Headers: Authorization: Bearer {{sellerToken}}
Body (JSON):
{
  "name": "Alphonso Mango Powder",
  "category": "fruit-powders",
  "subcategory": "Tropical powders",
  "description": "Pure Alphonso mango powder, freeze-dried and unsweetened. Perfect for smoothies and desserts.",
  "price": 249, "mrp": 299, "stock": 25, "packG": 100,
  "image": "https://example.com/mango.jpg",
  "gallery": ["https://example.com/mango.jpg"],
  "ingredients": ["Mango"], "allergens": [],
  "storage": "Cool dry place", "shelfLife": "12 months", "origin": "Bengaluru",
  "status": "pending_approval"
}
→ product created with status pending_approval
```

Verify it's hidden from public:
```
GET {{baseUrl}}/products   ← product NOT in list
```

### 2.6 Admin approves the product

```
GET {{baseUrl}}/admin/products?status=pending_approval   (Bearer {{adminToken}})

PATCH {{baseUrl}}/admin/products/<product_id>
{ "status": "approved" }
```

Now `GET /products` shows it. Customer can `GET /products/:id`.

### 2.7 Place an order (customer)

```
POST {{baseUrl}}/orders
Headers: Authorization: Bearer {{token}}
Body:
{
  "items": [{ "productId": "<product_id>", "qty": 2, "variant": "100 g" }],
  // ↑ "variant" = variant label for products that define variants[]; omit/null for single-price products
  "address": { "name": "Test Customer", "phone": "9999999999", "line1": "42 MG Road", "city": "Bengaluru", "state": "Karnataka", "pincode": "560001" },
  "paymentMethod": "cod",
  "shippingOption": "standard",
  "couponCode": "WELCOME10"          // optional — omit or null for no coupon
}
→ { "order": { "id": "FF-XXXX", "items": [...], "total": ... } }
```

Works with **customer token** OR **no token** (guest checkout — order gets `user_id: null`; track/invoice via `?phone=`).

### 2.8 Track + invoice

```
GET {{baseUrl}}/orders/track/FF-XXXX          ← public tracking
GET {{baseUrl}}/orders/FF-XXXX                ← with customer token
GET {{baseUrl}}/orders/FF-XXXX/invoice        ← invoice JSON data
GET {{baseUrl}}/orders/FF-XXXX/invoice/pdf    ← PDF invoice (opens/downloads in browser)
```

The PDF endpoint returns `Content-Type: application/pdf` — open it directly in a browser or use Postman's "Send and Download" to save it. Same access rules as the JSON invoice: customer (own orders), seller (their items only — invoice shows just their slice), admin (all).

**Guest checkout:** orders placed without login (`user_id = null`) can still view the invoice — pass the checkout phone as a query param (no token needed):
```
GET {{baseUrl}}/orders/FF-XXXX/invoice?phone=9999999999
GET {{baseUrl}}/orders/FF-XXXX/invoice/pdf?phone=9999999999
```

### 2.9 Cancel / return requests (customer + admin)

```
POST {{baseUrl}}/orders/FF-XXXX/cancel-request   { "reason": "..." }   (customerToken)
POST {{baseUrl}}/orders/FF-XXXX/return-request   { "reason": "..." }
GET  {{baseUrl}}/orders/FF-XXXX/requests         ← customer sees request statuses

GET   {{baseUrl}}/admin/order-requests           (adminToken) — all pending requests
PATCH {{baseUrl}}/admin/order-requests/<id>      { "status": "approved" }  (adminToken)
```

### 2.10 Password management

```
POST {{baseUrl}}/auth/change-password     (any token) { "currentPassword": "...", "newPassword": "..." }
POST {{baseUrl}}/auth/forgot-password     { "email": "user@mail.com", "role": "customer" }  ← role optional
POST {{baseUrl}}/auth/reset-password      { "token": "<from forgot response>", "password": "newpass" }
```

> **Dev mode:** `forgot-password` returns `resetUrl` + `token` in the JSON response (no email sent yet). In production this gets emailed — see TODO in `src/routes/auth.ts`.

### 2.11 Seller fulfils the order

```
GET {{baseUrl}}/seller/orders                 (Bearer {{sellerToken}})

PATCH {{baseUrl}}/seller/orders/FF-XXXX/fulfilment
{ "status": "processing" }
→ then "packed" → then:
{ "status": "shipped", "courier": "Delhivery", "tracking": "DL123456789" }
→ then "delivered"
```

Order status auto-updates as items are fulfilled.

### 2.12 Admin oversight

```
GET {{baseUrl}}/admin/orders
PATCH {{baseUrl}}/admin/orders/FF-XXXX   { "status": "cancelled" }   ← restocks items

GET {{baseUrl}}/admin/customers
GET {{baseUrl}}/admin/reports/overview?from=2026-01-01&to=2026-12-31
GET {{baseUrl}}/admin/reports/orders.csv   ← CSV download
```

### 2.13 Seller applications flow

```
POST {{baseUrl}}/seller/applications        ← public apply (no auth)
{ "applicantName": "Ravi", "businessName": "Ravi Farms", "businessEmail": "ravi@farm.com", "phone": "98...", "city": "Pune", "state": "MH", "description": "..." }

GET {{baseUrl}}/admin/seller-applications   (adminToken)
PATCH {{baseUrl}}/admin/seller-applications/<id>
{ "action": "approve" }
→ response includes tempPassword + sellerEmail (share once — seller logs in
  immediately, then changes it via /auth/change-password)
also returns credentialToken + setPasswordUrl (set-password fallback flow)
```

New seller sets password:
```
POST {{baseUrl}}/auth/seller/set-password
{ "token": "<credentialToken>", "password": "newpass123" }
→ then POST /auth/seller/login works
```

### 2.14 Other endpoints (quick reference)

How to read this table: **Method + path** → token needed? → try it. `:id`/`<id>` = replace with a real UUID from a previous list response. All paths are under `http://localhost:5000/api`.

| Area | Endpoints — how to test |
|---|---|
| Coupons | `GET /coupons/validate?code=WELCOME10&subtotal=600` — **public, no token**. Code must exist first — create via `POST /admin/coupons` (admin token) `{ "code": "WELCOME10", "type": "percent", "value": 10, "minOrder": 499, "usageLimit": 100, "active": true }` (type: `percent`\|`flat`; optional `description`, `categorySlug`, `productIds`, `startsAt`, `endsAt`). Then `PATCH /admin/coupons/:id` `{ "active": false }` toggles, `DELETE` removes. |
| Enquiries | `POST /enquiries` — **public** `{"name": "Ravi", "email": "ravi@mail.com", "orderId": "FF-XXX", "subject": "...", "message": "..."}` (`orderId` optional) → creates row → check `GET /admin/enquiries` (admin token) → `PATCH /admin/enquiries/:id` `{"reply": "..."}` or `{"status": "closed"}` |
| Content | `GET /content` — public homepage banners/announcements. `GET /admin/content/admin` + `PUT /admin/content/admin` (admin token) to edit. |
| Site settings | `GET /site` — public (shipping charges, GST rate, free-above). `GET/PUT /admin/site-settings` (admin token) — same shape as `/site` response. |
| Inventory | `GET /seller/inventory` (seller token) — stock per product/variant. `PATCH /seller/inventory/:productId` — `{ "stock": 50 }` absolute or `{ "delta": -5 }` relative; optional `"price": 299`, `"variantLabel": "500 g"` to target one variant |
| Finance | `GET /seller/finance/transactions` · `GET /seller/finance/summary` · `GET /seller/finance/export.csv` — all seller token; CSV downloads directly. |
| Analytics | `GET /seller/analytics` (seller token) — dashboard stats. |
| Uploads | `POST /uploads` — seller/admin token, **multipart/form-data** (not JSON!), field name `files`, max 3 files → returns `{ files: [{ url: "/uploads/xxx.jpg" }] }`. Use the returned `url` as product `image`/`gallery`. |
| Variants | product create/edit accepts `variants: [{ label, price, mrp, sku, stock }]` — order placement enforces per-variant price + stock; omit for single-price products |
| Guest invoice | `GET /orders/:id/invoice?phone=<checkout phone>` and `.../invoice/pdf?phone=` — **no token**; phone's last 10 digits must match the order. With a matching role token, drop `?phone`. |
| Reviews | `POST /reviews` (customer token) `{"productId": "...", "orderId": "FF-XXX", "rating": 5, "title": "...", "comment": "..."}` — order must be **delivered**; one review per customer per product (resubmit = edit). `GET /products/:id/reviews` (public) · `GET /reviews/mine?productId=` |
| Reports | `GET /admin/reports/overview` (admin token) — dashboard aggregates. `GET /admin/reports/:type.csv` where type = `orders`/`sellers`/`customers`/`inventory` (low-stock products) — CSV export. |
| Profile | `GET /auth/me` (customer token) · `PATCH /auth/me` `{ "name": "...", "phone": "...", "addresses": [...] }` |
| My orders | `GET /orders` (customer token — own orders list) · `GET /orders/:id` (customer/seller/admin — role-checked) |
| Guest checkout | `POST /orders` works **without token** too — order gets `user_id: null`; invoice via `?phone=` (see Guest invoice row) |
| Seller products mgmt | `GET/PATCH/DELETE /seller/products/:id` · `POST /seller/products/:id/submit` (draft→pending) · `POST /seller/products/:id/withdraw` — seller token. Edit on approved product auto-resubmits for approval |
| Seller profile | `GET /auth/seller/me` · `GET/PATCH /seller/settings` (shop profile, pickup/return address, bank details) — seller token |
| Admin order detail | `GET /admin/orders/:id` · `PATCH /admin/orders/:id` `{ "status": "cancelled"\|"refunded", "note": "..." }` — admin token |
| Admin sellers | `GET /admin/sellers` · `GET/PATCH /admin/sellers/:id` — PATCH body `{ "status": "suspended", "commissionPct": 10, "note": "..." }` (admin token) |
| Admin customers | `GET /admin/customers` · `GET/PATCH /admin/customers/:id` — PATCH `{ "status": "suspended" }` or `{"status": "active"}` only (admin token) |
| Categories mgmt | `POST /admin/categories` `{ "name": "Dry Fruits", "tagline": "...", "subcategories": ["Almonds"], "tint": "#...", "accent": "#...", "image": "url" }` · `PATCH/DELETE /admin/categories/:slug` — admin token |

> **Public** (no token ever): `/categories`, `/products`, `/products/:id`, `/products/:id/reviews`, `/orders/track/:id`, `/content`, `/site`, `/coupons/validate`, `/enquiries`, `/seller/applications`, `/auth/*`.
>
> **Rule of thumb:** if the path starts with `/admin/` → `adminToken`; `/seller/` → `sellerToken`; `/orders`, `/reviews`, `/notifications`, `/auth/me` → customer `token`. GET = read, POST/PATCH = write (needs JSON body).

#### Request body examples (copy-paste JSON)
 
**`POST /enquiries`** — public contact form:
```json
{
  "name": "Ravi Kumar",
  "email": "ravi@mail.com",
  "orderId": "FF-MY2U8V8JLT",
  "subject": "Order not delivered",
  "message": "My order was marked delivered but I haven't received it."
}
```
(`orderId` optional — include when enquiry is about a specific order)

**`POST /admin/coupons`** — create coupon (adminToken):
```json
{
  "code": "WELCOME10",
  "description": "10% off above ₹499",
  "type": "percent",
  "value": 10,
  "minOrder": 499,
  "usageLimit": 100,
  "active": true
}
```

**`PATCH /admin/enquiries/:id`** — reply to enquiry (adminToken):
```json
{ "reply": "Hi Ravi, our team is checking with the courier and will update you shortly." }
```
Sending `reply` auto-sets status to `replied`. To just close it: `{ "status": "closed" }`

**`PATCH /seller/inventory/:productId`** — update stock (sellerToken):
```json
{ "stock": 50 }
```
or relative change / single variant:
```json
{ "delta": -5, "variantLabel": "500 g", "price": 299 }
```

### 2.15 Notifications

```
GET   {{baseUrl}}/notifications              (any role token — returns own feed + unreadCount)
GET   {{baseUrl}}/notifications?unread=1     (unread only)
PATCH {{baseUrl}}/notifications/<id>/read
POST  {{baseUrl}}/notifications/read-all
```

Notifications are generated automatically by the API on these events:

| Event | Who gets notified |
|---|---|
| Order placed | each seller in the order + all admins |
| Order shipped / delivered | the customer |
| Cancel/return request | all admins |
| Product approved / rejected / changes-requested | the seller |
| New seller application | all admins |
| New contact enquiry | all admins |

---

## 3. Auth header cheat sheet

| Who | How |
|---|---|
| Customer | `POST /auth/login` or `/auth/register` → `Authorization: Bearer <token>` |
| Seller | `POST /auth/seller/login` → Bearer token |
| Admin | `POST /auth/admin/login` → Bearer token |
| Public | no header needed (products, categories, track, content, site, coupon validate, apply) |

Role guards are enforced server-side — a customer token gets `403` on `/admin/*` and `/seller/*`.

## 4. Full endpoint map

See the project's `API_ENDPOINTS.md` (frontend repo) — every endpoint above maps 1:1 to a frontend function.

## 5. Troubleshooting

### Reading error codes fast

| Code | Meaning | Usual cause |
|---|---|---|
| `404 {"error":"Not found"}` | No route matched | Wrong method (GET on a POST route), typo in URL, or `{{baseUrl}}` not resolving |
| `404 {"error":"Product not found"}` / `"Order not found"` | Route OK, record missing | `<id>` placeholder not replaced with a real UUID |
| `400 {...}` | Bad request body | Missing/invalid JSON fields — check body examples in §2.14 |
| `401` | Auth problem | No/expired token, wrong role token, or suspended account |
| `403` | Forbidden | Valid token but wrong role or not your resource |

### Postman-specific gotchas

- **`{{baseUrl}}` unresolved** → select the `FreshFarms` environment top-right, or use the full URL `http://localhost:5000/api/...` directly
- **Body not sent** → method must be POST/PATCH/PUT *and* Body tab = raw → JSON (GET hides Body)
- **`Cannot send request / Invalid header`** → token has extra text — paste only the raw `eyJ...` string

### Server issues

- **`ECONNREFUSED` on startup** → MySQL not running, or wrong `DB_*` values in `.env`
- **`Access denied for user`** → DB credentials wrong
- **`Unknown database 'freshfarms'`** → run `database/schema.sql` first
- **`Table doesn't exist`** → schema.sql not fully run
- **401 on seller endpoints** → seller account still `pending` — approve the application first, or use the seeded `sahyadri` seller
- **CORS errors in browser** → server has `cors()` enabled for all origins; if you add frontend later, restrict as needed
