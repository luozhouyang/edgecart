CREATE TABLE `fulfillment` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`location_id` text,
	`provider_id` text,
	`shipping_option_id` text,
	`requires_shipping` integer DEFAULT true NOT NULL,
	`data` text,
	`delivery_address_id` text,
	`packed_at` integer,
	`shipped_at` integer,
	`delivered_at` integer,
	`canceled_at` integer,
	`marked_shipped_by` text,
	`created_by` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `stock_location`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`shipping_option_id`) REFERENCES `shipping_option`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`delivery_address_id`) REFERENCES `fulfillment_address`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_fulfillment_store_id` ON `fulfillment` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_fulfillment_order_id` ON `fulfillment` (`order_id`);--> statement-breakpoint
CREATE INDEX `ix_fulfillment_deleted_at` ON `fulfillment` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `fulfillment_address` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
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
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_fulfillment_address_store_id` ON `fulfillment_address` (`store_id`);--> statement-breakpoint
CREATE TABLE `fulfillment_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`fulfillment_id` text NOT NULL,
	`item_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`fulfillment_id`) REFERENCES `fulfillment`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `order_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_fulfillment_item_fulfillment_item` ON `fulfillment_item` (`fulfillment_id`,`item_id`);--> statement-breakpoint
CREATE INDEX `ix_fulfillment_item_fulfillment_id` ON `fulfillment_item` (`fulfillment_id`);--> statement-breakpoint
CREATE TABLE `fulfillment_label` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`fulfillment_id` text NOT NULL,
	`tracking_number` text NOT NULL,
	`tracking_url` text,
	`label_url` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`fulfillment_id`) REFERENCES `fulfillment`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_fulfillment_label_fulfillment_id` ON `fulfillment_label` (`fulfillment_id`);--> statement-breakpoint
CREATE TABLE `fulfillment_set` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_fulfillment_set_store_name` ON `fulfillment_set` (`store_id`,`name`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_fulfillment_set_store_id` ON `fulfillment_set` (`store_id`);--> statement-breakpoint
CREATE TABLE `service_zone` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`fulfillment_set_id` text NOT NULL,
	`geo_zones` text DEFAULT '[]' NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`fulfillment_set_id`) REFERENCES `fulfillment_set`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_service_zone_store_name` ON `service_zone` (`store_id`,`name`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_service_zone_store_id` ON `service_zone` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_service_zone_fulfillment_set_id` ON `service_zone` (`fulfillment_set_id`);--> statement-breakpoint
CREATE TABLE `shipping_option` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`price_type` text DEFAULT 'flat' NOT NULL,
	`data` text,
	`service_zone_id` text,
	`shipping_profile_id` text,
	`provider_id` text,
	`shipping_option_type_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`service_zone_id`) REFERENCES `service_zone`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`shipping_profile_id`) REFERENCES `shipping_profile`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`shipping_option_type_id`) REFERENCES `shipping_option_type`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_shipping_option_store_name` ON `shipping_option` (`store_id`,`name`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_shipping_option_store_id` ON `shipping_option` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_shipping_option_service_zone_id` ON `shipping_option` (`service_zone_id`);--> statement-breakpoint
CREATE TABLE `shipping_option_price` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`shipping_option_id` text NOT NULL,
	`currency_code` text NOT NULL,
	`region_id` text,
	`amount` integer NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shipping_option_id`) REFERENCES `shipping_option`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`region_id`) REFERENCES `region`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_shipping_option_price_currency` ON `shipping_option_price` (`shipping_option_id`,`currency_code`) WHERE region_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_shipping_option_price_region` ON `shipping_option_price` (`shipping_option_id`,`region_id`) WHERE region_id is not null;--> statement-breakpoint
CREATE INDEX `ix_shipping_option_price_option_id` ON `shipping_option_price` (`shipping_option_id`);--> statement-breakpoint
CREATE TABLE `shipping_option_type` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`label` text NOT NULL,
	`description` text,
	`code` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_shipping_option_type_store_code` ON `shipping_option_type` (`store_id`,`code`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_shipping_option_type_store_id` ON `shipping_option_type` (`store_id`);--> statement-breakpoint
CREATE TABLE `shipping_profile` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text DEFAULT 'default' NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_shipping_profile_store_name` ON `shipping_profile` (`store_id`,`name`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_shipping_profile_store_id` ON `shipping_profile` (`store_id`);--> statement-breakpoint
ALTER TABLE `order` ADD `payment_status` text DEFAULT 'not_paid' NOT NULL;--> statement-breakpoint
ALTER TABLE `order` ADD `fulfillment_status` text DEFAULT 'not_fulfilled' NOT NULL;