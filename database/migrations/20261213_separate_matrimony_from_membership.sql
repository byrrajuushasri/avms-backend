-- =====================================================================
-- Separate Matrimony accounts from Membership
-- =====================================================================
--
-- Matrimony registration, login and admin management no longer read the
-- `members` table. This migration makes every existing Matrimony record
-- self-contained and enforces a unique Matrimony email.
--
-- SAFE TO RE-RUN. It does NOT delete rows, drop columns or modify the
-- `members` table. `matrimonial.member_id` is kept for historical data.
--
-- Take a backup before running:
--   mysqldump <db> matrimonial > matrimonial_backup.sql
--
-- Run the statements in order. If STEP 4 reports duplicates, resolve them
-- (see notes) before running STEP 5.
-- =====================================================================


-- ---------------------------------------------------------------------
-- STEP 1: Normalise stored emails (trim + lowercase, blank -> NULL)
-- ---------------------------------------------------------------------
UPDATE `matrimonial`
SET `email` = NULLIF(LOWER(TRIM(`email`)), '')
WHERE `email` IS NOT NULL;


-- ---------------------------------------------------------------------
-- STEP 2: One-time copy of missing personal fields from a previously
-- linked Membership record into the Matrimony record. Only empty
-- Matrimony columns are filled; existing Matrimony values are never
-- overwritten and `members` is only read.
-- ---------------------------------------------------------------------
UPDATE `matrimonial` mt
JOIN `members` mb ON mb.`member_id` = mt.`member_id`
SET
  mt.`full_name`     = COALESCE(NULLIF(TRIM(mt.`full_name`), ''), mb.`full_name`),
  mt.`surname`       = COALESCE(NULLIF(TRIM(mt.`surname`), ''), mb.`surname`),
  mt.`mobile`        = COALESCE(NULLIF(TRIM(mt.`mobile`), ''), mb.`mobile`),
  mt.`gender`        = COALESCE(NULLIF(TRIM(mt.`gender`), ''), mb.`gender`),
  mt.`date_of_birth` = COALESCE(mt.`date_of_birth`, mb.`date_of_birth`),
  mt.`occupation`    = COALESCE(NULLIF(TRIM(mt.`occupation`), ''), mb.`occupation`),
  mt.`gotram`        = COALESCE(NULLIF(TRIM(mt.`gotram`), ''), mb.`gotram`),
  mt.`location`      = COALESCE(NULLIF(TRIM(mt.`location`), ''), mb.`location`),
  mt.`photo`         = COALESCE(NULLIF(TRIM(mt.`photo`), ''), mb.`photo`)
WHERE mt.`member_id` IS NOT NULL;


-- ---------------------------------------------------------------------
-- STEP 3: Copy a missing email from the linked Membership record, but
-- only when no other Matrimony account already uses that email.
-- ---------------------------------------------------------------------
UPDATE `matrimonial` mt
JOIN `members` mb ON mb.`member_id` = mt.`member_id`
SET mt.`email` = LOWER(TRIM(mb.`email`))
WHERE mt.`email` IS NULL
  AND mb.`email` IS NOT NULL
  AND TRIM(mb.`email`) <> ''
  AND LOWER(TRIM(mb.`email`)) NOT IN (
    SELECT e.`email` FROM (
      SELECT `email` FROM `matrimonial` WHERE `email` IS NOT NULL
    ) AS e
  );


-- ---------------------------------------------------------------------
-- STEP 4: Report duplicate emails (must return NO rows before STEP 5).
-- For each duplicate, keep one account and change the email on the
-- others (via the admin edit page) -- do not delete records.
-- ---------------------------------------------------------------------
SELECT `email`, COUNT(*) AS accounts, GROUP_CONCAT(`id` ORDER BY `id`) AS profile_ids
FROM `matrimonial`
WHERE `email` IS NOT NULL
GROUP BY `email`
HAVING COUNT(*) > 1;


-- ---------------------------------------------------------------------
-- STEP 5: Enforce unique Matrimony email (NULLs are allowed by MySQL).
-- Fails safely (no data change) if duplicates still exist.
-- ---------------------------------------------------------------------
SET @index_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'matrimonial'
    AND index_name = 'UQ_matrimonial_email'
);
SET @ddl := IF(
  @index_exists = 0,
  'ALTER TABLE `matrimonial` ADD UNIQUE INDEX `UQ_matrimonial_email` (`email`)',
  'SELECT ''UQ_matrimonial_email already exists'''
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


-- ---------------------------------------------------------------------
-- STEP 6 (informational): Matrimony accounts that cannot sign in yet
-- because they have no Matrimony password. They can use
-- "Forgot Password" with their Matrimony email to create one.
-- ---------------------------------------------------------------------
SELECT `id`, `full_name`, `email`, `status`
FROM `matrimonial`
WHERE `password` IS NULL OR `password` = '';
