DROP INDEX `uq_plugin_marketplace_revocation_seq`;--> statement-breakpoint
DROP INDEX `ix_plugin_marketplace_revocation_lookup`;--> statement-breakpoint
ALTER TABLE `plugin_marketplace_revocation` ADD `epoch` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_marketplace_revocation_seq` ON `plugin_marketplace_revocation` (`store_id`,`marketplace_origin`,`epoch`,`seq`);--> statement-breakpoint
CREATE INDEX `ix_plugin_marketplace_revocation_lookup` ON `plugin_marketplace_revocation` (`store_id`,`marketplace_origin`,`epoch`,`plugin_id`,`version`,`seq`);--> statement-breakpoint
ALTER TABLE `store_marketplace_connection` ADD `revocation_epoch` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_revocation_epoch` integer DEFAULT 0 NOT NULL;