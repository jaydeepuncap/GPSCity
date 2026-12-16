CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`target` text,
	`details_json` text,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);--> statement-breakpoint
CREATE INDEX `audit_log_target_idx` ON `audit_log` (`target`);--> statement-breakpoint
CREATE TABLE `corrections` (
	`id` text PRIMARY KEY NOT NULL,
	`sku` text NOT NULL,
	`field` text NOT NULL,
	`value_json` text NOT NULL,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`undone_by` text,
	`undone_at` integer
);
--> statement-breakpoint
CREATE INDEX `corrections_sku_field_idx` ON `corrections` (`sku`,`field`);--> statement-breakpoint
CREATE TABLE `feed_imports` (
	`id` text PRIMARY KEY NOT NULL,
	`feed_type` text NOT NULL,
	`source` text NOT NULL,
	`file_key` text,
	`file_name` text,
	`file_generated_at` text,
	`file_bytes` integer,
	`status` text DEFAULT 'running' NOT NULL,
	`products_total` integer,
	`products_added` integer,
	`products_changed` integer,
	`products_removed` integer,
	`counts_json` text,
	`problems_json` text,
	`warnings_count` integer DEFAULT 0 NOT NULL,
	`started_by` text,
	`started_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `feed_imports_feed_started_idx` ON `feed_imports` (`feed_type`,`started_at`);--> statement-breakpoint
CREATE INDEX `feed_imports_status_idx` ON `feed_imports` (`status`);--> statement-breakpoint
CREATE TABLE `import_products` (
	`import_id` text NOT NULL,
	`sku` text NOT NULL,
	`hash` text NOT NULL,
	PRIMARY KEY(`import_id`, `sku`),
	FOREIGN KEY (`import_id`) REFERENCES `feed_imports`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`hash`) REFERENCES `ram_product_versions`(`hash`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `import_products_hash_idx` ON `import_products` (`hash`);--> statement-breakpoint
CREATE TABLE `ram_product_versions` (
	`hash` text PRIMARY KEY NOT NULL,
	`sku` text NOT NULL,
	`barcode` text NOT NULL,
	`title` text NOT NULL,
	`solution_type` text,
	`is_legacy` integer DEFAULT false NOT NULL,
	`ball_size` text,
	`drilling` text NOT NULL,
	`data_json` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ram_versions_sku_idx` ON `ram_product_versions` (`sku`);--> statement-breakpoint
CREATE INDEX `ram_versions_barcode_idx` ON `ram_product_versions` (`barcode`);--> statement-breakpoint
CREATE TABLE `ram_version_devices` (
	`hash` text NOT NULL,
	`make` text NOT NULL,
	`model` text NOT NULL,
	`types` text DEFAULT '' NOT NULL,
	`best` integer DEFAULT false NOT NULL,
	`listed` integer DEFAULT true NOT NULL,
	PRIMARY KEY(`hash`, `make`, `model`),
	FOREIGN KEY (`hash`) REFERENCES `ram_product_versions`(`hash`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ram_version_devices_device_idx` ON `ram_version_devices` (`make`,`model`);--> statement-breakpoint
CREATE TABLE `ram_version_locations` (
	`hash` text NOT NULL,
	`area` text NOT NULL,
	`spot` text DEFAULT '' NOT NULL,
	PRIMARY KEY(`hash`, `area`, `spot`),
	FOREIGN KEY (`hash`) REFERENCES `ram_product_versions`(`hash`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ram_version_locations_loc_idx` ON `ram_version_locations` (`area`,`spot`);--> statement-breakpoint
CREATE TABLE `ram_version_parts` (
	`hash` text NOT NULL,
	`part_sku` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`hash`, `part_sku`),
	FOREIGN KEY (`hash`) REFERENCES `ram_product_versions`(`hash`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ram_version_parts_part_idx` ON `ram_version_parts` (`part_sku`);--> statement-breakpoint
CREATE TABLE `ram_version_vehicles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`hash` text NOT NULL,
	`make` text NOT NULL,
	`model` text NOT NULL,
	`year_from` integer,
	`year_to` integer,
	`kind` text NOT NULL,
	`best` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`hash`) REFERENCES `ram_product_versions`(`hash`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ram_version_vehicles_hash_idx` ON `ram_version_vehicles` (`hash`);--> statement-breakpoint
CREATE INDEX `ram_version_vehicles_vehicle_idx` ON `ram_version_vehicles` (`make`,`model`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_by` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
