CREATE TABLE `capture` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`payment_id` text NOT NULL,
	`amount` integer NOT NULL,
	`reference` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_id`) REFERENCES `payment`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_capture_payment_id` ON `capture` (`payment_id`);--> statement-breakpoint
CREATE TABLE `payment` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`payment_collection_id` text NOT NULL,
	`payment_session_id` text,
	`amount` integer NOT NULL,
	`currency_code` text NOT NULL,
	`provider_id` text NOT NULL,
	`data` text,
	`metadata` text,
	`captured_at` integer,
	`canceled_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_collection_id`) REFERENCES `payment_collection`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_session_id`) REFERENCES `payment_session`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_payment_collection_id` ON `payment` (`payment_collection_id`);--> statement-breakpoint
CREATE TABLE `payment_collection` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`cart_id` text,
	`order_id` text,
	`currency_code` text NOT NULL,
	`amount` integer NOT NULL,
	`authorized_amount` integer DEFAULT 0 NOT NULL,
	`captured_amount` integer DEFAULT 0 NOT NULL,
	`refunded_amount` integer DEFAULT 0 NOT NULL,
	`completed_at` integer,
	`status` text DEFAULT 'not_paid' NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cart_id`) REFERENCES `cart`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_payment_collection_store_cart` ON `payment_collection` (`store_id`,`cart_id`) WHERE cart_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_payment_collection_store_order` ON `payment_collection` (`store_id`,`order_id`) WHERE order_id is not null;--> statement-breakpoint
CREATE INDEX `ix_payment_collection_store_id` ON `payment_collection` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_payment_collection_status` ON `payment_collection` (`status`);--> statement-breakpoint
CREATE TABLE `payment_session` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`payment_collection_id` text NOT NULL,
	`currency_code` text NOT NULL,
	`amount` integer NOT NULL,
	`provider_id` text NOT NULL,
	`data` text,
	`context` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`authorized_at` integer,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_collection_id`) REFERENCES `payment_collection`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`currency_code`) REFERENCES `currency`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_payment_session_collection_id` ON `payment_session` (`payment_collection_id`);--> statement-breakpoint
CREATE INDEX `ix_payment_session_status` ON `payment_session` (`status`);--> statement-breakpoint
CREATE TABLE `payment_webhook_event` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`event_id` text NOT NULL,
	`type` text,
	`payload` text,
	`processed_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_payment_webhook_event_provider_event` ON `payment_webhook_event` (`provider_id`,`event_id`);--> statement-breakpoint
CREATE TABLE `refund` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`payment_id` text NOT NULL,
	`amount` integer NOT NULL,
	`reference` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_id`) REFERENCES `payment`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_refund_payment_id` ON `refund` (`payment_id`);