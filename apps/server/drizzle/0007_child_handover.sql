CREATE TABLE `handover_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`handover_id` text NOT NULL,
	`trip_id` text NOT NULL,
	`at` text NOT NULL,
	`actor_user_id` text,
	`method` text NOT NULL,
	`result` text NOT NULL,
	`guardian_id` text,
	FOREIGN KEY (`handover_id`) REFERENCES `handovers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `handover_attempts_idx` ON `handover_attempts` (`handover_id`,`at`);--> statement-breakpoint
CREATE TABLE `handover_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`handover_id` text NOT NULL,
	`guardian_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`created_at` text NOT NULL,
	`superseded_at` text,
	FOREIGN KEY (`handover_id`) REFERENCES `handovers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`guardian_id`) REFERENCES `guardians`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `handover_codes_idx` ON `handover_codes` (`handover_id`);--> statement-breakpoint
CREATE TABLE `handover_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`handover_id` text NOT NULL,
	`guardian_id` text NOT NULL,
	`seq` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`done_at` text,
	`done_by_user_id` text,
	FOREIGN KEY (`handover_id`) REFERENCES `handovers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`guardian_id`) REFERENCES `guardians`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`done_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `handover_tasks_idx` ON `handover_tasks` (`handover_id`,`seq`);--> statement-breakpoint
CREATE TABLE `handovers` (
	`id` text PRIMARY KEY NOT NULL,
	`trip_id` text NOT NULL,
	`rider_id` text NOT NULL,
	`rule` text NOT NULL,
	`status` text NOT NULL,
	`codes_issued_at` text,
	`arrived_at` text,
	`expires_at` text,
	`wrong_attempts` integer DEFAULT 0 NOT NULL,
	`locked_at` text,
	`verified_at` text,
	`verified_guardian_id` text,
	`verified_method` text,
	`wait_started_at` text,
	`tasks_created_at` text,
	`escalated_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`trip_id`) REFERENCES `trips`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`rider_id`) REFERENCES `riders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `handovers_trip_uq` ON `handovers` (`trip_id`);--> statement-breakpoint
CREATE TABLE `sms_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`to_phone` text NOT NULL,
	`guardian_id` text,
	`trip_id` text,
	`kind` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sms_phone_idx` ON `sms_messages` (`to_phone`,`created_at`);--> statement-breakpoint
ALTER TABLE `guardians` ADD `photo` text;--> statement-breakpoint
ALTER TABLE `guardians` ADD `pin_hash` text;--> statement-breakpoint
ALTER TABLE `guardians` ADD `pin_set_at` text;