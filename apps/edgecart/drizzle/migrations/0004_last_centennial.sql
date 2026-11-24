CREATE TABLE `customer` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`company_name` text,
	`first_name` text,
	`last_name` text,
	`email` text,
	`phone` text,
	`has_account` integer DEFAULT false NOT NULL,
	`created_by` text,
	`auth_user_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_customer_store_email` ON `customer` (`store_id`,`email`) WHERE deleted_at is null and email is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_customer_store_auth_user` ON `customer` (`store_id`,`auth_user_id`) WHERE deleted_at is null and auth_user_id is not null;--> statement-breakpoint
CREATE INDEX `ix_customer_store_id` ON `customer` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_customer_deleted_at` ON `customer` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `customer_address` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`customer_id` text NOT NULL,
	`address_name` text,
	`is_default_shipping` integer DEFAULT false NOT NULL,
	`is_default_billing` integer DEFAULT false NOT NULL,
	`company` text,
	`first_name` text,
	`last_name` text,
	`address_1` text,
	`address_2` text,
	`city` text,
	`country_code` text,
	`province` text,
	`postal_code` text,
	`phone` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_id`) REFERENCES `customer`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_customer_default_shipping` ON `customer_address` (`customer_id`) WHERE deleted_at is null and is_default_shipping = 1;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_customer_default_billing` ON `customer_address` (`customer_id`) WHERE deleted_at is null and is_default_billing = 1;--> statement-breakpoint
CREATE INDEX `ix_customer_address_customer_id` ON `customer_address` (`customer_id`);--> statement-breakpoint
CREATE INDEX `ix_customer_address_store_id` ON `customer_address` (`store_id`);