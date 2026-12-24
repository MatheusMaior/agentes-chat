ALTER TABLE "agents" ADD COLUMN "call_pace" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "call_participants" ADD COLUMN "guest" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "fresh_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_call_pace" CHECK ("agents"."call_pace" in ('slower', 'normal', 'faster'));