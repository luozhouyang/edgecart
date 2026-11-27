CREATE TABLE `email_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`order_id` text NOT NULL,
	`template` text NOT NULL,
	`recipient` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`last_attempt_at` integer,
	`sent_at` integer,
	`provider` text,
	`provider_message_id` text,
	`error` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `order`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_email_delivery_store_order_template` ON `email_delivery` (`store_id`,`order_id`,`template`);--> statement-breakpoint
CREATE INDEX `ix_email_delivery_status_next` ON `email_delivery` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `ix_email_delivery_store_status_created` ON `email_delivery` (`store_id`,`status`,`created_at`);