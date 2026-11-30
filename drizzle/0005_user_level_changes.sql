CREATE TABLE `diet_level_changes` (
	`account_id` text NOT NULL,
	`effective_week` text NOT NULL,
	`level` integer NOT NULL,
	PRIMARY KEY(`account_id`, `effective_week`),
	FOREIGN KEY (`account_id`) REFERENCES `diet_plans`(`account_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `exercise_level_changes` (
	`plan_id` text NOT NULL,
	`effective_week` text NOT NULL,
	`level` integer NOT NULL,
	PRIMARY KEY(`plan_id`, `effective_week`),
	FOREIGN KEY (`plan_id`) REFERENCES `exercise_plans`(`id`) ON UPDATE no action ON DELETE cascade
);
