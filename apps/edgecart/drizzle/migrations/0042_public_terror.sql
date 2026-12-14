ALTER TABLE `order_change` ADD `cart_id` text REFERENCES cart(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX `ix_order_change_cart_id` ON `order_change` (`cart_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_change_active_edit` ON `order_change` (`order_id`) WHERE type = 'edit' and status = 'requested';