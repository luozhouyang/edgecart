CREATE TABLE `price` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`price_set_id` text NOT NULL,
	`price_list_id` text,
	`title` text,
	`currency_code` text NOT NULL,
	`amount` integer NOT NULL,
	`min_quantity` integer,
	`max_quantity` integer,
	`rules_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`price_set_id`) REFERENCES `price_set`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`price_list_id`) REFERENCES `price_list`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_price_price_set_id` ON `price` (`price_set_id`);--> statement-breakpoint
CREATE INDEX `ix_price_store_currency` ON `price` (`store_id`,`currency_code`);--> statement-breakpoint
CREATE INDEX `ix_price_price_list_id` ON `price` (`price_list_id`);--> statement-breakpoint
CREATE INDEX `ix_price_deleted_at` ON `price` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `price_list` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`type` text DEFAULT 'sale' NOT NULL,
	`starts_at` integer,
	`ends_at` integer,
	`rules_count` integer DEFAULT 0 NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_price_list_store_title` ON `price_list` (`store_id`,`title`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_price_list_store_id` ON `price_list` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_price_list_status` ON `price_list` (`status`);--> statement-breakpoint
CREATE TABLE `price_list_rule` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`price_list_id` text NOT NULL,
	`attribute` text NOT NULL,
	`value` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`price_list_id`) REFERENCES `price_list`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_price_list_rule_price_list_id` ON `price_list_rule` (`price_list_id`);--> statement-breakpoint
CREATE INDEX `ix_price_list_rule_store_id` ON `price_list_rule` (`store_id`);--> statement-breakpoint
CREATE TABLE `price_rule` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`price_id` text NOT NULL,
	`attribute` text NOT NULL,
	`value` text NOT NULL,
	`operator` text DEFAULT 'eq' NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`price_id`) REFERENCES `price`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_price_rule_price_id` ON `price_rule` (`price_id`);--> statement-breakpoint
CREATE INDEX `ix_price_rule_store_id` ON `price_rule` (`store_id`);--> statement-breakpoint
CREATE TABLE `price_set` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_price_set_store_id` ON `price_set` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_price_set_deleted_at` ON `price_set` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `product_variant_price_set` (
	`variant_id` text PRIMARY KEY NOT NULL,
	`price_set_id` text NOT NULL,
	FOREIGN KEY (`variant_id`) REFERENCES `product_variant`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`price_set_id`) REFERENCES `price_set`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_variant_price_set` ON `product_variant_price_set` (`price_set_id`);--> statement-breakpoint
CREATE INDEX `ix_product_variant_price_set_price_set_id` ON `product_variant_price_set` (`price_set_id`);