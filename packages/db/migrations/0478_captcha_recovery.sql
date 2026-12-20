CREATE TABLE "captcha_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"run_id" uuid,
	"machine_id" uuid,
	"origin" text NOT NULL,
	"page_url" text NOT NULL,
	"kind" text NOT NULL,
	"sitekey" text NOT NULL,
	"action" text,
	"min_score" real,
	"challenge_fingerprint" text NOT NULL,
	"widget_id" text,
	"widget_expires_at" timestamp with time zone,
	"policy_version" integer NOT NULL,
	"provider_config_id" text,
	"provider" text,
	"provider_attempt_id" text,
	"attempt_ordinal" integer DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'detected' NOT NULL,
	"error_class" text,
	"reserved_nano_usd" bigint DEFAULT 0 NOT NULL,
	"actual_nano_usd" bigint DEFAULT 0 NOT NULL,
	"budget_settled_at" timestamp with time zone,
	"reconciliation_required" boolean DEFAULT false NOT NULL,
	"reconciliation_reviewed_at" timestamp with time zone,
	"maximum_charge_nano_usd" bigint DEFAULT 0 NOT NULL,
	"descriptor" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"submitted_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "captcha_budget_months" (
	"org_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"spent_nano_usd" bigint DEFAULT 0 NOT NULL,
	"reserved_nano_usd" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "captcha_budget_months_org_id_period_start_pk" PRIMARY KEY("org_id","period_start")
);
--> statement-breakpoint
CREATE TABLE "captcha_policies" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"fallback" boolean DEFAULT true NOT NULL,
	"domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"disclosures" text[] DEFAULT '{page_url,sitekey,user_agent}'::text[] NOT NULL,
	"provider_config_id" text,
	"monthly_cap_nano_usd" bigint DEFAULT 2000000000 NOT NULL,
	"daily_cap_nano_usd" bigint DEFAULT 2000000000 NOT NULL,
	"max_attempts_per_challenge" integer DEFAULT 1 NOT NULL,
	"max_attempts_per_run" integer DEFAULT 1 NOT NULL,
	"concurrency" integer DEFAULT 1 NOT NULL,
	"minimum_score" real DEFAULT 0.9 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "managed_captcha_policy" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"default_enabled" boolean DEFAULT true NOT NULL,
	"blocked_domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"opt_out_org_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"changed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "captcha_attempts" ADD CONSTRAINT "captcha_attempts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captcha_attempts" ADD CONSTRAINT "captcha_attempts_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captcha_attempts" ADD CONSTRAINT "captcha_attempts_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captcha_attempts" ADD CONSTRAINT "captcha_attempts_org_id_machine_id_machines_org_id_id_fk" FOREIGN KEY ("org_id","machine_id") REFERENCES "public"."machines"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captcha_budget_months" ADD CONSTRAINT "captcha_budget_months_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captcha_policies" ADD CONSTRAINT "captcha_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captcha_policies" ADD CONSTRAINT "captcha_policies_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "captcha_attempts_challenge_ordinal" ON "captcha_attempts" USING btree ("org_id","agent_id","challenge_fingerprint","attempt_ordinal");--> statement-breakpoint
CREATE INDEX "captcha_attempts_org_created" ON "captcha_attempts" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "captcha_attempts_run" ON "captcha_attempts" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "captcha_attempts_provider_reconcile" ON "captcha_attempts" USING btree ("provider","provider_attempt_id") WHERE "captcha_attempts"."provider_attempt_id" is not null;--> statement-breakpoint
CREATE INDEX "captcha_attempts_active" ON "captcha_attempts" USING btree ("org_id","state","deadline_at") WHERE "captcha_attempts"."completed_at" is null;--> statement-breakpoint
CREATE INDEX "captcha_attempts_reconciliation" ON "captcha_attempts" USING btree ("org_id","created_at") WHERE "captcha_attempts"."reconciliation_required" and "captcha_attempts"."reconciliation_reviewed_at" is null;--> statement-breakpoint
CREATE INDEX "captcha_budget_months_period" ON "captcha_budget_months" USING btree ("period_start");