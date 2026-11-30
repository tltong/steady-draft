CREATE TABLE `diet_days` (
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	PRIMARY KEY(`account_id`, `date`),
	FOREIGN KEY (`account_id`) REFERENCES `diet_plans`(`account_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `diet_plans` (
	`account_id` text PRIMARY KEY NOT NULL,
	`start_date` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
