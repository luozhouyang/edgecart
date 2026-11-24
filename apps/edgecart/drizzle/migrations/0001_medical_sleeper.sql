CREATE TABLE `product` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`title` text NOT NULL,
	`handle` text NOT NULL,
	`subtitle` text,
	`description` text,
	`is_giftcard` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`thumbnail` text,
	`weight` real,
	`length` real,
	`height` real,
	`width` real,
	`origin_country` text,
	`hs_code` text,
	`mid_code` text,
	`material` text,
	`discountable` integer DEFAULT true NOT NULL,
	`external_id` text,
	`type_id` text,
	`collection_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`type_id`) REFERENCES `product_type`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`collection_id`) REFERENCES `product_collection`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_store_handle` ON `product` (`store_id`,`handle`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_product_store_id` ON `product` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_product_status` ON `product` (`status`);--> statement-breakpoint
CREATE INDEX `ix_product_collection_id` ON `product` (`collection_id`);--> statement-breakpoint
CREATE INDEX `ix_product_type_id` ON `product` (`type_id`);--> statement-breakpoint
CREATE INDEX `ix_product_deleted_at` ON `product` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `product_category` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`handle` text NOT NULL,
	`mpath` text,
	`is_active` integer DEFAULT true NOT NULL,
	`is_internal` integer DEFAULT false NOT NULL,
	`rank` integer DEFAULT 0 NOT NULL,
	`external_id` text,
	`parent_category_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_category_store_handle` ON `product_category` (`store_id`,`handle`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_product_category_store_id` ON `product_category` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_product_category_parent` ON `product_category` (`parent_category_id`);--> statement-breakpoint
CREATE TABLE `product_category_product` (
	`product_id` text NOT NULL,
	`category_id` text NOT NULL,
	PRIMARY KEY(`product_id`, `category_id`),
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `product_category`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_product_category_product_category_id` ON `product_category_product` (`category_id`);--> statement-breakpoint
CREATE TABLE `product_collection` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`title` text NOT NULL,
	`handle` text NOT NULL,
	`external_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_collection_store_handle` ON `product_collection` (`store_id`,`handle`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_product_collection_store_id` ON `product_collection` (`store_id`);--> statement-breakpoint
CREATE TABLE `product_image` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`product_id` text NOT NULL,
	`url` text NOT NULL,
	`rank` integer DEFAULT 0 NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_product_image_store_id` ON `product_image` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_product_image_product_id` ON `product_image` (`product_id`);--> statement-breakpoint
CREATE TABLE `product_option` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`product_id` text,
	`title` text NOT NULL,
	`is_exclusive` integer DEFAULT false NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_product_option_store_id` ON `product_option` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_product_option_product_id` ON `product_option` (`product_id`);--> statement-breakpoint
CREATE TABLE `product_option_value` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`option_id` text NOT NULL,
	`value` text NOT NULL,
	`rank` integer DEFAULT 0 NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`option_id`) REFERENCES `product_option`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_option_value_option_value` ON `product_option_value` (`option_id`,`value`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_product_option_value_option_id` ON `product_option_value` (`option_id`);--> statement-breakpoint
CREATE INDEX `ix_product_option_value_store_id` ON `product_option_value` (`store_id`);--> statement-breakpoint
CREATE TABLE `product_sales_channel` (
	`product_id` text NOT NULL,
	`sales_channel_id` text NOT NULL,
	PRIMARY KEY(`product_id`, `sales_channel_id`),
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sales_channel_id`) REFERENCES `sales_channel`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_product_sales_channel_sales_channel_id` ON `product_sales_channel` (`sales_channel_id`);--> statement-breakpoint
CREATE TABLE `product_tag` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`value` text NOT NULL,
	`external_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_tag_store_value` ON `product_tag` (`store_id`,`value`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_product_tag_store_id` ON `product_tag` (`store_id`);--> statement-breakpoint
CREATE TABLE `product_tags` (
	`product_id` text NOT NULL,
	`tag_id` text NOT NULL,
	PRIMARY KEY(`product_id`, `tag_id`),
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `product_tag`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_product_tags_tag_id` ON `product_tags` (`tag_id`);--> statement-breakpoint
CREATE TABLE `product_type` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`value` text NOT NULL,
	`external_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_type_store_value` ON `product_type` (`store_id`,`value`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_product_type_store_id` ON `product_type` (`store_id`);--> statement-breakpoint
CREATE TABLE `product_variant` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`product_id` text NOT NULL,
	`title` text NOT NULL,
	`sku` text,
	`barcode` text,
	`ean` text,
	`upc` text,
	`allow_backorder` integer DEFAULT false NOT NULL,
	`manage_inventory` integer DEFAULT true NOT NULL,
	`hs_code` text,
	`origin_country` text,
	`mid_code` text,
	`material` text,
	`weight` real,
	`length` real,
	`height` real,
	`width` real,
	`metadata` text,
	`variant_rank` integer DEFAULT 0 NOT NULL,
	`thumbnail` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_variant_store_sku` ON `product_variant` (`store_id`,`sku`) WHERE deleted_at is null and sku is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_variant_store_barcode` ON `product_variant` (`store_id`,`barcode`) WHERE deleted_at is null and barcode is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_variant_store_ean` ON `product_variant` (`store_id`,`ean`) WHERE deleted_at is null and ean is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_variant_store_upc` ON `product_variant` (`store_id`,`upc`) WHERE deleted_at is null and upc is not null;--> statement-breakpoint
CREATE INDEX `ix_product_variant_store_id` ON `product_variant` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_product_variant_product_id` ON `product_variant` (`product_id`);--> statement-breakpoint
CREATE TABLE `product_variant_option` (
	`variant_id` text NOT NULL,
	`option_value_id` text NOT NULL,
	PRIMARY KEY(`variant_id`, `option_value_id`),
	FOREIGN KEY (`variant_id`) REFERENCES `product_variant`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`option_value_id`) REFERENCES `product_option_value`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_product_variant_option_option_value_id` ON `product_variant_option` (`option_value_id`);