CREATE TABLE `onboarding_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`path` text NOT NULL,
	`step` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'in_progress' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`result` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `onboarding_drafts_user_uq` ON `onboarding_drafts` (`user_id`);--> statement-breakpoint
CREATE TABLE `payments` (
	`id` text PRIMARY KEY NOT NULL,
	`invoice_id` text NOT NULL,
	`amount_paise` integer NOT NULL,
	`status` text NOT NULL,
	`simulated` integer DEFAULT true NOT NULL,
	`idempotency_key` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payments_idem_uq` ON `payments` (`idempotency_key`);--> statement-breakpoint
CREATE TABLE `safety_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`rider_id` text NOT NULL,
	`name` text NOT NULL,
	`phone` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rider_id`) REFERENCES `riders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `safety_contacts_rider_idx` ON `safety_contacts` (`rider_id`);--> statement-breakpoint
CREATE TABLE `waitlist_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`reason` text NOT NULL,
	`path` text NOT NULL,
	`note` text,
	`address` text,
	`lat` real,
	`lng` real,
	`requested` text,
	`status` text DEFAULT 'waiting' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `waitlist_user_idx` ON `waitlist_entries` (`user_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`rider_id` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`plan` text NOT NULL,
	`state` text NOT NULL,
	`origin_place_id` text NOT NULL,
	`destination_place_id` text NOT NULL,
	`service_days` text NOT NULL,
	`outbound_start` text NOT NULL,
	`outbound_end` text NOT NULL,
	`return_start` text,
	`return_end` text,
	`shift_type` text,
	`schedule_source` text DEFAULT 'fixed' NOT NULL,
	`vehicle_class` text NOT NULL,
	`mode` text NOT NULL,
	`pool_id` text,
	`monthly_price_paise` integer NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`rider_id`) REFERENCES `riders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`origin_place_id`) REFERENCES `places`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`destination_place_id`) REFERENCES `places`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pool_id`) REFERENCES `pools`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- Hand-edited: drizzle-kit copied the two new columns from the old table, which does not have them yet.
INSERT INTO `__new_subscriptions`("id", "rider_id", "owner_user_id", "plan", "state", "origin_place_id", "destination_place_id", "service_days", "outbound_start", "outbound_end", "return_start", "return_end", "vehicle_class", "mode", "pool_id", "monthly_price_paise", "start_date", "end_date", "created_at") SELECT "id", "rider_id", "owner_user_id", "plan", "state", "origin_place_id", "destination_place_id", "service_days", "outbound_start", "outbound_end", "return_start", "return_end", "vehicle_class", "mode", "pool_id", "monthly_price_paise", "start_date", "end_date", "created_at" FROM `subscriptions`;--> statement-breakpoint
DROP TABLE `subscriptions`;--> statement-breakpoint
ALTER TABLE `__new_subscriptions` RENAME TO `subscriptions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `subscriptions_rider_idx` ON `subscriptions` (`rider_id`);--> statement-breakpoint
CREATE INDEX `subscriptions_owner_idx` ON `subscriptions` (`owner_user_id`);--> statement-breakpoint
ALTER TABLE `children` ADD `section` text;--> statement-breakpoint
ALTER TABLE `children` ADD `handover_rule` text DEFAULT 'code_required' NOT NULL;--> statement-breakpoint
ALTER TABLE `guardians` ADD `priority` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `invoices` ADD `tax_paise` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `invoices` ADD `tax_percent` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `organisations` ADD `join_code` text;--> statement-breakpoint
CREATE UNIQUE INDEX `organisations_join_code_uq` ON `organisations` (`join_code`);--> statement-breakpoint
ALTER TABLE `places` ADD `gate_note` text;--> statement-breakpoint
ALTER TABLE `places` ADD `searchable` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `places` ADD `owner_user_id` text;--> statement-breakpoint
ALTER TABLE `riders` ADD `age` integer;