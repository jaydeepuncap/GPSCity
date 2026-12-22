CREATE TABLE `question_flow_checks` (
	`id` integer PRIMARY KEY NOT NULL,
	`flow_hash` text NOT NULL,
	`data_fingerprint` text NOT NULL,
	`enabled_paths` text NOT NULL,
	`ok` integer NOT NULL,
	`report_json` text NOT NULL,
	`checked_by` text NOT NULL,
	`checked_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `question_flow_draft` ADD `restored_from` integer;