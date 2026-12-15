-- Localized product search documents (Phase 5).
--
-- Adds product_search_doc, product_search_doc_content and the contentless
-- FTS5 table product_search_localized, backfills a base document
-- (locale = '') for every existing product, and extends product triggers to
-- keep base documents and FTS rows in sync. The existing product_search
-- table and its triggers remain untouched for one release.
CREATE TABLE `product_search_doc` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`store_id` text NOT NULL,
	`product_id` text NOT NULL,
	`locale` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_search_doc_store_product_locale` ON `product_search_doc` (`store_id`,`product_id`,`locale`);--> statement-breakpoint
CREATE INDEX `ix_product_search_doc_store_locale` ON `product_search_doc` (`store_id`,`locale`);--> statement-breakpoint
CREATE TABLE `product_search_doc_content` (
	`rowid` integer PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`subtitle` text NOT NULL,
	`description` text NOT NULL,
	`handle` text NOT NULL,
	FOREIGN KEY (`rowid`) REFERENCES `product_search_doc`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `product_search_localized` USING fts5(
  `title`,
  `subtitle`,
  `description`,
  `handle`,
  content = '',
  tokenize = 'porter unicode61'
);
--> statement-breakpoint

-- Backfill base documents for existing products. Store scoped and
-- idempotent-ish: docs/content use INSERT OR IGNORE and FTS rows are only
-- inserted when the rowid is not already indexed.
INSERT OR IGNORE INTO `product_search_doc` (`store_id`, `product_id`, `locale`)
SELECT `store_id`, `id`, ''
FROM `product`;
--> statement-breakpoint
INSERT OR IGNORE INTO `product_search_doc_content` (`rowid`, `title`, `subtitle`, `description`, `handle`)
SELECT d.`id`, p.`title`, coalesce(p.`subtitle`, ''), coalesce(p.`description`, ''), p.`handle`
FROM `product_search_doc` d
JOIN `product` p ON p.`id` = d.`product_id` AND p.`store_id` = d.`store_id`
WHERE d.`locale` = '';
--> statement-breakpoint
INSERT INTO `product_search_localized` (`rowid`, `title`, `subtitle`, `description`, `handle`)
SELECT c.`rowid`, c.`title`, c.`subtitle`, c.`description`, c.`handle`
FROM `product_search_doc_content` c
JOIN `product_search_doc` d ON d.`id` = c.`rowid`
WHERE d.`locale` = ''
  AND NOT EXISTS (
    SELECT 1 FROM `product_search_localized` f WHERE f.`rowid` = c.`rowid`
  );
--> statement-breakpoint

CREATE TRIGGER `product_search_localized_after_insert`
AFTER INSERT ON `product`
BEGIN
  -- Defensive: remove any stale base FTS terms only when the FTS row exists;
  -- contentless FTS5 'delete' for a missing rowid corrupts the index.
  INSERT INTO `product_search_localized` (
    `product_search_localized`, `rowid`, `title`, `subtitle`, `description`, `handle`
  )
  SELECT 'delete', d.`id`, c.`title`, c.`subtitle`, c.`description`, c.`handle`
  FROM `product_search_doc` d
  JOIN `product_search_doc_content` c ON c.`rowid` = d.`id`
  WHERE d.`store_id` = new.`store_id`
    AND d.`product_id` = new.`id`
    AND d.`locale` = ''
    AND EXISTS (
      SELECT 1 FROM `product_search_localized` f WHERE f.`rowid` = d.`id`
    );

  -- A doc with an orphan FTS row but no stored content cannot issue a valid
  -- FTS5 delete; retire it so a fresh doc id is allocated below and the old
  -- FTS row can never join back to a live document.
  DELETE FROM `product_search_doc`
  WHERE `store_id` = new.`store_id`
    AND `product_id` = new.`id`
    AND `locale` = ''
    AND NOT EXISTS (
      SELECT 1 FROM `product_search_doc_content` c
      WHERE c.`rowid` = `product_search_doc`.`id`
    )
    AND EXISTS (
      SELECT 1 FROM `product_search_localized` f
      WHERE f.`rowid` = `product_search_doc`.`id`
    );

  INSERT OR IGNORE INTO `product_search_doc` (`store_id`, `product_id`, `locale`)
  VALUES (new.`store_id`, new.`id`, '');

  UPDATE `product_search_doc_content`
  SET `title` = new.`title`,
      `subtitle` = coalesce(new.`subtitle`, ''),
      `description` = coalesce(new.`description`, ''),
      `handle` = new.`handle`
  WHERE `rowid` IN (
    SELECT `id` FROM `product_search_doc`
    WHERE `store_id` = new.`store_id`
      AND `product_id` = new.`id`
      AND `locale` = ''
  );

  INSERT INTO `product_search_doc_content` (`rowid`, `title`, `subtitle`, `description`, `handle`)
  SELECT d.`id`, new.`title`, coalesce(new.`subtitle`, ''), coalesce(new.`description`, ''), new.`handle`
  FROM `product_search_doc` d
  WHERE d.`store_id` = new.`store_id`
    AND d.`product_id` = new.`id`
    AND d.`locale` = ''
    AND NOT EXISTS (
      SELECT 1 FROM `product_search_doc_content` c WHERE c.`rowid` = d.`id`
    );

  INSERT INTO `product_search_localized` (`rowid`, `title`, `subtitle`, `description`, `handle`)
  SELECT d.`id`, c.`title`, c.`subtitle`, c.`description`, c.`handle`
  FROM `product_search_doc` d
  JOIN `product_search_doc_content` c ON c.`rowid` = d.`id`
  WHERE d.`store_id` = new.`store_id`
    AND d.`product_id` = new.`id`
    AND d.`locale` = '';
END;
--> statement-breakpoint

CREATE TRIGGER `product_search_localized_after_update`
AFTER UPDATE ON `product`
BEGIN
  -- Remove old FTS terms for every doc of this product (base and locales)
  -- using the stored indexed values.
  INSERT INTO `product_search_localized` (
    `product_search_localized`, `rowid`, `title`, `subtitle`, `description`, `handle`
  )
  SELECT 'delete', d.`id`, c.`title`, c.`subtitle`, c.`description`, c.`handle`
  FROM `product_search_doc` d
  JOIN `product_search_doc_content` c ON c.`rowid` = d.`id`
  WHERE d.`store_id` = old.`store_id`
    AND d.`product_id` = old.`id`
    AND EXISTS (
      SELECT 1 FROM `product_search_localized` f WHERE f.`rowid` = d.`id`
    );

  -- A base doc with an orphan FTS row but no stored content cannot issue a
  -- valid FTS5 delete; retire it before recreating so AUTOINCREMENT assigns
  -- a fresh doc id and the old terms stay unjoinable.
  DELETE FROM `product_search_doc`
  WHERE `store_id` = old.`store_id`
    AND `product_id` = old.`id`
    AND `locale` = ''
    AND NOT EXISTS (
      SELECT 1 FROM `product_search_doc_content` c
      WHERE c.`rowid` = `product_search_doc`.`id`
    )
    AND EXISTS (
      SELECT 1 FROM `product_search_localized` f
      WHERE f.`rowid` = `product_search_doc`.`id`
    );

  -- Follow id/store changes defensively, then make sure the base doc exists.
  UPDATE `product_search_doc`
  SET `store_id` = new.`store_id`, `product_id` = new.`id`
  WHERE `store_id` = old.`store_id`
    AND `product_id` = old.`id`
    AND (`store_id` <> new.`store_id` OR `product_id` <> new.`id`);

  INSERT OR IGNORE INTO `product_search_doc` (`store_id`, `product_id`, `locale`)
  VALUES (new.`store_id`, new.`id`, '');

  UPDATE `product_search_doc_content`
  SET `title` = new.`title`,
      `subtitle` = coalesce(new.`subtitle`, ''),
      `description` = coalesce(new.`description`, ''),
      `handle` = new.`handle`
  WHERE `rowid` IN (
    SELECT `id` FROM `product_search_doc`
    WHERE `store_id` = new.`store_id`
      AND `product_id` = new.`id`
      AND `locale` = ''
  );

  INSERT INTO `product_search_doc_content` (`rowid`, `title`, `subtitle`, `description`, `handle`)
  SELECT d.`id`, new.`title`, coalesce(new.`subtitle`, ''), coalesce(new.`description`, ''), new.`handle`
  FROM `product_search_doc` d
  WHERE d.`store_id` = new.`store_id`
    AND d.`product_id` = new.`id`
    AND d.`locale` = ''
    AND NOT EXISTS (
      SELECT 1 FROM `product_search_doc_content` c WHERE c.`rowid` = d.`id`
    );

  INSERT INTO `product_search_localized` (`rowid`, `title`, `subtitle`, `description`, `handle`)
  SELECT d.`id`, c.`title`, c.`subtitle`, c.`description`, c.`handle`
  FROM `product_search_doc` d
  JOIN `product_search_doc_content` c ON c.`rowid` = d.`id`
  WHERE d.`store_id` = new.`store_id`
    AND d.`product_id` = new.`id`
    AND d.`locale` = '';

  -- Locale docs are maintained by the translation/rebuild path. Clear them
  -- on any product change (including soft delete) so stale translations
  -- cannot match; restore is expected to rebuild them via the application.
  DELETE FROM `product_search_doc_content`
  WHERE `rowid` IN (
    SELECT `id` FROM `product_search_doc`
    WHERE `store_id` = new.`store_id`
      AND `product_id` = new.`id`
      AND `locale` <> ''
  );

  DELETE FROM `product_search_doc`
  WHERE `store_id` = new.`store_id`
    AND `product_id` = new.`id`
    AND `locale` <> '';
END;
--> statement-breakpoint

CREATE TRIGGER `product_search_localized_after_delete`
AFTER DELETE ON `product`
BEGIN
  INSERT INTO `product_search_localized` (
    `product_search_localized`, `rowid`, `title`, `subtitle`, `description`, `handle`
  )
  SELECT 'delete', d.`id`, c.`title`, c.`subtitle`, c.`description`, c.`handle`
  FROM `product_search_doc` d
  JOIN `product_search_doc_content` c ON c.`rowid` = d.`id`
  WHERE d.`store_id` = old.`store_id`
    AND d.`product_id` = old.`id`
    AND EXISTS (
      SELECT 1 FROM `product_search_localized` f WHERE f.`rowid` = d.`id`
    );

  DELETE FROM `product_search_doc_content`
  WHERE `rowid` IN (
    SELECT `id` FROM `product_search_doc`
    WHERE `store_id` = old.`store_id`
      AND `product_id` = old.`id`
  );

  DELETE FROM `product_search_doc`
  WHERE `store_id` = old.`store_id`
    AND `product_id` = old.`id`;
END;
