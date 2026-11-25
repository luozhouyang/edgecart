ALTER TABLE `refund` ADD `status` text DEFAULT 'succeeded' NOT NULL;--> statement-breakpoint
ALTER TABLE `refund` ADD `error` text;--> statement-breakpoint
CREATE INDEX `ix_refund_status` ON `refund` (`status`);--> statement-breakpoint
DROP TRIGGER IF EXISTS `trg_refund_check_capture_amount`;--> statement-breakpoint
CREATE TRIGGER `trg_refund_check_capture_amount`
BEFORE INSERT ON `refund`
BEGIN
  SELECT RAISE(ABORT, 'payment_amount_exceeded')
  WHERE COALESCE((
    SELECT SUM(`amount`) FROM `refund`
    WHERE `payment_id` = NEW.`payment_id` AND `status` = 'succeeded'
  ), 0) + CASE WHEN NEW.`status` = 'succeeded' THEN NEW.`amount` ELSE 0 END > COALESCE((
    SELECT SUM(`amount`) FROM `capture` WHERE `payment_id` = NEW.`payment_id`
  ), 0);
END;--> statement-breakpoint
DROP TRIGGER IF EXISTS `trg_order_cancel_capture_guard`;--> statement-breakpoint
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
    WHERE `r`.`status` = 'succeeded'
      AND (
        `pc`.`order_id` = NEW.`id`
        OR (NEW.`cart_id` IS NOT NULL AND `pc`.`cart_id` = NEW.`cart_id`)
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid_order_state');
END;