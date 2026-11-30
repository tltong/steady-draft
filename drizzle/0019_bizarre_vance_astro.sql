CREATE TABLE `calorie_reviews` (
	`account_id` text NOT NULL,
	`week` text NOT NULL,
	`day` text NOT NULL,
	`estimate` text,
	`comparison` text,
	`profile` text,
	`profile_saved_at` integer,
	`finished` integer DEFAULT false NOT NULL,
	`claim` text,
	`claim_expires_at` integer,
	PRIMARY KEY(`account_id`, `week`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
