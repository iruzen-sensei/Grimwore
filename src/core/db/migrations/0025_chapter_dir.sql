-- Where a downloaded chapter's page files live, as recorded by the run that put them there.
-- Nullable on purpose: rows from the builds before this column exist are served by deriving the
-- folder the way those builds did (the title cache's name), which is exactly what the read path
-- did before the column existed - no behavior change for them. Every NEW run writes the real
-- folder, so an upstream rename can no longer orphan the files or hide them from the reader.
ALTER TABLE `downloaded_chapters` ADD COLUMN `chapter_dir` text;
