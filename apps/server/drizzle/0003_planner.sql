CREATE TABLE `planner_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`service_date` text NOT NULL,
	`actor_user_id` text,
	`input_trips` integer NOT NULL,
	`group_count` integer NOT NULL,
	`route_count` integer NOT NULL,
	`assigned_trips` integer NOT NULL,
	`unassigned_count` integer NOT NULL,
	`warnings` text NOT NULL,
	`execution_ms` integer NOT NULL,
	`travel_source` text NOT NULL,
	`config` text NOT NULL,
	`result` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `planner_runs_date_idx` ON `planner_runs` (`service_date`);--> statement-breakpoint
ALTER TABLE `route_plans` ADD `planner_run_id` text;--> statement-breakpoint
ALTER TABLE `route_plans` ADD `score` real;--> statement-breakpoint
ALTER TABLE `route_plans` ADD `starts_at` text;--> statement-breakpoint
ALTER TABLE `route_plans` ADD `ends_at` text;