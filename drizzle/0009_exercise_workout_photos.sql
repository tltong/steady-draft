CREATE TABLE `trainer_workout_photos` (
	`id` text PRIMARY KEY NOT NULL,
	`trainer_id` text NOT NULL,
	FOREIGN KEY (`trainer_id`) REFERENCES `trainer_profiles`(`account_id`) ON UPDATE no action ON DELETE cascade
);
