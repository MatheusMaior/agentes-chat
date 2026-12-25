ALTER TABLE "agent_mail_items" ADD COLUMN "reply_to" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD COLUMN "member_id" text;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD COLUMN "internal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD COLUMN "answers_id" uuid;--> statement-breakpoint
CREATE INDEX "agent_mail_items_recipients" ON "agent_mail_items" USING gin (("to_addresses" || "cc_addresses" || "bcc_addresses")) WHERE "agent_mail_items"."direction" = 'out';--> statement-breakpoint
CREATE INDEX "agent_mail_items_senders" ON "agent_mail_items" USING btree ("org_id","from_address") WHERE "agent_mail_items"."direction" = 'in';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_mail_items_one_answer" ON "agent_mail_items" USING btree ("answers_id") WHERE "agent_mail_items"."state" = 'sending';