CREATE TABLE `manual_links` (
	`variant_id` text PRIMARY KEY NOT NULL,
	`ram_sku` text,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `product_links` (
	`variant_id` text PRIMARY KEY NOT NULL,
	`ram_sku` text,
	`method` text,
	`problems` text DEFAULT '' NOT NULL,
	`computed_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `product_links_ram_sku_idx` ON `product_links` (`ram_sku`);--> statement-breakpoint
CREATE TABLE `product_syncs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`bulk_operation_id` text,
	`status` text DEFAULT 'running' NOT NULL,
	`object_count` integer,
	`variants_saved` integer,
	`error` text,
	`started_by` text,
	`started_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `product_syncs_started_idx` ON `product_syncs` (`started_at`);--> statement-breakpoint
CREATE INDEX `product_syncs_bulk_idx` ON `product_syncs` (`bulk_operation_id`);--> statement-breakpoint
CREATE TABLE `shopify_products` (
	`variant_id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`handle` text NOT NULL,
	`title` text,
	`vendor` text,
	`status` text,
	`sku` text,
	`barcode` text,
	`mpn` text,
	`availability` text,
	`available_for_sale` integer,
	`price_us` text,
	`price_ca` text,
	`shopify_updated_at` text,
	`deleted` integer DEFAULT false NOT NULL,
	`synced_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `shopify_products_product_idx` ON `shopify_products` (`product_id`);--> statement-breakpoint
CREATE INDEX `shopify_products_mpn_idx` ON `shopify_products` (`mpn`);--> statement-breakpoint
CREATE INDEX `shopify_products_barcode_idx` ON `shopify_products` (`barcode`);--> statement-breakpoint
CREATE INDEX `shopify_products_vendor_idx` ON `shopify_products` (`vendor`);