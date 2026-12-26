CREATE TABLE `commerce_rule_set` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`kind` text NOT NULL,
	`version` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`rules` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_commerce_rule_set_store_kind_version` ON `commerce_rule_set` (`store_id`,`kind`,`version`);--> statement-breakpoint
CREATE INDEX `ix_commerce_rule_set_store_kind_status` ON `commerce_rule_set` (`store_id`,`kind`,`status`);--> statement-breakpoint
DROP TABLE `merchant_rule_set`;