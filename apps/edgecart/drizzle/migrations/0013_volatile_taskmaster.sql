CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text,
	`actor_id` text,
	`actor_type` text,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`resource` text,
	`resource_id` text,
	`status_code` integer NOT NULL,
	`request_id` text,
	`ip` text,
	`user_agent` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ix_audit_log_store_id` ON `audit_log` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_audit_log_created_at` ON `audit_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `ix_audit_log_resource` ON `audit_log` (`resource`,`resource_id`);--> statement-breakpoint
CREATE TABLE `outbox_event` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`event_type` text NOT NULL,
	`aggregate_type` text NOT NULL,
	`aggregate_id` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`available_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`processed_at` integer,
	`error` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_outbox_event_store_status` ON `outbox_event` (`store_id`,`status`);--> statement-breakpoint
CREATE INDEX `ix_outbox_event_available_at` ON `outbox_event` (`available_at`);