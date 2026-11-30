CREATE TABLE `exercise_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`start_date` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `exercise_plans_account_id_unique` ON `exercise_plans` (`account_id`);--> statement-breakpoint
CREATE TABLE `exercise_weeks` (
	`plan_id` text NOT NULL,
	`week_start` text NOT NULL,
	`steps` integer DEFAULT 0 NOT NULL,
	`walks` integer DEFAULT 0 NOT NULL,
	`workouts` integer DEFAULT 0 NOT NULL,
	`squat_sessions` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`plan_id`, `week_start`),
	FOREIGN KEY (`plan_id`) REFERENCES `exercise_plans`(`id`) ON UPDATE no action ON DELETE cascade
);
