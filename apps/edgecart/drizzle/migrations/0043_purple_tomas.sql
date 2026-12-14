CREATE TABLE `gift_card` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`code_last4` text NOT NULL,
	`code_ciphertext` text,
	`currency_code` text NOT NULL,
	`initial_amount` integer NOT NULL,
	`balance` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`expires_at` integer,
	`customer_id` text,
	`order_id` text,
	`line_item_id` text,
	`sequence` integer,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_id`) REFERENCES `customer`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_gift_card_code` ON `gift_card` (`store_id`,`code_hash`) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_gift_card_purchase_unit` ON `gift_card` (`order_id`,`line_item_id`,`sequence`) WHERE order_id is not null and line_item_id is not null and sequence is not null;--> statement-breakpoint
CREATE INDEX `ix_gift_card_store_status` ON `gift_card` (`store_id`,`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `gift_card_transaction` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`gift_card_id` text NOT NULL,
	`order_id` text,
	`payment_id` text,
	`type` text NOT NULL,
	`amount` integer NOT NULL,
	`balance_after` integer NOT NULL,
	`idempotency_key` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`gift_card_id`) REFERENCES `gift_card`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`payment_id`) REFERENCES `payment`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_gift_card_tx_idem` ON `gift_card_transaction` (`store_id`,`idempotency_key`) WHERE idempotency_key is not null;--> statement-breakpoint
CREATE INDEX `ix_gift_card_tx_card` ON `gift_card_transaction` (`gift_card_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_product_store_thumbnail` ON `product` (`store_id`,`thumbnail`);--> statement-breakpoint
CREATE INDEX `ix_product_image_store_url` ON `product_image` (`store_id`,`url`);--> statement-breakpoint
CREATE INDEX `ix_product_variant_store_thumbnail` ON `product_variant` (`store_id`,`thumbnail`);--> statement-breakpoint
CREATE INDEX `ix_inventory_item_store_thumbnail` ON `inventory_item` (`store_id`,`thumbnail`);

--> statement-breakpoint
CREATE TRIGGER `gift_card_tx_consistency`
AFTER INSERT ON `gift_card_transaction`
BEGIN
  SELECT RAISE(ABORT, 'gift_card_balance_mismatch')
  WHERE new.balance_after != (SELECT balance FROM gift_card WHERE id = new.gift_card_id);
  SELECT RAISE(ABORT, 'gift_card_balance_negative')
  WHERE new.balance_after < 0;
END;
