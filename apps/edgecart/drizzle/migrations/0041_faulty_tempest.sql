ALTER TABLE `upload_object` ADD `url` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE `upload_object`
SET `url` = '/api/uploads/' || `store_id` || '/' || substr(`r2_key`, length('stores/' || `store_id` || '/') + 1)
WHERE `url` = ''
  AND `r2_key` LIKE 'stores/' || `store_id` || '/%';
