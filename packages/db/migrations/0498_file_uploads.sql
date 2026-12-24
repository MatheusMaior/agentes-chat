CREATE TABLE "blob_parts" (
	"key" text NOT NULL,
	"number" integer NOT NULL,
	"org_id" uuid,
	"size" integer NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blob_parts_key_number_pk" PRIMARY KEY("key","number")
);
--> statement-breakpoint
CREATE TABLE "file_uploads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text,
	"artifact_upload_id" uuid,
	"artifact_id" uuid NOT NULL,
	"name" text NOT NULL,
	"content_type" text,
	"size" bigint NOT NULL,
	"part_size" integer NOT NULL,
	"target" jsonb NOT NULL,
	"storage_config_id" uuid,
	"blob_key" text NOT NULL,
	"store_upload_id" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"finishing_at" timestamp with time zone,
	"version" integer,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- deploy-safe: a wider number of the same value; the previous version reads it through its integer column, which parses a bigint, and sums it as text
ALTER TABLE "machine_file_pulls" ALTER COLUMN "size" SET DATA TYPE bigint;--> statement-breakpoint
-- deploy-safe: a wider number of the same value; the previous version reads it through its integer column, which parses a bigint, and sums it as text
ALTER TABLE "artifact_uploads" ALTER COLUMN "max_bytes" SET DATA TYPE bigint;--> statement-breakpoint
-- deploy-safe: a wider number of the same value; the previous version reads it through its integer column, which parses a bigint, and sums it as text
ALTER TABLE "artifact_versions" ALTER COLUMN "size" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "blobs" ADD COLUMN "parts" integer;--> statement-breakpoint
ALTER TABLE "blob_parts" ADD CONSTRAINT "blob_parts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_uploads" ADD CONSTRAINT "file_uploads_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_uploads" ADD CONSTRAINT "file_uploads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_uploads" ADD CONSTRAINT "file_uploads_artifact_upload_id_artifact_uploads_id_fk" FOREIGN KEY ("artifact_upload_id") REFERENCES "public"."artifact_uploads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blob_parts_org_id_index" ON "blob_parts" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "file_uploads_org_id_status_index" ON "file_uploads" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "file_uploads_expires_at_index" ON "file_uploads" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "file_uploads_artifact_upload_id_index" ON "file_uploads" USING btree ("artifact_upload_id");