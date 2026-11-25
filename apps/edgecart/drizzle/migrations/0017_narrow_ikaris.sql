CREATE TABLE `customer_group` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_customer_group_store_id` ON `customer_group` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_customer_group_deleted_at` ON `customer_group` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `customer_group_customer` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`customer_group_id` text NOT NULL,
	`customer_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_group_id`) REFERENCES `customer_group`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_id`) REFERENCES `customer`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_customer_group_customer` ON `customer_group_customer` (`customer_group_id`,`customer_id`);--> statement-breakpoint
CREATE INDEX `ix_customer_group_customer_group_id` ON `customer_group_customer` (`customer_group_id`);--> statement-breakpoint
CREATE INDEX `ix_customer_group_customer_customer_id` ON `customer_group_customer` (`customer_id`);--> statement-breakpoint
CREATE INDEX `ix_customer_group_customer_store_id` ON `customer_group_customer` (`store_id`);