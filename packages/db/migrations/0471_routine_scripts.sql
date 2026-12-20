CREATE TABLE "routine_scripts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"routine_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"code" text NOT NULL,
	"summary" text NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"widget_fingerprint" text,
	"status" text DEFAULT 'shadow' NOT NULL,
	"agreements" integer DEFAULT 0 NOT NULL,
	"failures_in_row" integer DEFAULT 0 NOT NULL,
	"finished" integer DEFAULT 0 NOT NULL,
	"escalated" integer DEFAULT 0 NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_run_id" uuid,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"promoted_at" timestamp with time zone,
	"retired_reason" text,
	"retired_at" timestamp with time zone,
	"retired_by_user_id" text,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "script" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "script_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "scripts_allowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routine_scripts" ADD CONSTRAINT "routine_scripts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_scripts" ADD CONSTRAINT "routine_scripts_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_scripts" ADD CONSTRAINT "routine_scripts_retired_by_user_id_users_id_fk" FOREIGN KEY ("retired_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routine_scripts_org_id_index" ON "routine_scripts" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "routine_scripts_routine_id_created_at_index" ON "routine_scripts" USING btree ("routine_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "routine_scripts_live_idx" ON "routine_scripts" USING btree ("routine_id") WHERE "routine_scripts"."status" <> 'retired';