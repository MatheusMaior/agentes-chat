ALTER TABLE "call_meetings" ADD COLUMN "people" jsonb;--> statement-breakpoint
ALTER TABLE "call_utterances" ADD COLUMN "speaker_name" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "meeting_google_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "meeting_google_email" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "meeting_google_skips" smallint DEFAULT 0 NOT NULL;