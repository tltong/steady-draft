CREATE TABLE `level_settings` (
	`commitment` text NOT NULL,
	`effective_week` text NOT NULL,
	`definition` text NOT NULL,
	`revision` text NOT NULL,
	PRIMARY KEY(`commitment`, `effective_week`)
);
