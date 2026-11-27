CREATE TABLE `merchant_rule_set` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`version` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`rules` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_merchant_rule_set_store_version` ON `merchant_rule_set` (`store_id`,`version`);--> statement-breakpoint
CREATE INDEX `ix_merchant_rule_set_store_status` ON `merchant_rule_set` (`store_id`,`status`);--> statement-breakpoint
CREATE TABLE `plugin_publisher` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text,
	`homepage` text,
	`public_key` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_publisher_name` ON `plugin_publisher` (`name`);--> statement-breakpoint
CREATE INDEX `ix_plugin_publisher_status` ON `plugin_publisher` (`status`);--> statement-breakpoint
CREATE TABLE `plugin_publisher_key` (
	`id` text PRIMARY KEY NOT NULL,
	`publisher_id` text NOT NULL,
	`name` text NOT NULL,
	`key_hash` text NOT NULL,
	`prefix` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`publisher_id`) REFERENCES `plugin_publisher`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_publisher_key_hash` ON `plugin_publisher_key` (`key_hash`);--> statement-breakpoint
CREATE INDEX `ix_plugin_publisher_key_publisher` ON `plugin_publisher_key` (`publisher_id`);--> statement-breakpoint
CREATE TABLE `plugin_review` (
	`id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`status` text NOT NULL,
	`reviewer_id` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `plugin_release`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_review_release` ON `plugin_review` (`release_id`);--> statement-breakpoint
CREATE INDEX `ix_plugin_review_status` ON `plugin_review` (`status`);--> statement-breakpoint
CREATE TABLE `plugin_usage` (
	`install_id` text NOT NULL,
	`store_id` text NOT NULL,
	`period` text NOT NULL,
	`invocations` integer DEFAULT 0 NOT NULL,
	`errors` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`install_id`, `period`),
	FOREIGN KEY (`install_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_usage_store_period` ON `plugin_usage` (`store_id`,`period`);--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `publisher_id` text REFERENCES plugin_publisher(id);--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `review_status` text DEFAULT 'approved' NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_plugin_release_review` ON `plugin_release` (`review_status`);--> statement-breakpoint
CREATE INDEX `ix_plugin_release_publisher` ON `plugin_release` (`publisher_id`);