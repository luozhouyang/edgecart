CREATE TABLE `idempotency_key` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`key` text NOT NULL,
	`request_path` text NOT NULL,
	`request_method` text NOT NULL,
	`request_hash` text,
	`response_code` integer,
	`response_body` text,
	`recovery_point` text,
	`locked_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_idempotency_store_key_path` ON `idempotency_key` (`store_id`,`key`,`request_path`);--> statement-breakpoint
CREATE INDEX `ix_idempotency_store_id` ON `idempotency_key` (`store_id`);--> statement-breakpoint
CREATE TABLE `order` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
	`display_id` integer NOT NULL,
	`custom_display_id` text,
	`region_id` text,
	`customer_id` text,
	`sales_channel_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`is_draft_order` integer DEFAULT false NOT NULL,
	`email` text,
	`currency_code` text NOT NULL,
	`locale` text,
	`no_notification` integer,
	`metadata` text,
	`canceled_at` integer,
	`shipping_address_id` text,
	`billing_address_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`region_id`) REFERENCES `region`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`customer_id`) REFERENCES `customer`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`sales_channel_id`) REFERENCES `sales_channel`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_store_cart` ON `order` (`store_id`,`cart_id`) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_store_display_id` ON `order` (`store_id`,`display_id`) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_store_custom_display_id` ON `order` (`store_id`,`custom_display_id`) WHERE deleted_at is null and custom_display_id is not null;--> statement-breakpoint
CREATE INDEX `ix_order_store_id` ON `order` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_order_customer_id` ON `order` (`customer_id`);--> statement-breakpoint
CREATE INDEX `ix_order_status` ON `order` (`status`);--> statement-breakpoint
CREATE INDEX `ix_order_deleted_at` ON `order` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `order_address` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`customer_id` text,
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
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_id`) REFERENCES `customer`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_order_address_store_id` ON `order_address` (`store_id`);--> statement-breakpoint
CREATE TABLE `order_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`item_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`unit_price` integer NOT NULL,
	`compare_at_unit_price` integer,
	`quantity` integer NOT NULL,
	`fulfilled_quantity` integer DEFAULT 0 NOT NULL,
	`delivered_quantity` integer DEFAULT 0 NOT NULL,
	`shipped_quantity` integer DEFAULT 0 NOT NULL,
	`return_requested_quantity` integer DEFAULT 0 NOT NULL,
	`return_received_quantity` integer DEFAULT 0 NOT NULL,
	`return_dismissed_quantity` integer DEFAULT 0 NOT NULL,
	`written_off_quantity` integer DEFAULT 0 NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `order_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_item_order_version` ON `order_item` (`order_id`,`item_id`,`version`);--> statement-breakpoint
CREATE INDEX `ix_order_item_order_id` ON `order_item` (`order_id`);--> statement-breakpoint
CREATE TABLE `order_line_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`title` text NOT NULL,
	`subtitle` text,
	`thumbnail` text,
	`quantity` integer NOT NULL,
	`variant_id` text,
	`product_id` text,
	`product_title` text,
	`product_description` text,
	`product_subtitle` text,
	`product_type` text,
	`product_type_id` text,
	`product_collection` text,
	`product_handle` text,
	`variant_sku` text,
	`variant_barcode` text,
	`variant_title` text,
	`variant_option_values` text,
	`requires_shipping` integer DEFAULT true NOT NULL,
	`is_discountable` integer DEFAULT true NOT NULL,
	`is_giftcard` integer DEFAULT false NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`is_custom_price` integer DEFAULT false NOT NULL,
	`compare_at_unit_price` integer,
	`unit_price` integer NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_line_item_order_id` ON `order_line_item` (`order_id`);--> statement-breakpoint
CREATE INDEX `ix_order_line_item_variant_id` ON `order_line_item` (`variant_id`);--> statement-breakpoint
CREATE TABLE `order_line_item_adjustment` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`item_id` text NOT NULL,
	`code` text,
	`promotion_id` text,
	`amount` integer NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`description` text,
	`provider_id` text,
	`metadata` text,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `order_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_line_item_adjustment_item_id` ON `order_line_item_adjustment` (`item_id`);--> statement-breakpoint
CREATE TABLE `order_line_item_tax_line` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`item_id` text NOT NULL,
	`description` text,
	`code` text,
	`rate` real DEFAULT 0 NOT NULL,
	`provider_id` text,
	`tax_rate_id` text,
	`data` text,
	`metadata` text,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `order_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_line_item_tax_line_item_id` ON `order_line_item_tax_line` (`item_id`);--> statement-breakpoint
CREATE TABLE `order_shipping` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`shipping_method_id` text NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shipping_method_id`) REFERENCES `order_shipping_method`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_shipping_order_version_method` ON `order_shipping` (`order_id`,`version`,`shipping_method_id`);--> statement-breakpoint
CREATE TABLE `order_shipping_method` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`amount` integer NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`is_custom_amount` integer DEFAULT false NOT NULL,
	`shipping_option_id` text,
	`data` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_shipping_method_order_id` ON `order_shipping_method` (`order_id`);--> statement-breakpoint
CREATE TABLE `order_shipping_method_adjustment` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`shipping_method_id` text NOT NULL,
	`code` text,
	`promotion_id` text,
	`amount` integer NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`description` text,
	`provider_id` text,
	`metadata` text,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shipping_method_id`) REFERENCES `order_shipping_method`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_shipping_method_adjustment_method_id` ON `order_shipping_method_adjustment` (`shipping_method_id`);--> statement-breakpoint
CREATE TABLE `order_shipping_method_tax_line` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`shipping_method_id` text NOT NULL,
	`description` text,
	`code` text,
	`rate` real DEFAULT 0 NOT NULL,
	`provider_id` text,
	`tax_rate_id` text,
	`data` text,
	`metadata` text,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shipping_method_id`) REFERENCES `order_shipping_method`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_shipping_method_tax_line_method_id` ON `order_shipping_method_tax_line` (`shipping_method_id`);--> statement-breakpoint
CREATE TABLE `order_summary` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`totals` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_summary_order_version` ON `order_summary` (`order_id`,`version`);--> statement-breakpoint
CREATE TABLE `order_transaction` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`amount` integer NOT NULL,
	`currency_code` text NOT NULL,
	`reference` text,
	`reference_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_order_transaction_order_id` ON `order_transaction` (`order_id`);--> statement-breakpoint
CREATE TABLE `store_sequence` (
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`value` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`store_id`, `name`),
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
