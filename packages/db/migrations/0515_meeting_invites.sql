CREATE TABLE "meeting_invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"message_id" uuid,
	"event_id" text NOT NULL,
	"ical_uid" text NOT NULL,
	"organizer" text NOT NULL,
	"link_hash" text NOT NULL,
	"platform" text NOT NULL,
	"role" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"repeats" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'asked' NOT NULL,
	"by" text,
	"error" jsonb,
	"soon_for" timestamp with time zone,
	"joined_for" timestamp with time zone,
	"meeting_id" uuid,
	"asked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_invites_orgId_userId_icalUid_organizer_unique" UNIQUE("org_id","user_id","ical_uid","organizer"),
	CONSTRAINT "meeting_invites_platform" CHECK ("meeting_invites"."platform" in ('meet', 'teams')),
	CONSTRAINT "meeting_invites_role" CHECK ("meeting_invites"."role" in ('organizer', 'guest')),
	CONSTRAINT "meeting_invites_state" CHECK ("meeting_invites"."state" in ('asked', 'going', 'no', 'skipped', 'changed', 'off', 'failed', 'past')),
	CONSTRAINT "meeting_invites_by" CHECK ("meeting_invites"."by" in ('yes', 'always'))
);
--> statement-breakpoint
ALTER TABLE "organization_members" ADD COLUMN "always_meetings_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_invites" ADD CONSTRAINT "meeting_invites_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_invites" ADD CONSTRAINT "meeting_invites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_invites" ADD CONSTRAINT "meeting_invites_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meeting_invites_event_id_index" ON "meeting_invites" USING btree ("event_id");