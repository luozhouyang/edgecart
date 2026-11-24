CREATE TABLE `inventory_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`sku` text,
	`origin_country` text,
	`hs_code` text,
	`mid_code` text,
	`material` text,
	`unit_of_measure` text,
	`weight` real,
	`length` real,
	`height` real,
	`width` real,
	`requires_shipping` integer DEFAULT true NOT NULL,
	`description` text,
	`title` text,
	`thumbnail` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_inventory_item_store_sku` ON `inventory_item` (`store_id`,`sku`) WHERE deleted_at is null and sku is not null;--> statement-breakpoint
CREATE INDEX `ix_inventory_item_store_id` ON `inventory_item` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_inventory_item_deleted_at` ON `inventory_item` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `inventory_level` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`inventory_item_id` text NOT NULL,
	`location_id` text NOT NULL,
	`stocked_quantity` integer DEFAULT 0 NOT NULL,
	`reserved_quantity` integer DEFAULT 0 NOT NULL,
	`incoming_quantity` integer DEFAULT 0 NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inventory_item_id`) REFERENCES `inventory_item`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `stock_location`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_inventory_level_item_location` ON `inventory_level` (`inventory_item_id`,`location_id`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_inventory_level_store_id` ON `inventory_level` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_inventory_level_location_id` ON `inventory_level` (`location_id`);--> statement-breakpoint
CREATE TABLE `product_variant_inventory_item` (
	`variant_id` text NOT NULL,
	`inventory_item_id` text NOT NULL,
	`required_quantity` integer DEFAULT 1 NOT NULL,
	PRIMARY KEY(`variant_id`, `inventory_item_id`),
	FOREIGN KEY (`variant_id`) REFERENCES `product_variant`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inventory_item_id`) REFERENCES `inventory_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_product_variant_inventory_item_item_id` ON `product_variant_inventory_item` (`inventory_item_id`);--> statement-breakpoint
CREATE TABLE `reservation_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`inventory_item_id` text NOT NULL,
	`line_item_id` text,
	`location_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`allow_backorder` integer DEFAULT false NOT NULL,
	`raw_quantity` text,
	`external_id` text,
	`description` text,
	`created_by` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inventory_item_id`) REFERENCES `inventory_item`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `stock_location`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_reservation_item_store_id` ON `reservation_item` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_reservation_item_item_location` ON `reservation_item` (`inventory_item_id`,`location_id`);--> statement-breakpoint
CREATE INDEX `ix_reservation_item_line_item_id` ON `reservation_item` (`line_item_id`);--> statement-breakpoint
CREATE INDEX `ix_reservation_item_deleted_at` ON `reservation_item` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `stock_location` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`name` text NOT NULL,
	`address_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`address_id`) REFERENCES `stock_location_address`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_stock_location_store_id` ON `stock_location` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_stock_location_deleted_at` ON `stock_location` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `stock_location_address` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`company` text,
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
CREATE INDEX `ix_stock_location_address_store_id` ON `stock_location_address` (`store_id`);

--> statement-breakpoint
CREATE TRIGGER `trg_reservation_item_check_stock`
BEFORE INSERT ON `reservation_item`
WHEN NEW.`deleted_at` IS NULL AND NEW.`allow_backorder` = 0
BEGIN
  SELECT RAISE(ABORT, 'insufficient_stock')
  WHERE COALESCE((
    SELECT `stocked_quantity` - `reserved_quantity`
    FROM `inventory_level`
    WHERE `inventory_item_id` = NEW.`inventory_item_id`
      AND `location_id` = NEW.`location_id`
      AND `deleted_at` IS NULL
    LIMIT 1
  ), -1) < NEW.`quantity`;
END;
--> statement-breakpoint
CREATE TRIGGER `trg_reservation_item_after_insert`
AFTER INSERT ON `reservation_item`
WHEN NEW.`deleted_at` IS NULL
BEGIN
  UPDATE `inventory_level`
  SET `reserved_quantity` = `reserved_quantity` + NEW.`quantity`
  WHERE `inventory_item_id` = NEW.`inventory_item_id`
    AND `location_id` = NEW.`location_id`
    AND `deleted_at` IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `trg_reservation_item_after_soft_delete`
AFTER UPDATE OF `deleted_at` ON `reservation_item`
WHEN OLD.`deleted_at` IS NULL AND NEW.`deleted_at` IS NOT NULL
BEGIN
  UPDATE `inventory_level`
  SET `reserved_quantity` = MAX(0, `reserved_quantity` - OLD.`quantity`)
  WHERE `inventory_item_id` = OLD.`inventory_item_id`
    AND `location_id` = OLD.`location_id`
    AND `deleted_at` IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `trg_reservation_item_after_delete`
AFTER DELETE ON `reservation_item`
WHEN OLD.`deleted_at` IS NULL
BEGIN
  UPDATE `inventory_level`
  SET `reserved_quantity` = MAX(0, `reserved_quantity` - OLD.`quantity`)
  WHERE `inventory_item_id` = OLD.`inventory_item_id`
    AND `location_id` = OLD.`location_id`
    AND `deleted_at` IS NULL;
END;
