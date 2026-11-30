ALTER TABLE `diet_days` ADD `checked_rules` text;--> statement-breakpoint
ALTER TABLE `diet_days` ADD `completed` integer DEFAULT true NOT NULL;