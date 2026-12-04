CREATE TABLE `plugin_marketplace_release` (
	`id` text PRIMARY KEY NOT NULL,
	`marketplace_origin` text NOT NULL,
	`remote_release_id` text NOT NULL,
	`remote_listing_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`version` text NOT NULL,
	`channel` text NOT NULL,
	`manifest` text NOT NULL,
	`manifest_hash` text NOT NULL,
	`trust_hash` text NOT NULL,
	`bundle_hash` text NOT NULL,
	`bundle_size` integer NOT NULL,
	`publisher` text NOT NULL,
	`publisher_signature` text NOT NULL,
	`attestation` text NOT NULL,
	`release_status` text NOT NULL,
	`published_at` integer,
	`fetched_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_marketplace_release_remote` ON `plugin_marketplace_release` (`marketplace_origin`,`remote_release_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_marketplace_release_version` ON `plugin_marketplace_release` (`marketplace_origin`,`plugin_id`,`version`);--> statement-breakpoint
CREATE INDEX `ix_plugin_marketplace_release_plugin` ON `plugin_marketplace_release` (`marketplace_origin`,`plugin_id`);--> statement-breakpoint
CREATE TABLE `plugin_marketplace_revocation` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`marketplace_origin` text NOT NULL,
	`seq` integer NOT NULL,
	`remote_release_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`version` text NOT NULL,
	`action` text NOT NULL,
	`reason_code` text,
	`reason` text,
	`effective_at` integer,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`applied_at` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_marketplace_revocation_seq` ON `plugin_marketplace_revocation` (`store_id`,`marketplace_origin`,`seq`);--> statement-breakpoint
CREATE INDEX `ix_plugin_marketplace_revocation_status` ON `plugin_marketplace_revocation` (`store_id`,`status`);--> statement-breakpoint
CREATE TABLE `plugin_marketplace_update` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`installation_id` text,
	`current_release_id` text,
	`current_version` text NOT NULL,
	`available_cache_id` text,
	`available_release_id` text,
	`available_version` text,
	`channel` text DEFAULT 'stable' NOT NULL,
	`update_kind` text DEFAULT 'upgrade' NOT NULL,
	`trust_changed` integer DEFAULT false NOT NULL,
	`new_capabilities` text DEFAULT '[]' NOT NULL,
	`blocked_reason` text,
	`status` text DEFAULT 'available' NOT NULL,
	`discovered_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`checked_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`dismissed_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`installation_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`available_cache_id`) REFERENCES `plugin_marketplace_release`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_marketplace_update_store_plugin` ON `plugin_marketplace_update` (`store_id`,`plugin_id`);--> statement-breakpoint
CREATE INDEX `ix_plugin_marketplace_update_store_status` ON `plugin_marketplace_update` (`store_id`,`status`);--> statement-breakpoint
CREATE TABLE `store_marketplace_connect_attempt` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`marketplace_origin` text NOT NULL,
	`device_code_cipher` text NOT NULL,
	`user_code` text NOT NULL,
	`verification_uri` text NOT NULL,
	`interval_seconds` integer DEFAULT 5 NOT NULL,
	`expires_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_store_marketplace_attempt_store_status` ON `store_marketplace_connect_attempt` (`store_id`,`status`,`expires_at`);--> statement-breakpoint
CREATE TABLE `store_marketplace_connection` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`marketplace_origin` text NOT NULL,
	`remote_connection_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`scopes` text DEFAULT '[]' NOT NULL,
	`access_token_cipher` text,
	`refresh_token_cipher` text,
	`access_expires_at` integer,
	`refresh_expires_at` integer,
	`refresh_lock_until` integer,
	`revocation_cursor` integer DEFAULT 0 NOT NULL,
	`telemetry_enabled` integer DEFAULT false NOT NULL,
	`sync_interval_minutes` integer DEFAULT 15 NOT NULL,
	`last_sync_at` integer,
	`next_sync_at` integer,
	`last_error` text,
	`connected_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_store_marketplace_connection_store` ON `store_marketplace_connection` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_store_marketplace_connection_sync` ON `store_marketplace_connection` (`status`,`next_sync_at`);--> statement-breakpoint
ALTER TABLE `plugin_installation` ADD `channel` text DEFAULT 'stable' NOT NULL;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `manifest_hash` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `source` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_origin` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_release_id` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_listing_id` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_publisher_id` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_publisher_namespace` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_attestation` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_attestation_kid` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_attestation_signature` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_published_at` integer;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_revoked_at` integer;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `marketplace_revocation_seq` integer;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `yank_source` text;--> statement-breakpoint
ALTER TABLE `plugin_release` ADD `yank_reason` text;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_release_marketplace_remote` ON `plugin_release` (`marketplace_origin`,`marketplace_release_id`);--> statement-breakpoint
CREATE INDEX `ix_plugin_release_source` ON `plugin_release` (`source`);