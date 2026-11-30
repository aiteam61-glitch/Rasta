CREATE TABLE `driver_positions` (
	`driver_id` text PRIMARY KEY NOT NULL,
	`route_plan_id` text NOT NULL,
	`lat` real NOT NULL,
	`lng` real NOT NULL,
	`accuracy` real,
	`speed_kmph` real,
	`heading` real,
	`recorded_at` text NOT NULL,
	`received_at` text NOT NULL,
	`source` text NOT NULL,
	`stale_notified` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`driver_id`) REFERENCES `drivers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`route_plan_id`) REFERENCES `route_plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `route_plans` ADD `waypoints` text;