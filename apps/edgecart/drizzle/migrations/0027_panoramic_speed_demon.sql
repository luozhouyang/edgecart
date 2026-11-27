CREATE TABLE `plugin_audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`install_id` text,
	`actor_id` text,
	`action` text NOT NULL,
	`capability` text,
	`detail` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_audit_store_created` ON `plugin_audit_log` (`store_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_plugin_audit_install_created` ON `plugin_audit_log` (`install_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `plugin_consent` (
	`id` text PRIMARY KEY NOT NULL,
	`installation_id` text NOT NULL,
	`release_id` text NOT NULL,
	`capabilities` text NOT NULL,
	`trust_hash` text NOT NULL,
	`accepted_by` text NOT NULL,
	`accepted_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`installation_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`release_id`) REFERENCES `plugin_release`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_consent_installation` ON `plugin_consent` (`installation_id`);--> statement-breakpoint
CREATE TABLE `plugin_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`installation_id` text NOT NULL,
	`event_id` text NOT NULL,
	`event_type` text NOT NULL,
	`event` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`last_attempt_at` integer,
	`delivered_at` integer,
	`error` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`installation_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_delivery_installation_event` ON `plugin_delivery` (`installation_id`,`event_id`);--> statement-breakpoint
CREATE INDEX `ix_plugin_delivery_status_next` ON `plugin_delivery` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `ix_plugin_delivery_store_status_created` ON `plugin_delivery` (`store_id`,`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `plugin_document` (
	`install_id` text NOT NULL,
	`store_id` text NOT NULL,
	`collection` text NOT NULL,
	`doc_id` text NOT NULL,
	`data` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`install_id`, `collection`, `doc_id`),
	FOREIGN KEY (`install_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_document_store` ON `plugin_document` (`store_id`);--> statement-breakpoint
CREATE TABLE `plugin_document_index` (
	`id` text PRIMARY KEY NOT NULL,
	`install_id` text NOT NULL,
	`collection` text NOT NULL,
	`field` text NOT NULL,
	`value_text` text,
	`value_num` integer,
	`doc_id` text NOT NULL,
	FOREIGN KEY (`install_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_document_index_lookup` ON `plugin_document_index` (`install_id`,`collection`,`field`,`value_text`);--> statement-breakpoint
CREATE INDEX `ix_plugin_document_index_num` ON `plugin_document_index` (`install_id`,`collection`,`field`,`value_num`);--> statement-breakpoint
CREATE TABLE `plugin_installation` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`release_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`version` text NOT NULL,
	`status` text DEFAULT 'pending_consent' NOT NULL,
	`granted_capabilities` text NOT NULL,
	`trust_hash` text NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`installed_by` text,
	`last_error` text,
	`disabled_at` integer,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`release_id`) REFERENCES `plugin_release`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_installation_store_plugin` ON `plugin_installation` (`store_id`,`plugin_id`);--> statement-breakpoint
CREATE INDEX `ix_plugin_installation_store_status` ON `plugin_installation` (`store_id`,`status`);--> statement-breakpoint
CREATE INDEX `ix_plugin_installation_release` ON `plugin_installation` (`release_id`);--> statement-breakpoint
CREATE TABLE `plugin_invocation` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text,
	`store_id` text NOT NULL,
	`install_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`plugin_version` text NOT NULL,
	`hook` text NOT NULL,
	`status` text NOT NULL,
	`duration_ms` integer,
	`cpu_ms` integer,
	`sub_requests` integer,
	`error_code` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_invocation_store_created` ON `plugin_invocation` (`store_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_plugin_invocation_install_created` ON `plugin_invocation` (`install_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_plugin_invocation_hook` ON `plugin_invocation` (`hook`);--> statement-breakpoint
CREATE TABLE `plugin_kv` (
	`install_id` text NOT NULL,
	`store_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`install_id`, `key`),
	FOREIGN KEY (`install_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ix_plugin_kv_store` ON `plugin_kv` (`store_id`);--> statement-breakpoint
CREATE TABLE `plugin_release` (
	`id` text PRIMARY KEY NOT NULL,
	`plugin_id` text NOT NULL,
	`version` text NOT NULL,
	`manifest` text NOT NULL,
	`trust_hash` text NOT NULL,
	`bundle_key` text NOT NULL,
	`bundle_hash` text NOT NULL,
	`signature` text,
	`published_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`yanked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_release_plugin_version` ON `plugin_release` (`plugin_id`,`version`);--> statement-breakpoint
CREATE INDEX `ix_plugin_release_plugin` ON `plugin_release` (`plugin_id`);--> statement-breakpoint
CREATE INDEX `ix_plugin_release_trust` ON `plugin_release` (`trust_hash`);