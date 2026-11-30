CREATE TABLE `incidents` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`source` text NOT NULL,
	`status` text NOT NULL,
	`severity` text DEFAULT 'normal' NOT NULL,
	`title` text NOT NULL,
	`detail` text,
	`service_date` text NOT NULL,
	`route_plan_id` text,
	`driver_id` text,
	`trip_ids` text NOT NULL,
	`recovery` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`partner_fleet` text DEFAULT 'available' NOT NULL,
	`opened_by_user_id` text,
	`created_at` text NOT NULL,
	`resolved_at` text,
	`closed_at` text,
	`closed_by_user_id` text,
	`remedy` text,
	`close_note` text,
	FOREIGN KEY (`opened_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `incidents_status_idx` ON `incidents` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `incidents_route_idx` ON `incidents` (`route_plan_id`);