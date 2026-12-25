-- Every workspace from before keeps the level it had: one without a settings row was at 'risky' and gets a row saying so.
INSERT INTO "organization_settings" ("org_id", "approvals_level") SELECT "id", 'risky' FROM "organizations" ON CONFLICT ("org_id") DO NOTHING;--> statement-breakpoint
ALTER TABLE "organization_settings" ALTER COLUMN "approvals_level" SET DEFAULT 'never';
