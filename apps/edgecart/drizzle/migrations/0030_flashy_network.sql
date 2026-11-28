CREATE TABLE `plugin_rate_limit` (
	`bucket` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `plugin_store_lock` (
	`store_id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_store_lock_expires` ON `plugin_store_lock` (`expires_at`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_plugin_usage` (
	`install_id` text NOT NULL,
	`store_id` text NOT NULL,
	`period` text NOT NULL,
	`invocations` integer DEFAULT 0 NOT NULL,
	`errors` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`install_id`, `period`),
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_plugin_usage`("install_id", "store_id", "period", "invocations", "errors", "updated_at") SELECT "install_id", "store_id", "period", "invocations", "errors", "updated_at" FROM `plugin_usage`;--> statement-breakpoint
DROP TABLE `plugin_usage`;--> statement-breakpoint
ALTER TABLE `__new_plugin_usage` RENAME TO `plugin_usage`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ix_plugin_usage_store_period` ON `plugin_usage` (`store_id`,`period`);