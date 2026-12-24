ALTER TABLE "calendar_attendees" ADD COLUMN "added_by_id" text;--> statement-breakpoint
ALTER TABLE "calendar_attendees" ADD COLUMN "joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_attendees" ADD COLUMN "meeting_id" uuid;--> statement-breakpoint
ALTER TABLE "calendar_attendees" ADD COLUMN "join_error" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "call" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_proposals" ADD COLUMN "location" text;--> statement-breakpoint
ALTER TABLE "calendar_proposals" ADD COLUMN "call_channel_id" uuid;--> statement-breakpoint
CREATE INDEX "calendar_events_calls_index" ON "calendar_events" USING btree ("channel_id") WHERE "calendar_events"."call" and "calendar_events"."deleted_at" is null;