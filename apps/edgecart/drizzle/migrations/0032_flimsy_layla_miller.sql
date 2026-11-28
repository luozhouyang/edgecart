CREATE INDEX `ix_plugin_audit_created` ON `plugin_audit_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `ix_plugin_invocation_created` ON `plugin_invocation` (`created_at`);