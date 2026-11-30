CREATE TABLE `trainer_diet_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`trainer_id` text NOT NULL,
	`name` text NOT NULL,
	`definition` text NOT NULL,
	`revision` text NOT NULL,
	FOREIGN KEY (`trainer_id`) REFERENCES `trainer_profiles`(`account_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `trainer_diet_plans_owner_name` ON `trainer_diet_plans` (`trainer_id`,`name`);--> statement-breakpoint
ALTER TABLE `coach_moments` ADD `message` text;--> statement-breakpoint
ALTER TABLE `coach_moments` ADD `received_at` integer;--> statement-breakpoint
ALTER TABLE `trainer_plan_versions` ADD `plan_name` text;