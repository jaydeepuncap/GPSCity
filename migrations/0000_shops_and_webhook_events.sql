CREATE TABLE `shops` (
	`id` text PRIMARY KEY NOT NULL,
	`shopify_gid` text,
	`domain` text NOT NULL,
	`access_token` text NOT NULL,
	`scope` text DEFAULT '' NOT NULL,
	`token_expires_at` integer,
	`refresh_token` text,
	`refresh_token_expires_at` integer,
	`name` text,
	`email` text,
	`currency` text,
	`country_code` text,
	`plan_name` text,
	`is_active` integer DEFAULT true NOT NULL,
	`installed_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`uninstalled_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shops_domain_idx` ON `shops` (`domain`);--> statement-breakpoint
CREATE TABLE `webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text,
	`topic` text NOT NULL,
	`event_id` text,
	`status` text DEFAULT 'received' NOT NULL,
	`error` text,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`processed_at` integer,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `webhook_events_shop_topic_idx` ON `webhook_events` (`shop_id`,`topic`);--> statement-breakpoint
CREATE INDEX `webhook_events_received_idx` ON `webhook_events` (`received_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_events_topic_event_idx` ON `webhook_events` (`topic`,`event_id`);