CREATE TABLE `calorie_drafts` (
	`account_id` text PRIMARY KEY NOT NULL,
	`week` text NOT NULL,
	`day` text NOT NULL,
	`note` text NOT NULL,
	`meals` text NOT NULL,
	`revision` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
