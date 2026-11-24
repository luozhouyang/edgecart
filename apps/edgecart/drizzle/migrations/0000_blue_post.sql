CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE TABLE `subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`plan` text NOT NULL,
	`reference_id` text NOT NULL,
	`stripe_customer_id` text,
	`stripe_subscription_id` text,
	`status` text DEFAULT 'incomplete',
	`period_start` integer,
	`period_end` integer,
	`trial_start` integer,
	`trial_end` integer,
	`cancel_at_period_end` integer DEFAULT false,
	`seats` integer
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`username` text,
	`display_username` text,
	`stripe_customer_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_username_unique` ON `user` (`username`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `api_key` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`token` text NOT NULL,
	`salt` text NOT NULL,
	`redacted` text NOT NULL,
	`title` text NOT NULL,
	`type` text NOT NULL,
	`last_used_at` integer,
	`created_by` text NOT NULL,
	`revoked_by` text,
	`revoked_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_api_key_token` ON `api_key` (`token`);--> statement-breakpoint
CREATE INDEX `ix_api_key_store_id` ON `api_key` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_api_key_type` ON `api_key` (`type`);--> statement-breakpoint
CREATE INDEX `ix_api_key_redacted` ON `api_key` (`redacted`);--> statement-breakpoint
CREATE TABLE `publishable_api_key_sales_channel` (
	`api_key_id` text NOT NULL,
	`sales_channel_id` text NOT NULL,
	PRIMARY KEY(`api_key_id`, `sales_channel_id`),
	FOREIGN KEY (`api_key_id`) REFERENCES `api_key`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sales_channel_id`) REFERENCES `sales_channel`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_paksc_sales_channel_id` ON `publishable_api_key_sales_channel` (`sales_channel_id`);--> statement-breakpoint
CREATE TABLE `currency` (
	`code` text PRIMARY KEY NOT NULL,
	`symbol` text NOT NULL,
	`symbol_native` text NOT NULL,
	`name` text NOT NULL,
	`decimal_digits` integer DEFAULT 0 NOT NULL,
	`rounding` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `region` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`currency_code` text NOT NULL,
	`automatic_taxes` integer DEFAULT true NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_region_store_id` ON `region` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_region_deleted_at` ON `region` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `region_country` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`region_id` text NOT NULL,
	`iso_2` text NOT NULL,
	`iso_3` text NOT NULL,
	`num_code` text NOT NULL,
	`name` text NOT NULL,
	`display_name` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`region_id`) REFERENCES `region`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_region_country_store_iso2` ON `region_country` (`store_id`,`iso_2`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_region_country_region_id` ON `region_country` (`region_id`);--> statement-breakpoint
CREATE INDEX `ix_region_country_store_id` ON `region_country` (`store_id`);--> statement-breakpoint
CREATE TABLE `sales_channel` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`is_disabled` integer DEFAULT false NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_sales_channel_store_name` ON `sales_channel` (`store_id`,`name`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_sales_channel_store_id` ON `sales_channel` (`store_id`);--> statement-breakpoint
CREATE TABLE `store` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`handle` text NOT NULL,
	`domain` text,
	`description` text,
	`logo_url` text,
	`status` text DEFAULT 'active' NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`default_region_id` text,
	`default_sales_channel_id` text,
	`default_location_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_handle` ON `store` (`handle`) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_domain` ON `store` (`domain`) WHERE deleted_at is null and domain is not null;--> statement-breakpoint
CREATE INDEX `ix_store_deleted_at` ON `store` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `store_currency` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`currency_code` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_currency` ON `store_currency` (`store_id`,`currency_code`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_default_currency` ON `store_currency` (`store_id`) WHERE is_default = 1;--> statement-breakpoint
CREATE INDEX `ix_store_currency_store_id` ON `store_currency` (`store_id`);--> statement-breakpoint
CREATE TABLE `store_locale` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`locale_code` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_locale` ON `store_locale` (`store_id`,`locale_code`);--> statement-breakpoint
CREATE INDEX `ix_store_locale_store_id` ON `store_locale` (`store_id`);--> statement-breakpoint
CREATE TABLE `store_member` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_member` ON `store_member` (`store_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `ix_store_member_user_id` ON `store_member` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_store_member_store_id` ON `store_member` (`store_id`);