CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`server_url` text NOT NULL,
	`principal_url` text NOT NULL,
	`calendar_home_url` text NOT NULL,
	`username` text NOT NULL,
	`encrypted_password` text NOT NULL,
	`password_iv` text NOT NULL,
	`password_tag` text NOT NULL,
	`default_timezone` text DEFAULT 'UTC' NOT NULL,
	`last_sync_at` integer,
	`last_sync_status` text DEFAULT 'idle' NOT NULL,
	`last_sync_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_server_user_idx` ON `accounts` (`server_url`,`username`);--> statement-breakpoint
CREATE TABLE `calendar_objects` (
	`id` text PRIMARY KEY NOT NULL,
	`calendar_id` text NOT NULL,
	`uid` text NOT NULL,
	`href` text NOT NULL,
	`etag` text,
	`component_type` text NOT NULL,
	`raw_ics` text NOT NULL,
	`content_sha256` text NOT NULL,
	`sync_status` text DEFAULT 'synced' NOT NULL,
	`conflict_remote_etag` text,
	`conflict_remote_ics` text,
	`conflict_detected_at` integer,
	`last_sync_error` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`calendar_id`) REFERENCES `calendars`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cal_objects_cal_href_idx` ON `calendar_objects` (`calendar_id`,`href`);--> statement-breakpoint
CREATE INDEX `cal_objects_cal_uid_idx` ON `calendar_objects` (`calendar_id`,`uid`);--> statement-breakpoint
CREATE INDEX `cal_objects_sync_status_idx` ON `calendar_objects` (`sync_status`);--> statement-breakpoint
CREATE TABLE `calendars` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`href` text NOT NULL,
	`display_name` text NOT NULL,
	`description` text,
	`color` text DEFAULT '#3b82f6' NOT NULL,
	`timezone` text,
	`supports_vevent` integer DEFAULT true NOT NULL,
	`supports_vtodo` integer DEFAULT false NOT NULL,
	`read_only` integer DEFAULT false NOT NULL,
	`visible` integer DEFAULT true NOT NULL,
	`ctag` text,
	`sync_token` text,
	`last_synced_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendars_account_href_idx` ON `calendars` (`account_id`,`href`);--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`object_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`uid` text NOT NULL,
	`recurrence_id` text,
	`is_master` integer DEFAULT true NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`description` text,
	`location` text,
	`status` text,
	`is_all_day` integer DEFAULT false NOT NULL,
	`timezone` text,
	`start_at_utc` integer NOT NULL,
	`end_at_utc` integer NOT NULL,
	`dtstart_raw` text NOT NULL,
	`dtend_raw` text NOT NULL,
	`rrule` text,
	`exdates_json` text,
	`recurrence_until_utc` integer,
	`has_recurrence` integer DEFAULT false NOT NULL,
	`linked_todo_uid` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`object_id`) REFERENCES `calendar_objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`calendar_id`) REFERENCES `calendars`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `events_cal_range_idx` ON `events` (`calendar_id`,`start_at_utc`,`end_at_utc`);--> statement-breakpoint
CREATE INDEX `events_cal_recurrence_idx` ON `events` (`calendar_id`,`has_recurrence`,`recurrence_until_utc`);--> statement-breakpoint
CREATE INDEX `events_object_idx` ON `events` (`object_id`);--> statement-breakpoint
CREATE INDEX `events_uid_idx` ON `events` (`calendar_id`,`uid`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`account_id` text NOT NULL,
	`user_timezone` text DEFAULT 'UTC' NOT NULL,
	`default_view` text DEFAULT 'week' NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_hash_idx` ON `sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `sessions_account_idx` ON `sessions` (`account_id`);--> statement-breakpoint
CREATE TABLE `todos` (
	`id` text PRIMARY KEY NOT NULL,
	`object_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`uid` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`description` text,
	`status` text DEFAULT 'NEEDS-ACTION' NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`percent_complete` integer DEFAULT 0 NOT NULL,
	`due_at_utc` integer,
	`dtstart_utc` integer,
	`completed_at_utc` integer,
	`estimated_minutes` integer DEFAULT 30,
	`categories_json` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`object_id`) REFERENCES `calendar_objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`calendar_id`) REFERENCES `calendars`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `todos_object_unique_idx` ON `todos` (`object_id`);--> statement-breakpoint
CREATE INDEX `todos_cal_status_idx` ON `todos` (`calendar_id`,`status`,`due_at_utc`);