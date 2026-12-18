-- P.1 (Products screen): one ID per RAM part, Shopify products split from
-- their variants, database-checked links, and a product history table.
--
-- Written by hand (drizzle-kit wrote the snapshot in meta/0004_snapshot.json;
-- the CREATE TABLE statements below are copied from drizzle's own output for
-- that schema, so later `npm run db:generate` runs see no difference).
--
-- SAFE ORDER, no link checks switched off. D1 checks foreign keys on every
-- statement (https://developers.cloudflare.com/d1/sql-api/foreign-keys/), and
-- Cloudflare warns that dropping a PARENT table deletes its linked rows. So:
--   1. new parent tables are created and filled FIRST (ram_products, then
--      shopify_products, then shopify_variants);
--   2. each child table is rebuilt as __new_<name> (with its links), filled
--      from the old one, then the old one is dropped and the new one renamed.
--      None of the dropped tables is a parent of anything, so no row can be
--      deleted by a cascade;
--   3. if any old row points at something that doesn't exist, the INSERT fails
--      and the migration stops: nothing is copied silently without its link.
-- RAM version tables (ram_product_versions and its parts/devices/vehicles/
-- locations) are NOT touched: rebuilding ram_product_versions would cascade-
-- delete its children.

-- 1. RAM part numbers ------------------------------------------------------
CREATE TABLE `ram_products` (
	`sku` text PRIMARY KEY NOT NULL,
	`first_seen_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
INSERT INTO `ram_products` (`sku`, `first_seen_at`)
SELECT i.`sku`, min(f.`started_at`) FROM `import_products` i JOIN `feed_imports` f ON f.`id` = i.`import_id` GROUP BY i.`sku`;
--> statement-breakpoint
-- Staff edits and links were only ever allowed on SKUs in RAM's live file, but
-- that file may since have been tidied away (old imports are pruned) while the
-- edit is kept for ever. Those SKUs are real RAM SKUs: register them too.
INSERT OR IGNORE INTO `ram_products` (`sku`, `first_seen_at`)
SELECT `sku`, min(`created_at`) FROM `corrections` GROUP BY `sku`;
--> statement-breakpoint
INSERT OR IGNORE INTO `ram_products` (`sku`, `first_seen_at`)
SELECT `ram_sku`, min(`created_at`) FROM `manual_links` WHERE `ram_sku` IS NOT NULL GROUP BY `ram_sku`;
--> statement-breakpoint
INSERT OR IGNORE INTO `ram_products` (`sku`, `first_seen_at`)
SELECT `ram_sku`, min(`computed_at`) FROM `product_links` WHERE `ram_sku` IS NOT NULL GROUP BY `ram_sku`;
--> statement-breakpoint

-- 2. Shopify: products and their variants ----------------------------------
ALTER TABLE `shopify_products` RENAME TO `shopify_products_old`;
--> statement-breakpoint
CREATE TABLE `shopify_products` (
	`id` text PRIMARY KEY NOT NULL,
	`numeric_id` text,
	`handle` text NOT NULL,
	`title` text,
	`vendor` text,
	`status` text,
	`mpn` text,
	`availability` text,
	`deleted` integer DEFAULT false NOT NULL,
	`synced_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
-- Product fields come from the variant row read most recently (live variants
-- first); the product counts as deleted only when every variant is deleted.
INSERT INTO `shopify_products` (`id`, `numeric_id`, `handle`, `title`, `vendor`, `status`, `mpn`, `availability`, `deleted`, `synced_at`)
SELECT o.`product_id`,
       CASE WHEN o.`product_id` GLOB 'gid://shopify/Product/[0-9]*' THEN substr(o.`product_id`, 23) END,
       o.`handle`, o.`title`, o.`vendor`, o.`status`, o.`mpn`, o.`availability`, o.`deleted`, o.`synced_at`
FROM `shopify_products_old` o
WHERE o.rowid = (
  SELECT o2.rowid FROM `shopify_products_old` o2 WHERE o2.`product_id` = o.`product_id`
  ORDER BY o2.`deleted` ASC, o2.`synced_at` DESC, o2.`variant_id` LIMIT 1
);
--> statement-breakpoint
CREATE TABLE `shopify_variants` (
	`variant_id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`sku` text,
	`barcode` text,
	`available_for_sale` integer,
	`price_us` text,
	`price_ca` text,
	`shopify_updated_at` text,
	`deleted` integer DEFAULT false NOT NULL,
	`synced_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `shopify_products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `shopify_variants` (`variant_id`, `product_id`, `sku`, `barcode`, `available_for_sale`, `price_us`, `price_ca`, `shopify_updated_at`, `deleted`, `synced_at`)
SELECT `variant_id`, `product_id`, `sku`, `barcode`, `available_for_sale`, `price_us`, `price_ca`, `shopify_updated_at`, `deleted`, `synced_at`
FROM `shopify_products_old`;
--> statement-breakpoint

-- 3. Rebuild the child tables with their links ------------------------------
CREATE TABLE `__new_product_links` (
	`variant_id` text PRIMARY KEY NOT NULL,
	`ram_sku` text,
	`method` text,
	`problems` text DEFAULT '' NOT NULL,
	`computed_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`variant_id`) REFERENCES `shopify_variants`(`variant_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`ram_sku`) REFERENCES `ram_products`(`sku`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_product_links` (`variant_id`, `ram_sku`, `method`, `problems`, `computed_at`)
SELECT `variant_id`, `ram_sku`, `method`, `problems`, `computed_at` FROM `product_links`;
--> statement-breakpoint
DROP TABLE `product_links`;
--> statement-breakpoint
ALTER TABLE `__new_product_links` RENAME TO `product_links`;
--> statement-breakpoint
CREATE INDEX `product_links_ram_sku_idx` ON `product_links` (`ram_sku`);
--> statement-breakpoint
CREATE TABLE `__new_manual_links` (
	`variant_id` text PRIMARY KEY NOT NULL,
	`ram_sku` text,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`variant_id`) REFERENCES `shopify_variants`(`variant_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`ram_sku`) REFERENCES `ram_products`(`sku`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_manual_links` (`variant_id`, `ram_sku`, `reason`, `created_by`, `created_at`)
SELECT `variant_id`, `ram_sku`, `reason`, `created_by`, `created_at` FROM `manual_links`;
--> statement-breakpoint
DROP TABLE `manual_links`;
--> statement-breakpoint
ALTER TABLE `__new_manual_links` RENAME TO `manual_links`;
--> statement-breakpoint
CREATE TABLE `__new_corrections` (
	`id` text PRIMARY KEY NOT NULL,
	`sku` text NOT NULL,
	`field` text NOT NULL,
	`value_json` text NOT NULL,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`undone_by` text,
	`undone_at` integer,
	FOREIGN KEY (`sku`) REFERENCES `ram_products`(`sku`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_corrections` (`id`, `sku`, `field`, `value_json`, `reason`, `created_by`, `created_at`, `undone_by`, `undone_at`)
SELECT `id`, `sku`, `field`, `value_json`, `reason`, `created_by`, `created_at`, `undone_by`, `undone_at` FROM `corrections`;
--> statement-breakpoint
DROP TABLE `corrections`;
--> statement-breakpoint
ALTER TABLE `__new_corrections` RENAME TO `corrections`;
--> statement-breakpoint
CREATE INDEX `corrections_sku_field_idx` ON `corrections` (`sku`,`field`);
--> statement-breakpoint
CREATE TABLE `__new_import_products` (
	`import_id` text NOT NULL,
	`sku` text NOT NULL,
	`hash` text NOT NULL,
	PRIMARY KEY(`import_id`, `sku`),
	FOREIGN KEY (`import_id`) REFERENCES `feed_imports`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sku`) REFERENCES `ram_products`(`sku`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`hash`) REFERENCES `ram_product_versions`(`hash`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_import_products` (`import_id`, `sku`, `hash`)
SELECT `import_id`, `sku`, `hash` FROM `import_products`;
--> statement-breakpoint
DROP TABLE `import_products`;
--> statement-breakpoint
ALTER TABLE `__new_import_products` RENAME TO `import_products`;
--> statement-breakpoint
CREATE INDEX `import_products_hash_idx` ON `import_products` (`hash`);
--> statement-breakpoint

-- 4. The old one-row-per-variant table is no longer needed -------------------
DROP TABLE `shopify_products_old`;
--> statement-breakpoint
CREATE INDEX `shopify_products_mpn_idx` ON `shopify_products` (`mpn`);
--> statement-breakpoint
CREATE INDEX `shopify_products_vendor_idx` ON `shopify_products` (`vendor`);
--> statement-breakpoint
CREATE INDEX `shopify_products_handle_idx` ON `shopify_products` (`handle`);
--> statement-breakpoint
CREATE INDEX `shopify_variants_product_idx` ON `shopify_variants` (`product_id`);
--> statement-breakpoint
CREATE INDEX `shopify_variants_barcode_idx` ON `shopify_variants` (`barcode`);
--> statement-breakpoint
CREATE INDEX `shopify_variants_sku_idx` ON `shopify_variants` (`sku`);
--> statement-breakpoint

-- 5. Product history, filled from what is already kept ----------------------
CREATE TABLE `product_history` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`kind` text NOT NULL,
	`ram_sku` text,
	`variant_id` text,
	`import_id` text,
	`sync_id` text,
	`actor` text NOT NULL,
	`summary` text NOT NULL,
	`details_json` text,
	FOREIGN KEY (`ram_sku`) REFERENCES `ram_products`(`sku`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`variant_id`) REFERENCES `shopify_variants`(`variant_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`import_id`) REFERENCES `feed_imports`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`sync_id`) REFERENCES `product_syncs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `product_history_ram_sku_idx` ON `product_history` (`ram_sku`,`at`);
--> statement-breakpoint
CREATE INDEX `product_history_variant_idx` ON `product_history` (`variant_id`,`at`);
--> statement-breakpoint
CREATE INDEX `product_history_at_idx` ON `product_history` (`at`);
--> statement-breakpoint
-- 5a. First time each RAM SKU was in a RAM file that went live (from the
-- imports still kept; older ones have been tidied away).
INSERT INTO `product_history` (`id`, `at`, `kind`, `ram_sku`, `import_id`, `actor`, `summary`)
SELECT lower(hex(randomblob(16))), y.`at`, 'ram_added', y.`sku`, y.`import_id`,
       coalesce(fi.`started_by`, 'schedule'), 'Added by a RAM update'
FROM (
  SELECT x.`sku` AS `sku`, x.`at` AS `at`,
         (SELECT f.`id` FROM `feed_imports` f JOIN `import_products` i ON i.`import_id` = f.`id` AND i.`sku` = x.`sku`
          WHERE f.`started_at` = x.`at` AND f.`status` IN ('live', 'archived', 'rolled_back') LIMIT 1) AS `import_id`
  FROM (
    SELECT i.`sku` AS `sku`, min(f.`started_at`) AS `at`
    FROM `import_products` i JOIN `feed_imports` f ON f.`id` = i.`import_id`
    WHERE f.`status` IN ('live', 'archived', 'rolled_back')
    GROUP BY i.`sku`
  ) x
) y LEFT JOIN `feed_imports` fi ON fi.`id` = y.`import_id`;
--> statement-breakpoint
-- 5b. Staff edits (and when each was undone or replaced).
INSERT INTO `product_history` (`id`, `at`, `kind`, `ram_sku`, `actor`, `summary`, `details_json`)
SELECT lower(hex(randomblob(16))), `created_at`, 'correction_added', `sku`, `created_by`,
       'Staff changed ' || CASE `field`
         WHEN 'partTypes' THEN 'the type' WHEN 'ballSize' THEN 'the ball size' WHEN 'holePatterns' THEN 'the hole pattern'
         WHEN 'locations' THEN 'where it mounts' WHEN 'drilling' THEN 'the mounting (drilling)' WHEN 'devices' THEN 'the devices it fits'
         ELSE `field` END,
       json_object('correctionId', `id`, 'field', `field`, 'value', json(`value_json`), 'reason', `reason`)
FROM `corrections`;
--> statement-breakpoint
INSERT INTO `product_history` (`id`, `at`, `kind`, `ram_sku`, `actor`, `summary`, `details_json`)
SELECT lower(hex(randomblob(16))), `undone_at`, 'correction_undone', `sku`, coalesce(`undone_by`, 'system'),
       'Staff edit undone or replaced', json_object('correctionId', `id`, 'field', `field`)
FROM `corrections` WHERE `undone_at` IS NOT NULL;
--> statement-breakpoint
-- 5c. Manual links set and removed (from the audit log).
INSERT INTO `product_history` (`id`, `at`, `kind`, `ram_sku`, `variant_id`, `actor`, `summary`, `details_json`)
SELECT lower(hex(randomblob(16))), a.`at`, 'manual_link',
       (SELECT r.`sku` FROM `ram_products` r WHERE r.`sku` = json_extract(a.`details_json`, '$.ramSku')),
       a.`target`, a.`actor`,
       CASE WHEN json_extract(a.`details_json`, '$.ramSku') IS NULL THEN 'Staff marked this product as having no RAM match'
            ELSE 'Staff linked this product to ' || json_extract(a.`details_json`, '$.ramSku') END,
       json_object('reason', json_extract(a.`details_json`, '$.reason'))
FROM `audit_log` a
WHERE a.`action` = 'matching.manual_link' AND a.`target` IN (SELECT `variant_id` FROM `shopify_variants`);
--> statement-breakpoint
INSERT INTO `product_history` (`id`, `at`, `kind`, `ram_sku`, `variant_id`, `actor`, `summary`)
SELECT lower(hex(randomblob(16))), a.`at`, 'manual_link_removed',
       (SELECT r.`sku` FROM `ram_products` r WHERE r.`sku` = json_extract(a.`details_json`, '$.before.ram_sku')),
       a.`target`, a.`actor`, 'Staff removed the manual link'
FROM `audit_log` a
WHERE a.`action` = 'matching.manual_link_removed' AND a.`target` IN (SELECT `variant_id` FROM `shopify_variants`);
--> statement-breakpoint
-- 5d. Pins and hides (from the audit log).
INSERT INTO `product_history` (`id`, `at`, `kind`, `ram_sku`, `actor`, `summary`, `details_json`)
SELECT lower(hex(randomblob(16))), a.`at`,
       CASE a.`action` WHEN 'rules.pin' THEN 'pinned' ELSE 'hidden' END,
       a.`target`, a.`actor`,
       CASE a.`action` WHEN 'rules.pin' THEN 'Staff pinned this kit' ELSE 'Staff hid this kit' END
         || CASE WHEN json_extract(a.`details_json`, '$.device.make') IS NOT NULL
                 THEN ' for ' || json_extract(a.`details_json`, '$.device.make') || ' ' || json_extract(a.`details_json`, '$.device.model')
                 ELSE '' END,
       json_object('pinId', json_extract(a.`details_json`, '$.id'), 'position', json_extract(a.`details_json`, '$.position'), 'reason', json_extract(a.`details_json`, '$.reason'))
FROM `audit_log` a
WHERE a.`action` IN ('rules.pin', 'rules.hide') AND a.`target` IN (SELECT `sku` FROM `ram_products`);
--> statement-breakpoint
INSERT INTO `product_history` (`id`, `at`, `kind`, `ram_sku`, `actor`, `summary`, `details_json`)
SELECT lower(hex(randomblob(16))), a.`at`,
       CASE json_extract(a.`details_json`, '$.removed.action') WHEN 'pin' THEN 'unpinned' ELSE 'unhidden' END,
       a.`target`, a.`actor`,
       CASE json_extract(a.`details_json`, '$.removed.action') WHEN 'pin' THEN 'Staff removed the pin' ELSE 'Staff unhid this kit' END,
       json_object('pinId', json_extract(a.`details_json`, '$.id'))
FROM `audit_log` a
WHERE a.`action` = 'rules.unpin' AND a.`target` IN (SELECT `sku` FROM `ram_products`);
