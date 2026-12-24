CREATE TABLE "agent_addresses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"address" text NOT NULL,
	"inbox_id" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"state" text DEFAULT 'creating' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"writers" text DEFAULT 'anyone' NOT NULL,
	"writer_rules" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"receives_from" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_addresses_address_unique" UNIQUE("address"),
	CONSTRAINT "agent_addresses_inboxId_unique" UNIQUE("inbox_id")
);
--> statement-breakpoint
CREATE TABLE "agent_mail_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"thread_id" uuid,
	"address_id" uuid,
	"direction" text NOT NULL,
	"provider_email_id" text,
	"from_address" text,
	"from_name" text,
	"to_addresses" text[] DEFAULT '{}'::text[] NOT NULL,
	"cc_addresses" text[] DEFAULT '{}'::text[] NOT NULL,
	"bcc_addresses" text[] DEFAULT '{}'::text[] NOT NULL,
	"subject" text,
	"text" text,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"verified" boolean DEFAULT false NOT NULL,
	"run_id" uuid,
	"approval_id" uuid,
	"send_key" text,
	"draft_id" text,
	"at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_mail_items_sendKey_unique" UNIQUE("send_key"),
	CONSTRAINT "agent_mail_items_addressId_providerEmailId_unique" UNIQUE("address_id","provider_email_id")
);
--> statement-breakpoint
CREATE TABLE "agent_mail_threads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"address_id" uuid NOT NULL,
	"provider_thread_id" text NOT NULL,
	"participants" text[] DEFAULT '{}'::text[] NOT NULL,
	"subject" text,
	"counterpart" text,
	"counterpart_name" text,
	"outsider" boolean NOT NULL,
	"room_id" uuid,
	"last_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail_names" (
	"name_hash" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "mail_slug" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "mail_new_agents" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_addresses" ADD CONSTRAINT "agent_addresses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_addresses" ADD CONSTRAINT "agent_addresses_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD CONSTRAINT "agent_mail_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD CONSTRAINT "agent_mail_items_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD CONSTRAINT "agent_mail_items_thread_id_agent_mail_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_mail_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD CONSTRAINT "agent_mail_items_address_id_agent_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."agent_addresses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_threads" ADD CONSTRAINT "agent_mail_threads_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_threads" ADD CONSTRAINT "agent_mail_threads_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_threads" ADD CONSTRAINT "agent_mail_threads_address_id_agent_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."agent_addresses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_addresses_one_current" ON "agent_addresses" USING btree ("agent_id") WHERE "agent_addresses"."is_current";--> statement-breakpoint
CREATE INDEX "agent_addresses_org_id_index" ON "agent_addresses" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "agent_mail_items_thread_id_at_index" ON "agent_mail_items" USING btree ("thread_id","at");--> statement-breakpoint
CREATE INDEX "agent_mail_items_provider_email_id_index" ON "agent_mail_items" USING btree ("provider_email_id");--> statement-breakpoint
CREATE INDEX "agent_mail_items_org_id_direction_at_index" ON "agent_mail_items" USING btree ("org_id","direction","at");--> statement-breakpoint
CREATE INDEX "agent_mail_items_agent_id_direction_at_index" ON "agent_mail_items" USING btree ("agent_id","direction","at");--> statement-breakpoint
CREATE INDEX "agent_mail_items_to_check" ON "agent_mail_items" USING btree ("checked_at") WHERE "agent_mail_items"."state" in ('sending', 'sent', 'held');--> statement-breakpoint
CREATE INDEX "agent_mail_threads_address_id_provider_thread_id_index" ON "agent_mail_threads" USING btree ("address_id","provider_thread_id");--> statement-breakpoint
CREATE INDEX "agent_mail_threads_agent_id_last_at_id_index" ON "agent_mail_threads" USING btree ("agent_id","last_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "agent_mail_threads_org_id_index" ON "agent_mail_threads" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_mailSlug_unique" UNIQUE("mail_slug");