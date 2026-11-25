ALTER TABLE `order_claim` ADD `manual_refund_amount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `order_exchange` ADD `manual_refund_amount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `order_return` ADD `manual_refund_amount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `order_return` SET `manual_refund_amount` = MAX(0, `refund_amount` - COALESCE((
  SELECT SUM(`r`.`amount`) FROM `refund` AS `r`
  WHERE `r`.`store_id` = `order_return`.`store_id` AND `r`.`status` = 'succeeded'
    AND json_extract(`r`.`metadata`, '$.return_id') = `order_return`.`id`
), 0));--> statement-breakpoint
UPDATE `order_claim` SET `manual_refund_amount` = MAX(0, `refund_amount` - COALESCE((
  SELECT SUM(`r`.`amount`) FROM `refund` AS `r`
  WHERE `r`.`store_id` = `order_claim`.`store_id` AND `r`.`status` = 'succeeded'
    AND json_extract(`r`.`metadata`, '$.claim_id') = `order_claim`.`id`
), 0));--> statement-breakpoint
UPDATE `order_exchange` SET `manual_refund_amount` = MAX(0, `refund_amount` - COALESCE((
  SELECT SUM(`r`.`amount`) FROM `refund` AS `r`
  WHERE `r`.`store_id` = `order_exchange`.`store_id` AND `r`.`status` = 'succeeded'
    AND json_extract(`r`.`metadata`, '$.exchange_id') = `order_exchange`.`id`
), 0));--> statement-breakpoint
DROP TRIGGER IF EXISTS `trg_refund_status_capture_guard`;--> statement-breakpoint
CREATE TRIGGER `trg_refund_status_capture_guard`
BEFORE UPDATE OF `status` ON `refund`
WHEN NEW.`status` = 'succeeded'
BEGIN
  SELECT RAISE(ABORT, 'payment_amount_exceeded')
  WHERE COALESCE((
    SELECT SUM(`amount`) FROM `refund`
    WHERE `payment_id` = NEW.`payment_id` AND `status` = 'succeeded'
      AND `id` <> OLD.`id`
  ), 0) + NEW.`amount` > COALESCE((
    SELECT SUM(`amount`) FROM `capture` WHERE `payment_id` = NEW.`payment_id`
  ), 0);
END;
