-- =========================================================
-- Matrimony registration validity: 180-day extensions and
-- expiry email reminders.
--
-- Additive only: two new tables. The existing `matrimonial` table is
-- not altered; its approved_at / expiry_date / status columns are
-- reused (approved_at + 99 days is the original free expiry; status
-- 'Expired' is written by the daily job, records are never deleted).
--
-- Run BEFORE deploying the backend that uses these tables.
-- Safe to run more than once.
-- =========================================================

-- One row per extension request. Approved rows are the extension
-- history (multiple approvals over time are kept, never overwritten).
CREATE TABLE IF NOT EXISTS matrimonial_extension_requests (
  id INT NOT NULL AUTO_INCREMENT,
  profile_id INT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'Pending',   -- Pending | Approved | Rejected
  -- 1 while Pending, NULL otherwise: with the unique key below a profile
  -- can never have two pending requests at the same time.
  pending_lock TINYINT NULL DEFAULT 1,
  request_source VARCHAR(20) NOT NULL DEFAULT 'user', -- user | admin
  request_note TEXT NULL,
  requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

  extension_days INT NOT NULL DEFAULT 180,
  contribution_amount DECIMAL(10,2) NULL,
  contribution_date DATE NULL,
  contribution_reference VARCHAR(150) NULL,
  admin_notes TEXT NULL,

  previous_expiry_date DATETIME NULL,
  new_expiry_date DATETIME NULL,
  decided_at DATETIME NULL,
  decided_by_id INT NULL,
  decided_by_name VARCHAR(150) NULL,
  confirmation_email_status VARCHAR(20) NULL,        -- sent | failed

  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_mer_one_pending (profile_id, pending_lock),
  KEY idx_mer_status (status),
  KEY idx_mer_profile (profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per reminder per expiry cycle. The unique key stops the
-- scheduler from sending the same reminder twice for the same expiry
-- date; after an extension the new expiry date starts a new cycle.
CREATE TABLE IF NOT EXISTS matrimonial_email_reminders (
  id INT NOT NULL AUTO_INCREMENT,
  profile_id INT NOT NULL,
  member_id VARCHAR(50) NULL,
  email VARCHAR(150) NULL,
  reminder_type VARCHAR(20) NOT NULL,   -- 30_days | 15_days | 7_days | 3_days | 1_day | expired
  expiry_date DATE NOT NULL,            -- the expiry date (IST) this reminder is about
  status VARCHAR(20) NOT NULL,          -- sending | sent | failed
  failure_reason VARCHAR(500) NULL,
  attempts INT NOT NULL DEFAULT 0,
  triggered_by VARCHAR(20) NOT NULL DEFAULT 'auto', -- auto | manual
  sent_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_mrem_cycle (profile_id, reminder_type, expiry_date),
  KEY idx_mrem_status (status),
  KEY idx_mrem_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
