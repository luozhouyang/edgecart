CREATE TABLE `cart` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`region_id` text,
	`customer_id` text,
	`sales_channel_id` text,
	`email` text,
	`currency_code` text NOT NULL,
	`locale` text,
	`metadata` text,
	`completed_at` integer,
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
CREATE INDEX `ix_cart_store_id` ON `cart` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_cart_customer_id` ON `cart` (`customer_id`);--> statement-breakpoint
CREATE INDEX `ix_cart_completed_at` ON `cart` (`completed_at`);--> statement-breakpoint
CREATE INDEX `ix_cart_deleted_at` ON `cart` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `cart_address` (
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
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_id`) REFERENCES `customer`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_cart_address_store_id` ON `cart_address` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_cart_address_customer_id` ON `cart_address` (`customer_id`);--> statement-breakpoint
CREATE TABLE `cart_line_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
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
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`variant_id`) REFERENCES `product_variant`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_cart_line_item_cart_id` ON `cart_line_item` (`cart_id`);--> statement-breakpoint
CREATE INDEX `ix_cart_line_item_store_id` ON `cart_line_item` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_cart_line_item_variant_id` ON `cart_line_item` (`variant_id`);--> statement-breakpoint
CREATE TABLE `cart_line_item_adjustment` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
	`item_id` text NOT NULL,
	`code` text,
	`promotion_id` text,
	`amount` integer NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`description` text,
	`provider_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `cart_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_cart_line_item_adjustment_item_id` ON `cart_line_item_adjustment` (`item_id`);--> statement-breakpoint
CREATE TABLE `cart_line_item_tax_line` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
	`item_id` text NOT NULL,
	`description` text,
	`code` text,
	`rate` real DEFAULT 0 NOT NULL,
	`provider_id` text,
	`tax_rate_id` text,
	`data` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `cart_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_cart_line_item_tax_line_item_id` ON `cart_line_item_tax_line` (`item_id`);--> statement-breakpoint
CREATE TABLE `cart_shipping_method` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`amount` integer NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`shipping_option_id` text,
	`data` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_cart_shipping_method_cart_id` ON `cart_shipping_method` (`cart_id`);--> statement-breakpoint
CREATE INDEX `ix_cart_shipping_method_store_id` ON `cart_shipping_method` (`store_id`);--> statement-breakpoint
CREATE TABLE `cart_shipping_method_adjustment` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
	`shipping_method_id` text NOT NULL,
	`code` text,
	`promotion_id` text,
	`amount` integer NOT NULL,
	`is_tax_inclusive` integer DEFAULT false NOT NULL,
	`description` text,
	`provider_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shipping_method_id`) REFERENCES `cart_shipping_method`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_cart_shipping_method_adjustment_method_id` ON `cart_shipping_method_adjustment` (`shipping_method_id`);--> statement-breakpoint
CREATE TABLE `cart_shipping_method_tax_line` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text NOT NULL,
	`shipping_method_id` text NOT NULL,
	`description` text,
	`code` text,
	`rate` real DEFAULT 0 NOT NULL,
	`provider_id` text,
	`tax_rate_id` text,
	`data` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shipping_method_id`) REFERENCES `cart_shipping_method`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_cart_shipping_method_tax_line_method_id` ON `cart_shipping_method_tax_line` (`shipping_method_id`);