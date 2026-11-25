CREATE TABLE `application_method` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`promotion_id` text NOT NULL,
	`type` text NOT NULL,
	`target_type` text NOT NULL,
	`value` integer NOT NULL,
	`currency_code` text,
	`max_quantity` integer,
	`buy_rules_min_quantity` integer,
	`apply_to_quantity` integer,
	`allocation` text DEFAULT 'each' NOT NULL,
	`target_selection_strategy` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`promotion_id`) REFERENCES `promotion`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_application_method_promotion` ON `application_method` (`promotion_id`);--> statement-breakpoint
CREATE INDEX `ix_application_method_store_id` ON `application_method` (`store_id`);--> statement-breakpoint
CREATE TABLE `campaign` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`campaign_identifier` text,
	`starts_at` integer,
	`ends_at` integer,
	`budget_type` text,
	`budget_limit` integer,
	`budget_used` integer DEFAULT 0 NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_campaign_store_identifier` ON `campaign` (`store_id`,`campaign_identifier`) WHERE deleted_at is null and campaign_identifier is not null;--> statement-breakpoint
CREATE INDEX `ix_campaign_store_id` ON `campaign` (`store_id`);--> statement-breakpoint
CREATE TABLE `cart_promotion` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
	`promotion_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`promotion_id`) REFERENCES `promotion`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cart_promotion` ON `cart_promotion` (`cart_id`,`promotion_id`);--> statement-breakpoint
CREATE INDEX `ix_cart_promotion_cart_id` ON `cart_promotion` (`cart_id`);--> statement-breakpoint
CREATE TABLE `promotion` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`code` text,
	`is_automatic` integer DEFAULT false NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`limit` integer,
	`used` integer DEFAULT 0 NOT NULL,
	`type` text DEFAULT 'standard' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`campaign_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaign`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_promotion_store_code` ON `promotion` (`store_id`,`code`) WHERE deleted_at is null and code is not null;--> statement-breakpoint
CREATE INDEX `ix_promotion_store_id` ON `promotion` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_promotion_status` ON `promotion` (`status`);--> statement-breakpoint
CREATE TABLE `promotion_rule` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`promotion_id` text NOT NULL,
	`attribute` text NOT NULL,
	`operator` text NOT NULL,
	`values` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`promotion_id`) REFERENCES `promotion`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_promotion_rule_promotion_id` ON `promotion_rule` (`promotion_id`);