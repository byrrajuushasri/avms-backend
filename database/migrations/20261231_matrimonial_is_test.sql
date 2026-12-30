-- =========================================================
-- Test profiles (sandbox)
--
-- Marks a matrimony profile as a TEST profile. Test profiles:
--   * are never shown to real members (search, suggestions),
--   * see only other test profiles,
--   * cannot send interest requests to real profiles (or get them),
--   * get no admin broadcast notifications,
--   * are left out of the admin dashboard numbers.
--
-- Additive only: every existing profile stays a real profile (0).
-- Run once, BEFORE the backend that uses it goes live. Running it
-- again only fails with "Duplicate column name 'is_test'".
-- =========================================================

ALTER TABLE matrimonial
  ADD COLUMN is_test TINYINT(1) NOT NULL DEFAULT 0;
