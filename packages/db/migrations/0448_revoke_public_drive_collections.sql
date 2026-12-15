-- Revoke every root and folder link, including links without a deadline. The foreign key removes
-- only their saved item references. Keep the columns for servers still running during the deploy.
DELETE FROM "drive_public_links" WHERE "artifact_id" IS NULL OR "folder_id" IS NOT NULL;
