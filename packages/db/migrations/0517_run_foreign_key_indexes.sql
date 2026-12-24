-- Deleting a run looks it up in every table that points at it, and deleting a workspace deletes its runs by the ten
-- thousand: these six had no index, so each run cost one read of each whole table. Built concurrently, outside any
-- transaction (`migrateInSteps`), since agents write these tables all the time. Every statement stands being run twice:
-- the DROP clears the invalid index a cut-short build leaves.
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "browser_handoffs_run_id_index";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "browser_handoffs_run_id_index" ON "browser_handoffs" USING btree ("run_id") WHERE "browser_handoffs"."run_id" is not null;--> statement-breakpoint
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "browser_device_calls_run_id_index";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "browser_device_calls_run_id_index" ON "browser_device_calls" USING btree ("run_id");--> statement-breakpoint
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "machine_access_requests_run_id_index";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "machine_access_requests_run_id_index" ON "machine_access_requests" USING btree ("run_id") WHERE "machine_access_requests"."run_id" is not null;--> statement-breakpoint
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "machine_holds_run_id_index";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "machine_holds_run_id_index" ON "machine_holds" USING btree ("run_id") WHERE "machine_holds"."run_id" is not null;--> statement-breakpoint
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "machine_tasks_run_id_index";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "machine_tasks_run_id_index" ON "machine_tasks" USING btree ("run_id") WHERE "machine_tasks"."run_id" is not null;--> statement-breakpoint
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "vault_uses_run_id_index";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "vault_uses_run_id_index" ON "vault_uses" USING btree ("run_id") WHERE "vault_uses"."run_id" is not null;