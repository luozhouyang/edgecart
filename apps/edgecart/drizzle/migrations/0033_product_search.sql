-- Full-text product search (D1 supports the SQLite FTS5 extension).
--
-- Contentless FTS5: the index stores terms only, and rows join back to
-- `product` by rowid. Contentless mode is the one D1 supports for FTS5's
-- documented 'delete' and 'delete-all' maintenance commands, which the
-- triggers below use to keep stale terms out of the index.
CREATE VIRTUAL TABLE `product_search` USING fts5(
  `title`,
  `subtitle`,
  `description`,
  `handle`,
  content = '',
  tokenize = 'porter unicode61'
);

INSERT INTO `product_search` (
  `rowid`, `title`, `subtitle`, `description`, `handle`
)
SELECT
  `rowid`,
  `title`,
  coalesce(`subtitle`, ''),
  coalesce(`description`, ''),
  `handle`
FROM `product`;

CREATE TRIGGER `product_search_after_insert`
AFTER INSERT ON `product`
BEGIN
  INSERT INTO `product_search` (
    `rowid`, `title`, `subtitle`, `description`, `handle`
  ) VALUES (
    new.`rowid`,
    new.`title`,
    coalesce(new.`subtitle`, ''),
    coalesce(new.`description`, ''),
    new.`handle`
  );
END;

CREATE TRIGGER `product_search_after_update`
AFTER UPDATE ON `product`
BEGIN
  INSERT INTO `product_search` (
    `product_search`, `rowid`, `title`, `subtitle`, `description`, `handle`
  ) VALUES (
    'delete',
    old.`rowid`,
    old.`title`,
    coalesce(old.`subtitle`, ''),
    coalesce(old.`description`, ''),
    old.`handle`
  );
  INSERT INTO `product_search` (
    `rowid`, `title`, `subtitle`, `description`, `handle`
  ) VALUES (
    new.`rowid`,
    new.`title`,
    coalesce(new.`subtitle`, ''),
    coalesce(new.`description`, ''),
    new.`handle`
  );
END;

CREATE TRIGGER `product_search_after_delete`
AFTER DELETE ON `product`
BEGIN
  INSERT INTO `product_search` (
    `product_search`, `rowid`, `title`, `subtitle`, `description`, `handle`
  ) VALUES (
    'delete',
    old.`rowid`,
    old.`title`,
    coalesce(old.`subtitle`, ''),
    coalesce(old.`description`, ''),
    old.`handle`
  );
END;
