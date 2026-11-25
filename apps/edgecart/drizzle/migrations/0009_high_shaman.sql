CREATE TABLE `tax_rate` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`tax_region_id` text NOT NULL,
	`rate` real NOT NULL,
	`code` text,
	`name` text NOT NULL,
	`is_default` integer DEFAULT true NOT NULL,
	`is_combinable` integer DEFAULT false NOT NULL,
	`created_by` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tax_region_id`) REFERENCES `tax_region`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_tax_rate_region_code` ON `tax_rate` (`tax_region_id`,`code`) WHERE deleted_at is null and code is not null;--> statement-breakpoint
CREATE INDEX `ix_tax_rate_store_id` ON `tax_rate` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_tax_rate_region_id` ON `tax_rate` (`tax_region_id`);--> statement-breakpoint
CREATE TABLE `tax_rate_rule` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`tax_rate_id` text NOT NULL,
	`reference` text NOT NULL,
	`reference_id` text NOT NULL,
	`created_by` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tax_rate_id`) REFERENCES `tax_rate`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_tax_rate_rule_reference` ON `tax_rate_rule` (`tax_rate_id`,`reference`,`reference_id`);--> statement-breakpoint
CREATE INDEX `ix_tax_rate_rule_tax_rate_id` ON `tax_rate_rule` (`tax_rate_id`);--> statement-breakpoint
CREATE TABLE `tax_region` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`country_code` text NOT NULL,
	`province_code` text,
	`provider_id` text DEFAULT 'system' NOT NULL,
	`created_by` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_tax_region_store_country` ON `tax_region` (`store_id`,`country_code`) WHERE deleted_at is null and province_code is null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_tax_region_store_country_province` ON `tax_region` (`store_id`,`country_code`,`province_code`) WHERE deleted_at is null and province_code is not null;--> statement-breakpoint
CREATE INDEX `ix_tax_region_store_id` ON `tax_region` (`store_id`);