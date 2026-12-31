-- Every save now names its store, so two stores may use the same setting names
-- and question list numbers: the four "..._one_store_idx" indexes of 0011 go.
--
-- Written by hand (drizzle-kit wrote the snapshot; the DROP INDEX statements are
-- its own output).
--
-- On an app that is already running, 0011 and 0012 are applied together and the
-- new code goes live straight after. In between, older code can't save settings,
-- and what it saves doesn't name its store: the new code gives such products and
-- links to their store at the next product read. See the README for the steps.
--
-- Rows written between 0011 and 0012 don't name their store either: they go to
-- the one store. It stops before changing anything when there are such rows and
-- it isn't clear whose they are (the same rule, and the same exceptions, as 0011).

CREATE TABLE `__store_check` (
	`stores` integer NOT NULL,
	CONSTRAINT `expected_exactly_one_store` CHECK (`stores` = 1)
);
--> statement-breakpoint
INSERT INTO `__store_check` (`stores`)
SELECT (SELECT count(*) FROM `shops`)
WHERE EXISTS (SELECT 1 FROM `shopify_products` WHERE `shop_id` IS NULL)
   OR EXISTS (SELECT 1 FROM `shopify_variants` WHERE `shop_id` IS NULL)
   OR EXISTS (SELECT 1 FROM `product_links` WHERE `shop_id` IS NULL)
   OR EXISTS (SELECT 1 FROM `manual_links` WHERE `shop_id` IS NULL)
   OR EXISTS (SELECT 1 FROM `product_syncs` WHERE `shop_id` IS NULL)
   OR EXISTS (SELECT 1 FROM `pins_hides` WHERE `shop_id` IS NULL)
   OR EXISTS (SELECT 1 FROM `corrections` WHERE `shop_id` IS NULL)
   OR EXISTS (SELECT 1 FROM `question_flow_versions` WHERE `shop_id` = '' AND NOT (`version` = 1 AND `published_by` = 'system'))
   OR EXISTS (SELECT 1 FROM `question_flow_draft` WHERE `shop_id` = '')
   OR EXISTS (SELECT 1 FROM `question_flow_checks` WHERE `shop_id` = '')
   OR EXISTS (SELECT 1 FROM `settings` WHERE `shop_id` = '' AND `key` NOT IN ('matching_summary', 'nightly_last') AND NOT (`key` LIKE 'live\_import:%' ESCAPE '\' OR `key` LIKE 'ram\_etag:%' ESCAPE '\' OR `key` LIKE 'token\_lock:%' ESCAPE '\' OR `key` = 'import_limits'))
   OR EXISTS (SELECT 1 FROM `audit_log` WHERE `shop_id` IS NULL AND `action` NOT LIKE 'import.%' AND `action` NOT IN ('nightly.run', 'matching.relink_failed'))
   OR EXISTS (SELECT 1 FROM `product_history` WHERE `shop_id` IS NULL AND `kind` NOT LIKE 'ram\_%' ESCAPE '\');
--> statement-breakpoint
DROP TABLE `__store_check`;
--> statement-breakpoint
-- Rows without a store go to the one store. With no store, or several, there is
-- nothing left to give away here but the app's own notes, which stay as they are.
UPDATE `shopify_products` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL;
--> statement-breakpoint
UPDATE `shopify_variants` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL;
--> statement-breakpoint
UPDATE `product_links` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL;
--> statement-breakpoint
UPDATE `manual_links` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL;
--> statement-breakpoint
UPDATE `product_syncs` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL;
--> statement-breakpoint
UPDATE `pins_hides` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL;
--> statement-breakpoint
UPDATE `corrections` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL;
--> statement-breakpoint
UPDATE `product_history` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL AND `kind` NOT LIKE 'ram\_%' ESCAPE '\';
--> statement-breakpoint
UPDATE `question_flow_versions` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` = '' AND (SELECT count(*) FROM `shops`) = 1;
--> statement-breakpoint
UPDATE `question_flow_draft` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` = '' AND (SELECT count(*) FROM `shops`) = 1;
--> statement-breakpoint
UPDATE `question_flow_checks` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` = '' AND (SELECT count(*) FROM `shops`) = 1;
--> statement-breakpoint
UPDATE `settings` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` = '' AND (SELECT count(*) FROM `shops`) = 1 AND NOT (`key` LIKE 'live\_import:%' ESCAPE '\' OR `key` LIKE 'ram\_etag:%' ESCAPE '\' OR `key` LIKE 'token\_lock:%' ESCAPE '\' OR `key` = 'import_limits');
--> statement-breakpoint
-- A summary made before any store was installed is worthless: each store makes its own.
DELETE FROM `settings` WHERE `shop_id` = '' AND `key` = 'matching_summary';
--> statement-breakpoint
-- RAM updates that the store's staff started (or went back on) now name the store
-- too, so erasing the store finds its staff. Automatic ones still belong to no store.
UPDATE `audit_log` SET `shop_id` = (SELECT `id` FROM `shops`) WHERE `shop_id` IS NULL AND (SELECT count(*) FROM `shops`) = 1 AND (`action` NOT LIKE 'import.%' OR (`actor` NOT IN ('schedule', 'system', 'webhook') AND `actor` NOT LIKE 'cli:%'));
--> statement-breakpoint
DROP INDEX `question_flow_checks_one_store_idx`;
--> statement-breakpoint
DROP INDEX `question_flow_draft_one_store_idx`;
--> statement-breakpoint
DROP INDEX `question_flow_versions_one_store_idx`;
--> statement-breakpoint
DROP INDEX `settings_key_one_store_idx`;
