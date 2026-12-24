-- Two indexes for search, one it no longer reads dropped, and usage vacuumed sooner. No transaction holds this
-- migration (`migrateInSteps`), as every message and model call writes these tables: each statement stands being run
-- twice, and the DROP before a concurrent build clears the invalid index a cut-short one leaves.
-- Search matches on "fold_tsv" since migration 0443. "search_documents_fold_idx" is not dropped here: a server whose
-- backfill isn't done still searches through it, so `backfillFoldedSearch` drops it once every row is filled.
-- deploy-safe: nothing reads "tsv" since search matches on the folded words (migration 0421)
DROP INDEX CONCURRENTLY IF EXISTS "search_documents_tsv_idx";--> statement-breakpoint
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "search_documents_org_id_source_created_at_index";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "search_documents_org_id_source_created_at_index" ON "search_documents" USING btree ("org_id","source_created_at");--> statement-breakpoint
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "search_documents_org_embedded_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "search_documents_org_embedded_idx" ON "search_documents" USING btree ("org_id") WHERE "search_documents"."embedding" is not null;--> statement-breakpoint
-- Vacuumed after 1% of its rows are new, not 20%: the sums of a workspace's month read the index alone, but only on
-- the pages a vacuum marked all-visible.
ALTER TABLE "usage_records" SET (autovacuum_vacuum_insert_scale_factor = 0.01, autovacuum_vacuum_scale_factor = 0.02);
