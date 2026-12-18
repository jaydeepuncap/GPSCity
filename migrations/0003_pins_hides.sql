CREATE TABLE `pins_hides` (
	`id` text PRIMARY KEY NOT NULL,
	`kit_sku` text NOT NULL,
	`action` text NOT NULL,
	`device_make` text,
	`device_model` text,
	`position` integer,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `pins_hides_kit_idx` ON `pins_hides` (`kit_sku`);