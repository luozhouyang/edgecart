DROP TABLE `plugin_marketplace_release`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_plugin_marketplace_update` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`installation_id` text,
	`current_release_id` text,
	`current_version` text NOT NULL,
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
	FOREIGN KEY (`installation_id`) REFERENCES `plugin_installation`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_plugin_marketplace_update`("id", "store_id", "plugin_id", "installation_id", "current_release_id", "current_version", "available_release_id", "available_version", "channel", "update_kind", "trust_changed", "new_capabilities", "blocked_reason", "status", "discovered_at", "checked_at", "dismissed_at") SELECT "id", "store_id", "plugin_id", "installation_id", "current_release_id", "current_version", "available_release_id", "available_version", "channel", "update_kind", "trust_changed", "new_capabilities", "blocked_reason", "status", "discovered_at", "checked_at", "dismissed_at" FROM `plugin_marketplace_update`;--> statement-breakpoint
DROP TABLE `plugin_marketplace_update`;--> statement-breakpoint
ALTER TABLE `__new_plugin_marketplace_update` RENAME TO `plugin_marketplace_update`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_marketplace_update_store_plugin` ON `plugin_marketplace_update` (`store_id`,`plugin_id`);--> statement-breakpoint
CREATE INDEX `ix_plugin_marketplace_update_store_status` ON `plugin_marketplace_update` (`store_id`,`status`);