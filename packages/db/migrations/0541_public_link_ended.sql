ALTER TABLE "drive_public_links" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drive_public_links" ADD COLUMN "ended_reason" text;