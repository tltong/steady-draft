CREATE TABLE `trainer_files` (
	`trainer_id` text NOT NULL,
	`slot` text NOT NULL,
	`object_key` text NOT NULL,
	PRIMARY KEY(`trainer_id`, `slot`),
	FOREIGN KEY (`trainer_id`) REFERENCES `trainer_profiles`(`account_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `trainer_links` (
	`id` text PRIMARY KEY NOT NULL,
	`trainer_id` text NOT NULL,
	`student_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`trainer_id`) REFERENCES `trainer_profiles`(`account_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`student_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `trainer_links_active_student` ON `trainer_links` (`student_id`) WHERE ended_at IS NULL;--> statement-breakpoint
CREATE INDEX `trainer_links_trainer` ON `trainer_links` (`trainer_id`,`ended_at`);--> statement-breakpoint
CREATE TABLE `trainer_plan_versions` (
	`account_id` text NOT NULL,
	`track` text NOT NULL,
	`effective_week` text NOT NULL,
	`link_id` text NOT NULL,
	`definition` text,
	`starting_level` text,
	`revision` text NOT NULL,
	PRIMARY KEY(`account_id`, `track`, `effective_week`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`link_id`) REFERENCES `trainer_links`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `trainer_profiles` (
	`account_id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`invite_code` text NOT NULL,
	`diet_template` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `trainer_profiles_invite_code_unique` ON `trainer_profiles` (`invite_code`);--> statement-breakpoint
CREATE TABLE `trainer_workout_logs` (
	`plan_id` text NOT NULL,
	`week_start` text NOT NULL,
	`workout_id` text NOT NULL,
	`session` integer NOT NULL,
	`date` text NOT NULL,
	PRIMARY KEY(`plan_id`, `week_start`, `workout_id`, `session`),
	FOREIGN KEY (`plan_id`) REFERENCES `exercise_plans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `weight_entries` (
	`account_id` text NOT NULL,
	`period` text NOT NULL,
	`grams` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `period`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
