ALTER TABLE "call_participants" ADD COLUMN "dropped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "call_participants" ADD COLUMN "media_sessions" text[];