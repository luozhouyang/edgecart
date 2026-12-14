CREATE TABLE `upload_object` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`r2_key` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_upload_object_key` ON `upload_object` (`store_id`,`r2_key`);--> statement-breakpoint
CREATE INDEX `ix_upload_object_created` ON `upload_object` (`store_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_upload_object_deleted` ON `upload_object` (`store_id`,`deleted_at`);--> statement-breakpoint
ALTER TABLE `store_locale` ADD `is_default` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_locale_default` ON `store_locale` (`store_id`) WHERE is_default = 1;--> statement-breakpoint
UPDATE `store_locale` SET `is_default` = 1
WHERE `is_default` = 0
  AND NOT EXISTS (
    SELECT 1 FROM `store_locale` d
    WHERE d.`store_id` = `store_locale`.`store_id`
      AND d.`is_default` = 1
  )
  AND `id` = (
    SELECT l.`id` FROM `store_locale` l
    WHERE l.`store_id` = `store_locale`.`store_id`
    ORDER BY l.`created_at` ASC, l.`id` ASC LIMIT 1
  );
