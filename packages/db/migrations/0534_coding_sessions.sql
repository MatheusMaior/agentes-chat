CREATE TABLE "coding_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"shared_by" text NOT NULL,
	"provider" text NOT NULL,
	"app" jsonb NOT NULL,
	"remote_id" text NOT NULL,
	"project" text NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"session" jsonb NOT NULL,
	"pr_state" text,
	"ci" text,
	"steps_after" integer DEFAULT -1 NOT NULL,
	"steps_at" timestamp with time zone,
	"steps_behind" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coding_links_orgId_channelId_connectionId_remoteId_unique" UNIQUE("org_id","channel_id","connection_id","remote_id")
);
--> statement-breakpoint
CREATE TABLE "coding_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"task_id" uuid,
	"link_id" uuid,
	"position" integer NOT NULL,
	"item_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"label" text NOT NULL,
	"change" text,
	"additions" integer DEFAULT 0 NOT NULL,
	"deletions" integer DEFAULT 0 NOT NULL,
	"body" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "coding_steps_taskId_position_unique" UNIQUE("task_id","position"),
	CONSTRAINT "coding_steps_linkId_position_unique" UNIQUE("link_id","position")
);
--> statement-breakpoint
ALTER TABLE "coding_tasks" ADD COLUMN "steps_after" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "coding_tasks" ADD COLUMN "steps_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "coding_tasks" ADD COLUMN "steps_behind" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_tools" ADD COLUMN "sessions" jsonb;--> statement-breakpoint
ALTER TABLE "coding_links" ADD CONSTRAINT "coding_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coding_links" ADD CONSTRAINT "coding_links_connection_id_connector_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connector_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coding_links" ADD CONSTRAINT "coding_links_shared_by_users_id_fk" FOREIGN KEY ("shared_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coding_links" ADD CONSTRAINT "coding_links_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coding_steps" ADD CONSTRAINT "coding_steps_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coding_steps" ADD CONSTRAINT "coding_steps_task_id_coding_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."coding_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coding_steps" ADD CONSTRAINT "coding_steps_link_id_coding_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."coding_links"("id") ON DELETE cascade ON UPDATE no action;