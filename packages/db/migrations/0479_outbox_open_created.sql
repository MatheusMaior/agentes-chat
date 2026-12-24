-- Open jobs by when they were queued, for the operator's stuck jobs: built concurrently, outside any transaction
-- (`migrateInSteps`), since a plain build would hold every job queued meanwhile. Every statement stands being run twice:
-- the DROP clears the invalid index a cut-short build leaves.
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "outbox_open_created_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "outbox_open_created_idx" ON "outbox" USING btree ("created_at","id") WHERE "outbox"."status" in ('pending', 'processing');
