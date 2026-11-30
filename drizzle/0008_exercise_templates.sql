CREATE TABLE `trainer_exercise_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`trainer_id` text NOT NULL,
	`name` text NOT NULL,
	`definition` text NOT NULL,
	`revision` text NOT NULL,
	FOREIGN KEY (`trainer_id`) REFERENCES `trainer_profiles`(`account_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `trainer_exercise_templates_owner_name` ON `trainer_exercise_templates` (`trainer_id`,`name`);