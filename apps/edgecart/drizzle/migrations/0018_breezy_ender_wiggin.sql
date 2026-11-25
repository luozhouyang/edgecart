CREATE INDEX `ix_outbox_event_status_available_at` ON `outbox_event` (`status`,`available_at`);--> statement-breakpoint
CREATE INDEX `ix_outbox_event_store_status_created_at` ON `outbox_event` (`store_id`,`status`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_capture_payment_reference` ON `capture` (`payment_id`,`reference`) WHERE reference is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_payment_session_active` ON `payment_session` (`payment_collection_id`,`provider_id`) WHERE status in ('pending', 'requires_more', 'pending_authorization');--> statement-breakpoint
CREATE UNIQUE INDEX `uq_refund_payment_reference` ON `refund` (`payment_id`,`reference`) WHERE reference is not null;