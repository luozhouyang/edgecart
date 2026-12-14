CREATE TABLE `storefront_rate_limit` (
	`store_id` text NOT NULL,
	`bucket` text NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`store_id`, `bucket`),
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_storefront_rate_limit_window` ON `storefront_rate_limit` (`store_id`,`window_start`);