CREATE TABLE `order_change` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`type` text NOT NULL,
	`status` text DEFAULT 'requested' NOT NULL,
	`version` integer NOT NULL,
	`requested_by` text,
	`requested_at` integer,
	`confirmed_by` text,
	`confirmed_at` integer,
	`declined_by` text,
	`declined_at` integer,
	`canceled_by` text,
	`canceled_at` integer,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_change_order_id` ON `order_change` (`order_id`);--> statement-breakpoint
CREATE INDEX `ix_order_change_status` ON `order_change` (`status`);--> statement-breakpoint
CREATE INDEX `ix_order_change_store_id` ON `order_change` (`store_id`);--> statement-breakpoint
CREATE TABLE `order_change_action` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_change_id` text NOT NULL,
	`order_id` text NOT NULL,
	`action` text NOT NULL,
	`reference` text,
	`reference_id` text,
	`amount` integer,
	`details` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_change_id`) REFERENCES `order_change`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_order_change_action_change_id` ON `order_change_action` (`order_change_id`);--> statement-breakpoint
CREATE TABLE `order_claim` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`order_change_id` text,
	`type` text DEFAULT 'refund' NOT NULL,
	`status` text DEFAULT 'requested' NOT NULL,
	`refund_amount` integer DEFAULT 0 NOT NULL,
	`canceled_at` integer,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_change_id`) REFERENCES `order_change`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_order_claim_order_id` ON `order_claim` (`order_id`);--> statement-breakpoint
CREATE TABLE `order_claim_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`claim_id` text NOT NULL,
	`item_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`reason` text,
	`note` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`claim_id`) REFERENCES `order_claim`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `order_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_claim_item` ON `order_claim_item` (`claim_id`,`item_id`);--> statement-breakpoint
CREATE TABLE `order_exchange` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`order_change_id` text,
	`status` text DEFAULT 'requested' NOT NULL,
	`canceled_at` integer,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_change_id`) REFERENCES `order_change`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_order_exchange_order_id` ON `order_exchange` (`order_id`);--> statement-breakpoint
CREATE TABLE `order_exchange_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`exchange_id` text NOT NULL,
	`type` text NOT NULL,
	`item_id` text,
	`variant_id` text,
	`quantity` integer NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`exchange_id`) REFERENCES `order_exchange`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `order_line_item`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_order_exchange_item_exchange_id` ON `order_exchange_item` (`exchange_id`);--> statement-breakpoint
CREATE TABLE `order_return` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`order_change_id` text,
	`status` text DEFAULT 'requested' NOT NULL,
	`refund_amount` integer DEFAULT 0 NOT NULL,
	`received_at` integer,
	`canceled_at` integer,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_change_id`) REFERENCES `order_change`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ix_order_return_order_id` ON `order_return` (`order_id`);--> statement-breakpoint
CREATE INDEX `ix_order_return_status` ON `order_return` (`status`);--> statement-breakpoint
CREATE TABLE `order_return_item` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`return_id` text NOT NULL,
	`item_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`received_quantity` integer DEFAULT 0 NOT NULL,
	`damaged_quantity` integer DEFAULT 0 NOT NULL,
	`reason` text,
	`note` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`return_id`) REFERENCES `order_return`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `order_line_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_order_return_item` ON `order_return_item` (`return_id`,`item_id`);--> statement-breakpoint
CREATE INDEX `ix_order_return_item_return_id` ON `order_return_item` (`return_id`);