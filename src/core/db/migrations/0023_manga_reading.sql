CREATE TABLE `cached_chapters` (
	`source_id` text NOT NULL,
	`manga_id` text NOT NULL,
	`chapters_json` text NOT NULL,
	`cached_at` integer NOT NULL,
	PRIMARY KEY(`source_id`, `manga_id`)
);
--> statement-breakpoint
CREATE TABLE `downloaded_chapters` (
	`source_id` text NOT NULL,
	`manga_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`chapter_number` text NOT NULL,
	`chapter_title` text NOT NULL,
	`page_count` integer NOT NULL,
	`file_size_bytes` integer NOT NULL,
	`downloaded_at` integer NOT NULL,
	PRIMARY KEY(`source_id`, `manga_id`, `chapter_id`)
);
--> statement-breakpoint
CREATE TABLE `read_progress` (
	`source_id` text NOT NULL,
	`manga_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`page` integer NOT NULL,
	`pages` integer NOT NULL,
	`read` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`source_id`, `manga_id`, `chapter_id`)
);
