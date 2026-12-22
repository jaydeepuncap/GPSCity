CREATE TABLE `ram_api_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ram_api_calls_at_idx` ON `ram_api_calls` (`at`);