-- =========================================================
-- Matrimony profile view tracking (admin analytics)
--
-- One row each time a Matrimony user opens another user's full
-- profile. Additive only: no existing table or record is changed.
-- Safe to run more than once.
-- =========================================================

CREATE TABLE IF NOT EXISTS matrimonial_profile_views (
  id INT NOT NULL AUTO_INCREMENT,
  viewer_profile_id INT NOT NULL,
  viewed_profile_id INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_matrimonial_profile_views_viewed (viewed_profile_id),
  KEY idx_matrimonial_profile_views_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
