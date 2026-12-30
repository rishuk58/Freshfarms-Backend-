-- FreshFarms marketplace schema (MySQL 8+)
-- Run once: mysql -u root -p < schema.sql  (after CREATE DATABASE freshfarms)

CREATE DATABASE IF NOT EXISTS freshfarms CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE freshfarms;

-- ---------- customers ----------
CREATE TABLE IF NOT EXISTS users (
  id            VARCHAR(36) PRIMARY KEY,
  name          VARCHAR(120) NOT NULL,
  email         VARCHAR(160) NOT NULL UNIQUE,
  phone         VARCHAR(20)  DEFAULT '',
  password_hash VARCHAR(255) NOT NULL,
  status        ENUM('active','suspended') NOT NULL DEFAULT 'active',
  addresses     JSON         DEFAULT (JSON_ARRAY()),
  created_at    TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------- admins ----------
CREATE TABLE IF NOT EXISTS admins (
  id            VARCHAR(36) PRIMARY KEY,
  name          VARCHAR(120) NOT NULL DEFAULT 'Administrator',
  email         VARCHAR(160) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at    TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------- sellers ----------
CREATE TABLE IF NOT EXISTS sellers (
  id               VARCHAR(36) PRIMARY KEY,
  business_name    VARCHAR(160) NOT NULL,
  owner_name       VARCHAR(120) DEFAULT '',
  email            VARCHAR(160) NOT NULL UNIQUE,
  phone            VARCHAR(20)  DEFAULT '',
  password_hash    VARCHAR(255) DEFAULT NULL,          -- NULL until credentials are set
  credential_token VARCHAR(64)  DEFAULT NULL,          -- set-password link token
  status           ENUM('pending','approved','rejected','suspended') NOT NULL DEFAULT 'pending',
  rejection_reason TEXT         DEFAULT NULL,
  business_type    VARCHAR(80)  DEFAULT '',
  website          VARCHAR(200) DEFAULT '',
  categories_focus JSON         DEFAULT (JSON_ARRAY()),
  location         VARCHAR(200) DEFAULT '',
  rating           DECIMAL(2,1) NOT NULL DEFAULT 0.0,
  pickup_address   JSON         DEFAULT NULL,
  return_address   JSON         DEFAULT NULL,
  bank_details     JSON         DEFAULT NULL,
  settings         JSON         DEFAULT NULL,          -- notification prefs etc.
  commission_pct   DECIMAL(5,2) DEFAULT NULL,          -- NULL = use global
  created_at       TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seller_applications (
  id               VARCHAR(36) PRIMARY KEY,
  applicant_name   VARCHAR(120) NOT NULL,
  business_name    VARCHAR(160) NOT NULL,
  business_email   VARCHAR(160) NOT NULL,
  phone            VARCHAR(20)  DEFAULT '',
  business_type    VARCHAR(80)  DEFAULT '',
  categories_focus JSON         DEFAULT (JSON_ARRAY()),
  city             VARCHAR(120) DEFAULT '',
  state            VARCHAR(120) DEFAULT '',
  description      TEXT         DEFAULT NULL,
  documents        JSON         DEFAULT (JSON_ARRAY()),
  status           ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  reason           TEXT         DEFAULT NULL,
  seller_id        VARCHAR(36)  DEFAULT NULL,           -- set on approval
  created_at       TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------- catalog ----------
CREATE TABLE IF NOT EXISTS categories (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  slug          VARCHAR(120) NOT NULL UNIQUE,
  name          VARCHAR(120) NOT NULL,
  tagline       VARCHAR(255) DEFAULT '',
  image         VARCHAR(500) DEFAULT '',
  tint          VARCHAR(20)  DEFAULT '#f6e3c2',
  accent        VARCHAR(20)  DEFAULT '#d98e32',
  subcategories JSON         DEFAULT (JSON_ARRAY()),
  hidden        TINYINT(1)   NOT NULL DEFAULT 0,
  sort_order    INT          NOT NULL DEFAULT 0,
  created_at    TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
  id             VARCHAR(64) PRIMARY KEY,
  seller_id      VARCHAR(36) NOT NULL,
  name           VARCHAR(200) NOT NULL,
  category_slug  VARCHAR(120) NOT NULL,
  subcategory    VARCHAR(120) DEFAULT '',
  description    TEXT         NOT NULL,
  sku            VARCHAR(80)  DEFAULT '',
  unit           VARCHAR(40)  DEFAULT '100 g pack',
  price          DECIMAL(10,2) NOT NULL,
  mrp            DECIMAL(10,2) NOT NULL,
  stock          INT          NOT NULL DEFAULT 0,
  image          VARCHAR(500) DEFAULT '',
  gallery        JSON         DEFAULT (JSON_ARRAY()),
  ingredients    JSON         DEFAULT (JSON_ARRAY()),
  allergens      JSON         DEFAULT (JSON_ARRAY()),
  nutrition      JSON         DEFAULT NULL,
  variants       JSON         DEFAULT NULL,             -- [{label, price, mrp, sku, stock}] — NULL = single-price product
  storage        VARCHAR(255) DEFAULT '',
  shelf_life     VARCHAR(160) DEFAULT '',
  origin         VARCHAR(160) DEFAULT '',
  rating         DECIMAL(2,1) NOT NULL DEFAULT 0.0,
  reviews        INT          NOT NULL DEFAULT 0,
  is_new         TINYINT(1)   NOT NULL DEFAULT 1,
  status         ENUM('draft','pending_approval','approved','rejected','changes_requested','unpublished')
                 NOT NULL DEFAULT 'draft',
  rejection_reason TEXT       DEFAULT NULL,
  featured       TINYINT(1)   NOT NULL DEFAULT 0,
  created_at     TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_category (category_slug),
  INDEX idx_seller (seller_id),
  INDEX idx_status (status),
  CONSTRAINT fk_product_seller FOREIGN KEY (seller_id) REFERENCES sellers(id)
) ENGINE=InnoDB;

-- ---------- orders ----------
CREATE TABLE IF NOT EXISTS orders (
  id             VARCHAR(40) PRIMARY KEY,               -- FF-XXXXXX
  user_id        VARCHAR(36) DEFAULT NULL,              -- NULL = guest checkout
  customer_name  VARCHAR(160) NOT NULL,
  customer_phone VARCHAR(20)  DEFAULT '',
  address        JSON         NOT NULL,
  status         ENUM('pending','confirmed','processing','packed','shipped','out_for_delivery','delivered','cancelled','refunded')
                 NOT NULL DEFAULT 'pending',
  payment_method VARCHAR(40)  DEFAULT 'cod',
  payment_status VARCHAR(40)  DEFAULT 'pending',
  razorpay_order_id   VARCHAR(60) DEFAULT NULL,
  razorpay_payment_id VARCHAR(60) DEFAULT NULL,
  subtotal       DECIMAL(12,2) NOT NULL DEFAULT 0,
  discount       DECIMAL(12,2) NOT NULL DEFAULT 0,
  shipping       DECIMAL(12,2) NOT NULL DEFAULT 0,
  gst            DECIMAL(12,2) NOT NULL DEFAULT 0,
  total          DECIMAL(12,2) NOT NULL DEFAULT 0,
  coupon_code    VARCHAR(60)  DEFAULT NULL,
  shipping_option VARCHAR(40) DEFAULT 'standard',
  created_at     TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_user (user_id),
  INDEX idx_status (status),
  CONSTRAINT fk_order_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

-- one row per product line; seller_id enables per-seller fulfilment
CREATE TABLE IF NOT EXISTS order_items (
  id                BIGINT AUTO_INCREMENT PRIMARY KEY,
  order_id          VARCHAR(40) NOT NULL,
  product_id        VARCHAR(64) DEFAULT NULL,
  seller_id         VARCHAR(36) NOT NULL,
  name              VARCHAR(200) NOT NULL,
  image             VARCHAR(500) DEFAULT '',
  variant_label     VARCHAR(60)  DEFAULT '',
  sku               VARCHAR(80)  DEFAULT '',
  qty               INT          NOT NULL,
  unit_price        DECIMAL(10,2) NOT NULL,
  fulfilment_status ENUM('pending','confirmed','processing','packed','shipped','out_for_delivery','delivered','cancelled')
                    NOT NULL DEFAULT 'pending',
  courier           VARCHAR(120) DEFAULT NULL,
  tracking          VARCHAR(120) DEFAULT NULL,
  fulfilled_at      TIMESTAMP    NULL,
  status_changed_at TIMESTAMP    NULL,               -- last fulfilment_status change (auto-deliver timer)
  created_at        TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_order (order_id),
  INDEX idx_seller (seller_id),
  CONSTRAINT fk_item_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_item_seller FOREIGN KEY (seller_id) REFERENCES sellers(id)
) ENGINE=InnoDB;

-- ---------- promotions ----------
CREATE TABLE IF NOT EXISTS coupons (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  code         VARCHAR(60) NOT NULL UNIQUE,
  description  VARCHAR(255) DEFAULT '',
  type         ENUM('percent','flat','free_shipping') NOT NULL,
  value        DECIMAL(10,2) NOT NULL DEFAULT 0,
  min_order    DECIMAL(10,2) NOT NULL DEFAULT 0,
  category_slug VARCHAR(120) DEFAULT NULL,
  product_ids  JSON         DEFAULT NULL,
  starts_at    DATE         DEFAULT NULL,
  ends_at      DATE         DEFAULT NULL,
  usage_limit  INT          DEFAULT NULL,
  used_count   INT          NOT NULL DEFAULT 0,
  active       TINYINT(1)   NOT NULL DEFAULT 1,
  custom       TINYINT(1)   NOT NULL DEFAULT 1,
  created_at   TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------- support ----------
CREATE TABLE IF NOT EXISTS enquiries (
  id         VARCHAR(40) PRIMARY KEY,
  name       VARCHAR(120) NOT NULL,
  email      VARCHAR(160) NOT NULL,
  order_id   VARCHAR(40)  DEFAULT '',
  subject    VARCHAR(200) NOT NULL,
  message    TEXT         NOT NULL,
  status     ENUM('new','replied','closed') NOT NULL DEFAULT 'new',
  replies    JSON         DEFAULT (JSON_ARRAY()),
  created_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS order_requests (
  id         VARCHAR(40) PRIMARY KEY,
  order_id   VARCHAR(40) NOT NULL,
  user_id    VARCHAR(36) DEFAULT NULL,
  type       ENUM('cancel','return') NOT NULL,
  reason     TEXT         DEFAULT NULL,
  status     ENUM('new','approved','rejected') NOT NULL DEFAULT 'new',
  created_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_order (order_id)
) ENGINE=InnoDB;

-- ---------- finance ----------
CREATE TABLE IF NOT EXISTS transactions (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  seller_id   VARCHAR(36) NOT NULL,
  type        ENUM('sale','commission','refund','adjustment','payout') NOT NULL,
  order_id    VARCHAR(40) DEFAULT NULL,
  description VARCHAR(255) DEFAULT '',
  gross       DECIMAL(12,2) NOT NULL DEFAULT 0,
  commission  DECIMAL(12,2) NOT NULL DEFAULT 0,
  net         DECIMAL(12,2) NOT NULL DEFAULT 0,
  status      VARCHAR(40)  NOT NULL DEFAULT 'completed',
  created_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_seller (seller_id),
  CONSTRAINT fk_txn_seller FOREIGN KEY (seller_id) REFERENCES sellers(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS inventory_log (
  id             BIGINT AUTO_INCREMENT PRIMARY KEY,
  seller_id      VARCHAR(36) NOT NULL,
  product_id     VARCHAR(64) NOT NULL,
  variant_label  VARCHAR(60) DEFAULT '',
  delta          INT         NOT NULL,
  stock_after    INT         NOT NULL,
  note           VARCHAR(255) DEFAULT '',
  created_at     TIMESTAMP   DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_seller (seller_id)
) ENGINE=InnoDB;

-- ---------- notifications ----------
CREATE TABLE IF NOT EXISTS notifications (
  id          VARCHAR(40) PRIMARY KEY,
  user_type   ENUM('customer','seller','admin') NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  type        VARCHAR(60)  NOT NULL,
  title       VARCHAR(200) NOT NULL,
  description VARCHAR(500) DEFAULT '',
  link        VARCHAR(300) DEFAULT '',
  is_read     TINYINT(1)   NOT NULL DEFAULT 0,
  created_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_user (user_type, user_id, is_read)
) ENGINE=InnoDB;

-- ---------- singleton config rows ----------
CREATE TABLE IF NOT EXISTS site_settings (
  id      TINYINT PRIMARY KEY DEFAULT 1,
  config  JSON NOT NULL,
  CONSTRAINT chk_site_singleton CHECK (id = 1)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS content (
  id      TINYINT PRIMARY KEY DEFAULT 1,
  data    JSON NOT NULL,
  CONSTRAINT chk_content_singleton CHECK (id = 1)
) ENGINE=InnoDB;

-- ---------- reviews ----------
CREATE TABLE IF NOT EXISTS reviews (
  id         VARCHAR(36) PRIMARY KEY,
  product_id VARCHAR(64) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  order_id   VARCHAR(40) NOT NULL,
  rating     TINYINT     NOT NULL,               -- 1-5
  title      VARCHAR(160) DEFAULT '',
  comment    TEXT        DEFAULT NULL,
  created_at TIMESTAMP   DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP   DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_review (product_id, user_id),    -- one review per customer per product
  INDEX idx_product (product_id),
  CONSTRAINT fk_review_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT fk_review_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

-- ---------- password reset tokens ----------
CREATE TABLE IF NOT EXISTS password_resets (
  id         VARCHAR(36) PRIMARY KEY,
  role       ENUM('customer','seller','admin') NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  token      VARCHAR(80) NOT NULL,
  expires_at TIMESTAMP   NOT NULL,
  used       TINYINT(1)  NOT NULL DEFAULT 0,
  created_at TIMESTAMP   DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_token (token)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS cart_items (
  user_id        VARCHAR(36)  NOT NULL,
  product_id     VARCHAR(64)  NOT NULL,
  variant_label  VARCHAR(120) NOT NULL DEFAULT '',
  qty            INT          NOT NULL DEFAULT 1,
  updated_at     TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, product_id, variant_label)
);

CREATE TABLE IF NOT EXISTS wishlist_items (
  user_id     VARCHAR(36) NOT NULL,
  product_id  VARCHAR(64) NOT NULL,
  created_at  TIMESTAMP   DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS saved_carts (
  user_id     VARCHAR(36)  NOT NULL PRIMARY KEY,
  items       JSON         NOT NULL,
  saved_at    VARCHAR(40)  NOT NULL,
  updated_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS uploaded_files (
  id            VARCHAR(36) PRIMARY KEY,
  mime          VARCHAR(80) NOT NULL,
  original_name VARCHAR(255) NOT NULL DEFAULT '',
  size          INT NOT NULL DEFAULT 0,
  data          LONGBLOB NOT NULL,
  created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
