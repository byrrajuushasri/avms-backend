-- Push notifications (Web Push) for the Matrimony app.

-- One row per device/browser that allowed notifications: a member's phone
-- (matrimonial_id) or an admin's own device used for "send me a test" (admin_id).
-- endpoint can be longer than an index allows, so it is unique by its SHA-256.
CREATE TABLE push_subscriptions (
  id INT NOT NULL AUTO_INCREMENT,
  matrimonial_id INT NULL,
  admin_id INT NULL,
  endpoint TEXT NOT NULL,
  endpoint_hash CHAR(64) NOT NULL,
  p256dh VARCHAR(255) NOT NULL,
  auth VARCHAR(255) NOT NULL,
  user_agent VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_push_subscriptions_endpoint (endpoint_hash),
  KEY idx_push_subscriptions_member (matrimonial_id),
  KEY idx_push_subscriptions_admin (admin_id)
);

-- Messages an admin sent from "Send Notification" (history + daily limit).
CREATE TABLE push_broadcasts (
  id INT NOT NULL AUTO_INCREMENT,
  title VARCHAR(80) NOT NULL,
  body VARCHAR(200) NOT NULL,
  audience VARCHAR(10) NOT NULL,
  url VARCHAR(100) NOT NULL,
  is_test TINYINT(1) NOT NULL DEFAULT 0,
  device_count INT NOT NULL DEFAULT 0,
  sent_count INT NOT NULL DEFAULT 0,
  sent_by VARCHAR(120) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_push_broadcasts_created (created_at)
);
