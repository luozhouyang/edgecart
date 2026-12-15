-- Drop the legacy product_search FTS index and its product triggers.
-- All production search reads and writes use the v2 document tables
-- (product_search_doc, product_search_doc_content and
-- product_search_localized), so the one-release compatibility window is over.
DROP TRIGGER IF EXISTS `product_search_after_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `product_search_after_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `product_search_after_delete`;
--> statement-breakpoint
DROP TABLE IF EXISTS `product_search`;
