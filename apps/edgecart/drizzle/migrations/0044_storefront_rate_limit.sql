CREATE TABLE `storefront_rate_limit` (
	`bucket` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX `ix_storefront_rate_limit_window` ON `storefront_rate_limit` (`window_start`);
