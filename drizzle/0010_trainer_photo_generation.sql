CREATE TABLE `trainer_photo_generations` (
	`trainer_id` text NOT NULL,
	`slot` text NOT NULL,
	`claim` text NOT NULL,
	`expires_at` integer,
	PRIMARY KEY(`trainer_id`, `slot`),
	FOREIGN KEY (`trainer_id`) REFERENCES `trainer_profiles`(`account_id`) ON UPDATE no action ON DELETE cascade
);
