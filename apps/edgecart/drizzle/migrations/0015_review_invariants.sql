-- Additional state-machine guards for order, fulfillment, and cancellation.

CREATE TRIGGER `trg_order_status_guard`
BEFORE UPDATE OF `status` ON `order`
WHEN (NEW.`status` = 'canceled' AND OLD.`status` = 'canceled')
  OR (NEW.`status` = 'completed' AND OLD.`status` IN ('canceled', 'archived'))
BEGIN
  SELECT RAISE(ABORT, 'invalid_order_state');
END;

--> statement-breakpoint
CREATE TRIGGER `trg_order_version_monotonic`
BEFORE UPDATE OF `version` ON `order`
WHEN NEW.`version` <> OLD.`version` + 1
BEGIN
  SELECT RAISE(ABORT, 'invalid_order_state');
END;

--> statement-breakpoint
CREATE TRIGGER `trg_order_cancel_capture_guard`
BEFORE UPDATE OF `status` ON `order`
WHEN NEW.`status` = 'canceled' AND OLD.`status` <> 'canceled'
  AND (
    SELECT COALESCE(SUM(`c`.`amount`), 0)
    FROM `capture` AS `c`
    JOIN `payment` AS `p` ON `p`.`id` = `c`.`payment_id`
    JOIN `payment_collection` AS `pc` ON `pc`.`id` = `p`.`payment_collection_id`
    WHERE `pc`.`order_id` = NEW.`id`
      OR (NEW.`cart_id` IS NOT NULL AND `pc`.`cart_id` = NEW.`cart_id`)
  ) > (
    SELECT COALESCE(SUM(`r`.`amount`), 0)
    FROM `refund` AS `r`
    JOIN `payment` AS `p` ON `p`.`id` = `r`.`payment_id`
    JOIN `payment_collection` AS `pc` ON `pc`.`id` = `p`.`payment_collection_id`
    WHERE `pc`.`order_id` = NEW.`id`
      OR (NEW.`cart_id` IS NOT NULL AND `pc`.`cart_id` = NEW.`cart_id`)
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid_order_state');
END;

--> statement-breakpoint
CREATE TRIGGER `trg_fulfillment_ship_once`
BEFORE UPDATE OF `shipped_at` ON `fulfillment`
WHEN NEW.`shipped_at` IS NOT NULL AND OLD.`shipped_at` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_fulfillment_state');
END;

--> statement-breakpoint
CREATE TRIGGER `trg_fulfillment_deliver_once`
BEFORE UPDATE OF `delivered_at` ON `fulfillment`
WHEN NEW.`delivered_at` IS NOT NULL AND OLD.`delivered_at` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_fulfillment_state');
END;

--> statement-breakpoint
CREATE TRIGGER `trg_fulfillment_cancel_once`
BEFORE UPDATE OF `canceled_at` ON `fulfillment`
WHEN NEW.`canceled_at` IS NOT NULL AND OLD.`canceled_at` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_fulfillment_state');
END;
