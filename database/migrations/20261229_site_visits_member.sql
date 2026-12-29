-- =========================================================
-- Latest visits: which member visited
--
-- Adds the logged-in matrimony member's id to a visit, so the
-- admin "Latest visits" page can show their name, mobile and
-- email (read from the matrimonial table, never copied here).
-- Visitors who are not logged in stay anonymous (NULL).
--
-- Additive only: no existing row or value is changed.
-- Run once. Running it again only fails with "Duplicate column
-- name 'matrimonial_id'" and changes nothing.
--
-- The backend works with or without this column: before it
-- exists, every visit is shown as "Guest".
-- =========================================================

ALTER TABLE site_visits
  ADD COLUMN matrimonial_id INT NULL AFTER kind,
  ADD KEY idx_site_visits_member (matrimonial_id);
