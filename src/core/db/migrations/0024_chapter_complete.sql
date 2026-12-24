ALTER TABLE `downloaded_chapters` ADD COLUMN `complete` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
-- Rows written by the version before the flag existed: whatever they hold was shown as a
-- finished download, and it stays one (a partial one can be deleted and re-downloaded).
UPDATE `downloaded_chapters` SET `complete` = 1;
