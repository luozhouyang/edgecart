-- Remove localized product search FTS terms before a store row is hard
-- deleted. The FK cascade from store/product_delete removes product_search_doc
-- and product_search_doc_content rows without firing the per-product FTS
-- cleanup for every store-scoped doc, which would leave orphan contentless FTS
-- terms behind.
--
-- BEFORE DELETE still sees the store's document/content rows. The EXISTS guard
-- is required because contentless FTS5 'delete' for a doc whose FTS row is
-- missing corrupts the index; missing FTS rows are simply skipped as the
-- cascade removes their doc/content rows.
CREATE TRIGGER `product_search_localized_before_store_delete`
BEFORE DELETE ON `store`
BEGIN
  INSERT INTO `product_search_localized` (
    `product_search_localized`, `rowid`, `title`, `subtitle`, `description`, `handle`
  )
  SELECT 'delete', d.`id`, c.`title`, c.`subtitle`, c.`description`, c.`handle`
  FROM `product_search_doc` d
  JOIN `product_search_doc_content` c ON c.`rowid` = d.`id`
  WHERE d.`store_id` = old.`id`
    AND EXISTS (
      SELECT 1 FROM `product_search_localized` f WHERE f.`rowid` = d.`id`
    );
END;
