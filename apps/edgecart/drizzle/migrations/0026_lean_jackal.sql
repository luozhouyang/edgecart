ALTER TABLE `reservation_item` ADD `split_from` text;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_reservation_item_split` ON `reservation_item` (`split_from`) WHERE split_from is not null;