CREATE TABLE "wiki_git_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"host" text NOT NULL,
	"repo_path" text NOT NULL,
	"branch" text NOT NULL,
	"directory" text DEFAULT 'wiki' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"interval_minutes" integer DEFAULT 5 NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_commit" text,
	"last_error" text,
	"syncing_until" timestamp with time zone,
	"created_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wiki_git_sync_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"sync_id" uuid NOT NULL,
	"page_id" uuid,
	"file_path" text NOT NULL,
	"blob_sha" text,
	"common_body" text DEFAULT '' NOT NULL,
	"conflict_base" text,
	"conflict_remote" text,
	"conflict_kind" text,
	"conflict_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wiki_git_syncs" ADD CONSTRAINT "wiki_git_syncs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wiki_git_syncs" ADD CONSTRAINT "wiki_git_syncs_connection_id_connector_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connector_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wiki_git_syncs" ADD CONSTRAINT "wiki_git_syncs_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wiki_git_sync_files" ADD CONSTRAINT "wiki_git_sync_files_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wiki_git_sync_files" ADD CONSTRAINT "wiki_git_sync_files_sync_id_wiki_git_syncs_id_fk" FOREIGN KEY ("sync_id") REFERENCES "public"."wiki_git_syncs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wiki_git_sync_files" ADD CONSTRAINT "wiki_git_sync_files_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."wiki_pages"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_git_syncs_org" ON "wiki_git_syncs" USING btree ("org_id");
--> statement-breakpoint
CREATE INDEX "wiki_git_syncs_enabled_updated_at_index" ON "wiki_git_syncs" USING btree ("enabled","updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_git_sync_files_path" ON "wiki_git_sync_files" USING btree ("sync_id","file_path");
--> statement-breakpoint
CREATE INDEX "wiki_git_sync_files_org_id_page_id_index" ON "wiki_git_sync_files" USING btree ("org_id","page_id");
