PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_tax_rate` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`tax_region_id` text NOT NULL,
	`rate` real NOT NULL,
	`code` text,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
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
INSERT INTO `__new_tax_rate`("id", "store_id", "tax_region_id", "rate", "code", "name", "is_default", "is_combinable", "created_by", "metadata", "created_at", "updated_at", "deleted_at") SELECT "id", "store_id", "tax_region_id", "rate", "code", "name", "is_default", "is_combinable", "created_by", "metadata", "created_at", "updated_at", "deleted_at" FROM `tax_rate`;--> statement-breakpoint
DROP TABLE `tax_rate`;--> statement-breakpoint
ALTER TABLE `__new_tax_rate` RENAME TO `tax_rate`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_tax_rate_region_code` ON `tax_rate` (`tax_region_id`,`code`) WHERE deleted_at is null and code is not null;--> statement-breakpoint
CREATE INDEX `ix_tax_rate_store_id` ON `tax_rate` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_tax_rate_region_id` ON `tax_rate` (`tax_region_id`);--> statement-breakpoint
ALTER TABLE `order` ADD `guest_token` text;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_store_guest_token` ON `order` (`store_id`,`guest_token`) WHERE guest_token is not null;--> statement-breakpoint
CREATE INDEX `ix_order_store_created` ON `order` (`store_id`,`deleted_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_order_store_status_created` ON `order` (`store_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_order_store_customer_created` ON `order` (`store_id`,`customer_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `order_claim` ADD `received_at` integer;--> statement-breakpoint
ALTER TABLE `order_claim` ADD `refunded_at` integer;--> statement-breakpoint
ALTER TABLE `order_claim_item` ADD `received_quantity` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `order_claim_item` ADD `damaged_quantity` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `order_exchange` ADD `refund_amount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `order_exchange` ADD `received_at` integer;--> statement-breakpoint
ALTER TABLE `order_exchange` ADD `refunded_at` integer;--> statement-breakpoint
ALTER TABLE `order_exchange_item` ADD `received_quantity` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `order_exchange_item` ADD `damaged_quantity` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `order_return` ADD `refunded_at` integer;--> statement-breakpoint
CREATE INDEX `ix_audit_log_store_created` ON `audit_log` (`store_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_outbox_event_store_status_available` ON `outbox_event` (`store_id`,`status`,`available_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_payment_session_id` ON `payment` (`payment_session_id`);

--> statement-breakpoint
CREATE TRIGGER `trg_payment_check_collection_amount`
BEFORE INSERT ON `payment`
WHEN NEW.`canceled_at` IS NULL
BEGIN
  SELECT RAISE(ABORT, 'payment_amount_exceeded')
  WHERE COALESCE((
    SELECT SUM(`amount`) FROM `payment`
    WHERE `payment_collection_id` = NEW.`payment_collection_id`
      AND `canceled_at` IS NULL
  ), 0) + NEW.`amount` > COALESCE((
    SELECT `amount` FROM `payment_collection` WHERE `id` = NEW.`payment_collection_id`
  ), 0);
END;
--> statement-breakpoint
CREATE TRIGGER `trg_capture_check_payment_amount`
BEFORE INSERT ON `capture`
BEGIN
  SELECT RAISE(ABORT, 'payment_amount_exceeded')
  WHERE COALESCE((
    SELECT SUM(`amount`) FROM `capture` WHERE `payment_id` = NEW.`payment_id`
  ), 0) + NEW.`amount` > COALESCE((
    SELECT `amount` FROM `payment`
    WHERE `id` = NEW.`payment_id` AND `canceled_at` IS NULL
  ), 0);
END;
--> statement-breakpoint
CREATE TRIGGER `trg_refund_check_capture_amount`
BEFORE INSERT ON `refund`
BEGIN
  SELECT RAISE(ABORT, 'payment_amount_exceeded')
  WHERE COALESCE((
    SELECT SUM(`amount`) FROM `refund` WHERE `payment_id` = NEW.`payment_id`
  ), 0) + NEW.`amount` > COALESCE((
    SELECT SUM(`amount`) FROM `capture` WHERE `payment_id` = NEW.`payment_id`
  ), 0);
END;
--> statement-breakpoint
CREATE TRIGGER `trg_payment_collection_counters_guard`
BEFORE UPDATE ON `payment_collection`
WHEN NEW.`authorized_amount` < 0
  OR NEW.`captured_amount` < 0
  OR NEW.`refunded_amount` < 0
  OR NEW.`amount` < 0
  OR NEW.`captured_amount` > NEW.`authorized_amount`
  OR NEW.`refunded_amount` > NEW.`captured_amount`
  OR NEW.`authorized_amount` > NEW.`amount` + COALESCE((
    SELECT SUM(`amount`) FROM `payment`
    WHERE `payment_collection_id` = NEW.`id` AND `canceled_at` IS NOT NULL
  ), 0)
BEGIN
  SELECT RAISE(ABORT, 'payment_amount_exceeded');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_order_item_quantity_caps`
BEFORE UPDATE ON `order_item`
WHEN NEW.`fulfilled_quantity` < 0 OR NEW.`fulfilled_quantity` > NEW.`quantity`
  OR NEW.`shipped_quantity` < 0 OR NEW.`shipped_quantity` > NEW.`quantity`
  OR NEW.`delivered_quantity` < 0 OR NEW.`delivered_quantity` > NEW.`quantity`
  OR NEW.`return_requested_quantity` < 0
  OR NEW.`return_requested_quantity` > NEW.`quantity`
  OR NEW.`return_received_quantity` < 0
  OR NEW.`return_received_quantity` > NEW.`return_requested_quantity`
  OR NEW.`return_received_quantity` > NEW.`quantity`
BEGIN
  SELECT RAISE(ABORT, 'quantity_exceeded');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_fulfillment_shipped_guard`
BEFORE UPDATE OF `shipped_at` ON `fulfillment`
WHEN NEW.`shipped_at` IS NOT NULL AND OLD.`canceled_at` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_fulfillment_state');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_fulfillment_delivered_guard`
BEFORE UPDATE OF `delivered_at` ON `fulfillment`
WHEN NEW.`delivered_at` IS NOT NULL
  AND (OLD.`canceled_at` IS NOT NULL OR NEW.`shipped_at` IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'invalid_fulfillment_state');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_fulfillment_cancel_guard`
BEFORE UPDATE OF `canceled_at` ON `fulfillment`
WHEN NEW.`canceled_at` IS NOT NULL
  AND (OLD.`shipped_at` IS NOT NULL OR OLD.`delivered_at` IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'invalid_fulfillment_state');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_order_return_item_receipt_caps`
BEFORE UPDATE ON `order_return_item`
WHEN NEW.`received_quantity` < 0 OR NEW.`received_quantity` > NEW.`quantity`
  OR NEW.`damaged_quantity` < 0 OR NEW.`damaged_quantity` > NEW.`received_quantity`
BEGIN
  SELECT RAISE(ABORT, 'invalid_return_state');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_order_return_cancel_guard`
BEFORE UPDATE OF `canceled_at` ON `order_return`
WHEN NEW.`canceled_at` IS NOT NULL
  AND (OLD.`status` = 'received' OR COALESCE((
    SELECT SUM(`received_quantity`) FROM `order_return_item`
    WHERE `return_id` = NEW.`id`
  ), 0) > 0)
BEGIN
  SELECT RAISE(ABORT, 'invalid_return_state');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_order_claim_item_receipt_caps`
BEFORE UPDATE ON `order_claim_item`
WHEN NEW.`received_quantity` < 0 OR NEW.`received_quantity` > NEW.`quantity`
  OR NEW.`damaged_quantity` < 0 OR NEW.`damaged_quantity` > NEW.`received_quantity`
BEGIN
  SELECT RAISE(ABORT, 'invalid_return_state');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_order_exchange_item_receipt_caps`
BEFORE UPDATE ON `order_exchange_item`
WHEN NEW.`received_quantity` < 0 OR NEW.`received_quantity` > NEW.`quantity`
  OR NEW.`damaged_quantity` < 0 OR NEW.`damaged_quantity` > NEW.`received_quantity`
BEGIN
  SELECT RAISE(ABORT, 'invalid_return_state');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_promotion_usage_limit`
BEFORE UPDATE OF `used` ON `promotion`
WHEN NEW.`used` < 0 OR (NEW.`limit` IS NOT NULL AND NEW.`used` > NEW.`limit`)
BEGIN
  SELECT RAISE(ABORT, 'promotion_usage_limit');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_campaign_budget_limit`
BEFORE UPDATE OF `budget_used` ON `campaign`
WHEN NEW.`budget_used` < 0
  OR (NEW.`budget_limit` IS NOT NULL AND NEW.`budget_used` > NEW.`budget_limit`)
BEGIN
  SELECT RAISE(ABORT, 'promotion_usage_limit');
END;