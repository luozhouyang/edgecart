CREATE TABLE `store_theme` (
	`store_id` text PRIMARY KEY NOT NULL,
	`installation_id` text NOT NULL,
	`previous_installation_id` text,
	`activated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`installation_id`) REFERENCES `theme_installation`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `theme_asset` (
	`id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`path` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`hash` text NOT NULL,
	`r2_key` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `theme_release`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_theme_asset_release_path` ON `theme_asset` (`release_id`,`path`);--> statement-breakpoint
CREATE INDEX `ix_theme_asset_release` ON `theme_asset` (`release_id`);--> statement-breakpoint
CREATE TABLE `theme_consent` (
	`id` text PRIMARY KEY NOT NULL,
	`installation_id` text NOT NULL,
	`release_id` text NOT NULL,
	`capabilities` text NOT NULL,
	`trust_hash` text NOT NULL,
	`accepted_by` text NOT NULL,
	`accepted_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`installation_id`) REFERENCES `theme_installation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`release_id`) REFERENCES `theme_release`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `ix_theme_consent_installation` ON `theme_consent` (`installation_id`);--> statement-breakpoint
CREATE TABLE `theme_installation` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`release_id` text NOT NULL,
	`previous_release_id` text,
	`theme_id` text NOT NULL,
	`version` text NOT NULL,
	`previous_version` text,
	`status` text DEFAULT 'pending_consent' NOT NULL,
	`granted_capabilities` text NOT NULL,
	`trust_hash` text NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`draft_settings` text,
	`template_overrides` text,
	`draft_template_overrides` text,
	`installed_by` text,
	`last_error` text,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`release_id`) REFERENCES `theme_release`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_theme_installation_store_theme` ON `theme_installation` (`store_id`,`theme_id`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `ix_theme_installation_store_status` ON `theme_installation` (`store_id`,`status`);--> statement-breakpoint
CREATE INDEX `ix_theme_installation_release` ON `theme_installation` (`release_id`);--> statement-breakpoint
CREATE TABLE `theme_release` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`theme_id` text NOT NULL,
	`version` text NOT NULL,
	`manifest` text NOT NULL,
	`templates` text NOT NULL,
	`trust_hash` text NOT NULL,
	`manifest_hash` text NOT NULL,
	`bundle_key` text NOT NULL,
	`bundle_hash` text NOT NULL,
	`signature` text,
	`review_status` text DEFAULT 'approved' NOT NULL,
	`published_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`yanked_at` integer,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_theme_release_store_theme_version` ON `theme_release` (`store_id`,`theme_id`,`version`);--> statement-breakpoint
CREATE INDEX `ix_theme_release_store` ON `theme_release` (`store_id`);--> statement-breakpoint
CREATE INDEX `ix_theme_release_theme` ON `theme_release` (`theme_id`);--> statement-breakpoint
CREATE INDEX `ix_theme_release_bundle` ON `theme_release` (`bundle_hash`);