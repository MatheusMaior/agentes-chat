CREATE TABLE "agent_mail_domains" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"provider_id" text,
	"asked" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"in_use" boolean DEFAULT false NOT NULL,
	"needs_proof" boolean DEFAULT false NOT NULL,
	"proof" text NOT NULL,
	"zone" text NOT NULL,
	"records" jsonb,
	"proof_found" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone,
	"next_check_at" timestamp with time zone NOT NULL,
	"failing_since" timestamp with time zone,
	"ready_at" timestamp with time zone,
	CONSTRAINT "agent_mail_domains_orgId_unique" UNIQUE("org_id")
);
--> statement-breakpoint
ALTER TABLE "agent_addresses" ADD COLUMN "domain_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_mail_domains" ADD CONSTRAINT "agent_mail_domains_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_domains" ADD CONSTRAINT "agent_mail_domains_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_mail_domains_one_holder" ON "agent_mail_domains" USING btree ("domain") WHERE "agent_mail_domains"."state" in ('ready', 'broken');--> statement-breakpoint
CREATE INDEX "agent_mail_domains_domain_index" ON "agent_mail_domains" USING btree ("domain");--> statement-breakpoint
ALTER TABLE "agent_addresses" ADD CONSTRAINT "agent_addresses_domain_id_agent_mail_domains_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."agent_mail_domains"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_addresses_domain_id_index" ON "agent_addresses" USING btree ("domain_id") WHERE "agent_addresses"."domain_id" is not null;