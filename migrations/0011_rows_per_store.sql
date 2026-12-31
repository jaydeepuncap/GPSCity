-- Several stores of one organization share this database: every row of a store
-- now says whose it is (shop_id = shops.id). RAM's data stays common to all stores.
--
-- Written by hand (drizzle-kit wrote the snapshot in meta/0011_snapshot.json; the
-- CREATE TABLE, ADD and INDEX statements are its own output for that schema).
--
-- SAFE BY DESIGN
--   1. It stops before changing anything unless it is clear whose the rows are:
--      exactly one store, or no store and no store's rows (a new database, or one
--      with only RAM's data and the notes the app writes by itself: matching_summary,
--      nightly_last, nightly.run, matching.relink_failed, question list version 1).
--   2. Most tables only get a column. shop_id is not a link to shops and never
--      deletes rows: see shopId() in worker/lib/schema.ts.
--   3. Four small tables get the store in their key, so they are rebuilt. None
--      of them is a parent of another table, so nothing can be deleted by a
--      cascade and no check is switched off.
--   4. The code from before this change keeps working on the new layout (its
--      ON CONFLICT(key), (id) and (version) still find a unique index), so going
--      back to older code needs no database restore. The "..._one_store_idx"
--      indexes are removed once every save names its store.
-- Rows written by code that doesn't name the store yet have an empty shop_id:
-- they must be filled in again when that code is replaced.

-- 1. Whose rows are these? ---------------------------------------------------
CREATE TABLE `__store_check` (
	`stores` integer NOT NULL,
	CONSTRAINT `expected_exactly_one_store` CHECK (`stores` = 1)
);
--> statement-breakpoint
INSERT INTO `__store_check` (`stores`)
SELECT (SELECT count(*) FROM `shops`)
WHERE (SELECT count(*) FROM `shops`) > 1
   OR EXISTS (SELECT 1 FROM `shopify_products`)
   OR EXISTS (SELECT 1 FROM `product_syncs`)
   OR EXISTS (SELECT 1 FROM `pins_hides`)
   OR EXISTS (SELECT 1 FROM `corrections`)
   OR EXISTS (SELECT 1 FROM `question_flow_versions` WHERE NOT (`version` = 1 AND `published_by` = 'system'))
   OR EXISTS (SELECT 1 FROM `question_flow_draft`)
   OR EXISTS (SELECT 1 FROM `question_flow_checks`)
   OR EXISTS (SELECT 1 FROM `settings` WHERE `key` NOT IN ('matching_summary', 'nightly_last') AND NOT (`key` LIKE 'live\_import:%' ESCAPE '\' OR `key` LIKE 'ram\_etag:%' ESCAPE '\' OR `key` LIKE 'token\_lock:%' ESCAPE '\' OR `key` = 'import_limits'))
   OR EXISTS (SELECT 1 FROM `audit_log` WHERE `action` NOT LIKE 'import.%' AND `action` NOT IN ('nightly.run', 'matching.relink_failed'))
   OR EXISTS (SELECT 1 FROM `product_history` WHERE `kind` NOT LIKE 'ram\_%' ESCAPE '\');
--> statement-breakpoint
DROP TABLE `__store_check`;
--> statement-breakpoint
-- 2. The tables with the store in their key ------------------------------------
CREATE TABLE `__new_question_flow_checks` (
	`shop_id` text PRIMARY KEY DEFAULT '' NOT NULL,
	`id` integer DEFAULT 1 NOT NULL,
	`flow_hash` text NOT NULL,
	`data_fingerprint` text NOT NULL,
	`enabled_paths` text NOT NULL,
	`ok` integer NOT NULL,
	`report_json` text NOT NULL,
	`checked_by` text NOT NULL,
	`checked_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_question_flow_checks` (`shop_id`, `id`, `flow_hash`, `data_fingerprint`, `enabled_paths`, `ok`, `report_json`, `checked_by`, `checked_at`)
SELECT coalesce((SELECT `id` FROM `shops`), ''), `id`, `flow_hash`, `data_fingerprint`, `enabled_paths`, `ok`, `report_json`, `checked_by`, `checked_at` FROM `question_flow_checks`;
--> statement-breakpoint
DROP TABLE `question_flow_checks`;
--> statement-breakpoint
ALTER TABLE `__new_question_flow_checks` RENAME TO `question_flow_checks`;
--> statement-breakpoint
CREATE UNIQUE INDEX `question_flow_checks_one_store_idx` ON `question_flow_checks` (`id`);
--> statement-breakpoint
CREATE TABLE `__new_question_flow_draft` (
	`shop_id` text PRIMARY KEY DEFAULT '' NOT NULL,
	`id` integer DEFAULT 1 NOT NULL,
	`flow_json` text NOT NULL,
	`based_on_version` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`restored_from` integer
);
--> statement-breakpoint
INSERT INTO `__new_question_flow_draft` (`shop_id`, `id`, `flow_json`, `based_on_version`, `revision`, `updated_by`, `updated_at`, `restored_from`)
SELECT coalesce((SELECT `id` FROM `shops`), ''), `id`, `flow_json`, `based_on_version`, `revision`, `updated_by`, `updated_at`, `restored_from` FROM `question_flow_draft`;
--> statement-breakpoint
DROP TABLE `question_flow_draft`;
--> statement-breakpoint
ALTER TABLE `__new_question_flow_draft` RENAME TO `question_flow_draft`;
--> statement-breakpoint
CREATE UNIQUE INDEX `question_flow_draft_one_store_idx` ON `question_flow_draft` (`id`);
--> statement-breakpoint
CREATE TABLE `__new_question_flow_versions` (
	`shop_id` text DEFAULT '' NOT NULL,
	`version` integer NOT NULL,
	`flow_json` text NOT NULL,
	`summary` text NOT NULL,
	`published_by` text NOT NULL,
	`published_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`restored_from` integer,
	PRIMARY KEY(`shop_id`, `version`)
);
--> statement-breakpoint
INSERT INTO `__new_question_flow_versions` (`shop_id`, `version`, `flow_json`, `summary`, `published_by`, `published_at`, `restored_from`)
SELECT coalesce((SELECT `id` FROM `shops`), ''), `version`, `flow_json`, `summary`, `published_by`, `published_at`, `restored_from` FROM `question_flow_versions`;
--> statement-breakpoint
DROP TABLE `question_flow_versions`;
--> statement-breakpoint
ALTER TABLE `__new_question_flow_versions` RENAME TO `question_flow_versions`;
--> statement-breakpoint
CREATE UNIQUE INDEX `question_flow_versions_one_store_idx` ON `question_flow_versions` (`version`);
--> statement-breakpoint
-- Settings for the whole app (RAM's data and token-renewal markers) keep an empty
-- shop_id; all others are the store's.
CREATE TABLE `__new_settings` (
	`shop_id` text DEFAULT '' NOT NULL,
	`key` text NOT NULL,
	`value_json` text NOT NULL,
	`updated_by` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`shop_id`, `key`)
);
--> statement-breakpoint
INSERT INTO `__new_settings` (`shop_id`, `key`, `value_json`, `updated_by`, `updated_at`)
SELECT CASE WHEN (`key` LIKE 'live\_import:%' ESCAPE '\' OR `key` LIKE 'ram\_etag:%' ESCAPE '\' OR `key` LIKE 'token\_lock:%' ESCAPE '\' OR `key` = 'import_limits') THEN '' ELSE coalesce((SELECT `id` FROM `shops`), '') END, `key`, `value_json`, `updated_by`, `updated_at` FROM `settings`;
--> statement-breakpoint
DROP TABLE `settings`;
--> statement-breakpoint
ALTER TABLE `__new_settings` RENAME TO `settings`;
--> statement-breakpoint
CREATE UNIQUE INDEX `settings_key_one_store_idx` ON `settings` (`key`);
--> statement-breakpoint
-- 3. The tables that get a column; existing rows go to the one store ------------
-- Lines about RAM updates belong to no store.
ALTER TABLE `audit_log` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `audit_log` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `action` NOT LIKE 'import.%';
--> statement-breakpoint
CREATE INDEX `audit_log_shop_idx` ON `audit_log` (`shop_id`,`at`);
--> statement-breakpoint
ALTER TABLE `corrections` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `corrections` SET `shop_id` = (SELECT `id` FROM `shops`);
--> statement-breakpoint
CREATE INDEX `corrections_shop_idx` ON `corrections` (`shop_id`,`sku`);
--> statement-breakpoint
ALTER TABLE `manual_links` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `manual_links` SET `shop_id` = (SELECT `id` FROM `shops`);
--> statement-breakpoint
CREATE INDEX `manual_links_shop_idx` ON `manual_links` (`shop_id`);
--> statement-breakpoint
ALTER TABLE `pins_hides` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `pins_hides` SET `shop_id` = (SELECT `id` FROM `shops`);
--> statement-breakpoint
CREATE INDEX `pins_hides_shop_idx` ON `pins_hides` (`shop_id`,`kit_sku`);
--> statement-breakpoint
-- Lines about RAM's own data (ram_added, ram_changed, ram_removed, ram_back) belong to no store.
ALTER TABLE `product_history` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `product_history` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `kind` NOT LIKE 'ram\_%' ESCAPE '\';
--> statement-breakpoint
CREATE INDEX `product_history_shop_idx` ON `product_history` (`shop_id`,`at`);
--> statement-breakpoint
ALTER TABLE `product_links` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `product_links` SET `shop_id` = (SELECT `id` FROM `shops`);
--> statement-breakpoint
CREATE INDEX `product_links_shop_idx` ON `product_links` (`shop_id`,`ram_sku`);
--> statement-breakpoint
ALTER TABLE `product_syncs` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `product_syncs` SET `shop_id` = (SELECT `id` FROM `shops`);
--> statement-breakpoint
CREATE INDEX `product_syncs_shop_idx` ON `product_syncs` (`shop_id`,`started_at`);
--> statement-breakpoint
ALTER TABLE `shopify_products` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `shopify_products` SET `shop_id` = (SELECT `id` FROM `shops`);
--> statement-breakpoint
CREATE INDEX `shopify_products_shop_idx` ON `shopify_products` (`shop_id`);
--> statement-breakpoint
ALTER TABLE `shopify_variants` ADD `shop_id` text;
--> statement-breakpoint
UPDATE `shopify_variants` SET `shop_id` = (SELECT `id` FROM `shops`);
--> statement-breakpoint
CREATE INDEX `shopify_variants_shop_idx` ON `shopify_variants` (`shop_id`);
