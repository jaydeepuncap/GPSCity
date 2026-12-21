CREATE TABLE `question_flow_draft` (
	`id` integer PRIMARY KEY NOT NULL,
	`flow_json` text NOT NULL,
	`based_on_version` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `question_flow_versions` (
	`version` integer PRIMARY KEY NOT NULL,
	`flow_json` text NOT NULL,
	`summary` text NOT NULL,
	`published_by` text NOT NULL,
	`published_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`restored_from` integer
);
