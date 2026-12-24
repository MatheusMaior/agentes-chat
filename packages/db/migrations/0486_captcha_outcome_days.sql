CREATE TABLE "captcha_outcome_days" (
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"day" date NOT NULL,
	"reason" text NOT NULL,
	"kind" text DEFAULT '' NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "captcha_outcome_days_org_id_agent_id_day_reason_kind_pk" PRIMARY KEY("org_id","agent_id","day","reason","kind")
);
--> statement-breakpoint
ALTER TABLE "captcha_outcome_days" ADD CONSTRAINT "captcha_outcome_days_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captcha_outcome_days" ADD CONSTRAINT "captcha_outcome_days_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "captcha_outcome_days_day" ON "captcha_outcome_days" USING btree ("day");