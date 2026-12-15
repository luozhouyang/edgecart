-- Backfill the materialized customer aggregates from existing orders.
--
-- Idempotent: re-running upserts the same computed row. The countable
-- predicate matches the service (live, not canceled—including archived
-- canceled orders—and not draft); spend only counts the store's default
-- currency, read from store_currency (there is no store.currency_code).
INSERT INTO `customer_stats` (
  `store_id`,
  `customer_id`,
  `orders_count`,
  `total_spent`,
  `first_order_at`,
  `last_order_at`,
  `updated_at`
)
SELECT
  o.store_id,
  o.customer_id,
  COUNT(*),
  SUM(
    CASE
      WHEN o.currency_code = (
        SELECT sc.currency_code
        FROM `store_currency` sc
        WHERE sc.store_id = o.store_id AND sc.is_default = 1
        LIMIT 1
      )
        THEN COALESCE((
          SELECT json_extract(os.totals, '$.total')
          FROM `order_summary` os
          WHERE os.store_id = o.store_id AND os.order_id = o.id
          ORDER BY os.version DESC
          LIMIT 1
        ), 0)
      ELSE 0
    END
  ),
  MIN(o.created_at),
  MAX(o.created_at),
  (unixepoch() * 1000)
FROM `order` o
JOIN `customer` c ON c.id = o.customer_id AND c.store_id = o.store_id
WHERE o.deleted_at IS NULL
  AND o.canceled_at IS NULL
  AND o.status NOT IN ('canceled', 'draft')
  AND o.customer_id IS NOT NULL
GROUP BY o.store_id, o.customer_id
ON CONFLICT(`store_id`, `customer_id`) DO UPDATE SET
  `orders_count` = excluded.orders_count,
  `total_spent` = excluded.total_spent,
  `first_order_at` = excluded.first_order_at,
  `last_order_at` = excluded.last_order_at,
  `updated_at` = excluded.updated_at;