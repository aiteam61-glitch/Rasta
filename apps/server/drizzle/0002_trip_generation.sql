CREATE TABLE `leaves` (
	`id` text PRIMARY KEY NOT NULL,
	`rider_id` text NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text NOT NULL,
	`reason` text,
	`status` text DEFAULT 'approved' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rider_id`) REFERENCES `riders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `leaves_rider_idx` ON `leaves` (`rider_id`);--> statement-breakpoint
CREATE TABLE `schedule_exclusions` (
	`id` text PRIMARY KEY NOT NULL,
	`subscription_id` text NOT NULL,
	`service_date` text NOT NULL,
	`direction` text NOT NULL,
	`code` text NOT NULL,
	`reason` text NOT NULL,
	`generated_at` text NOT NULL,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `schedule_exclusions_uq` ON `schedule_exclusions` (`subscription_id`,`service_date`,`direction`);--> statement-breakpoint
CREATE INDEX `schedule_exclusions_date_idx` ON `schedule_exclusions` (`service_date`);--> statement-breakpoint
CREATE TABLE `skips` (
	`id` text PRIMARY KEY NOT NULL,
	`subscription_id` text NOT NULL,
	`service_date` text NOT NULL,
	`direction` text NOT NULL,
	`trip_id` text,
	`credit_id` text,
	`status` text DEFAULT 'approved' NOT NULL,
	`actor_user_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skips_uq` ON `skips` (`subscription_id`,`service_date`,`direction`);--> statement-breakpoint
CREATE TABLE `subscription_pauses` (
	`id` text PRIMARY KEY NOT NULL,
	`subscription_id` text NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	`reason` text,
	`created_by_user_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `subscription_pauses_sub_idx` ON `subscription_pauses` (`subscription_id`);--> statement-breakpoint
ALTER TABLE `trips` ADD `day_offset` integer DEFAULT 0 NOT NULL;