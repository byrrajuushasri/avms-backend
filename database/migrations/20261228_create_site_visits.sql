-- =========================================================
-- Website traffic sources (admin analytics)
--
-- One row when a visitor lands on the website (first page of a
-- browser session) and one each time the Matrimony registration
-- page is opened. Stores where the visit came from (Instagram,
-- WhatsApp, Google, ...), the page, the device type and a masked
-- IP address (last part removed). The full IP is never stored;
-- ip_hash only counts unique visitors.
--
-- Additive only: no existing table or record is changed.
-- Safe to run more than once.
-- =========================================================

CREATE TABLE IF NOT EXISTS site_visits (
  id INT NOT NULL AUTO_INCREMENT,
  kind VARCHAR(20) NOT NULL,
  source VARCHAR(40) NOT NULL,
  path VARCHAR(255) NOT NULL,
  referrer_host VARCHAR(120) NULL,
  utm_source VARCHAR(60) NULL,
  utm_campaign VARCHAR(100) NULL,
  device VARCHAR(10) NOT NULL,
  ip_masked VARCHAR(45) NULL,
  ip_hash CHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_site_visits_created (created_at),
  KEY idx_site_visits_source (source),
  KEY idx_site_visits_kind (kind)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
