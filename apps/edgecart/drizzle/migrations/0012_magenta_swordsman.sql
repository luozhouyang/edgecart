CREATE TABLE `translation` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`locale` text NOT NULL,
	`field` text NOT NULL,
	`value` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_translation_entity_locale_field` ON `translation` (`store_id`,`entity_type`,`entity_id`,`locale`,`field`);--> statement-breakpoint
CREATE INDEX `ix_translation_entity` ON `translation` (`store_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `ix_translation_locale` ON `translation` (`store_id`,`locale`);