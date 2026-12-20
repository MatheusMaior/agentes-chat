ALTER TABLE "skills" ADD COLUMN "scope_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "scope_changed_at" timestamp with time zone;