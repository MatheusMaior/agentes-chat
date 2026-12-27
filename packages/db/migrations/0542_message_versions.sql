CREATE TABLE "message_forwards" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"message_created_at" timestamp with time zone NOT NULL,
	"source_ids" uuid[] NOT NULL,
	"starts" integer[] NOT NULL,
	"brought" jsonb NOT NULL,
	"kept" jsonb
);
--> statement-breakpoint
CREATE TABLE "message_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"message_created_at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_versions_kind" CHECK ("message_versions"."kind" in ('edit', 'delete', 'restore'))
);
--> statement-breakpoint
ALTER TABLE "message_forwards" ADD CONSTRAINT "message_forwards_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_versions" ADD CONSTRAINT "message_versions_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_versions" ADD CONSTRAINT "message_versions_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_forwards_source_ids_index" ON "message_forwards" USING gin ("source_ids");--> statement-breakpoint
CREATE INDEX "message_forwards_channel_id_index" ON "message_forwards" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "message_versions_message_id_created_at_index" ON "message_versions" USING btree ("message_id","created_at");--> statement-breakpoint
CREATE INDEX "message_versions_channel_id_created_at_index" ON "message_versions" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "message_versions_due" ON "message_versions" USING btree ("created_at") WHERE "message_versions"."kind" <> 'edit';--> statement-breakpoint
-- A deleted message holds no words, whatever writes its row later (ADR 0336): a run still finishing its work or a card's
-- job updates by id alone, and a reader that forgets `deleted_at` must find nothing. A list of what stays, so a new key
-- of `meta` never leaks: ids and marks that runs, threads and their authority go on needing, never text (of a
-- notice, its kind and whose it is). Undo clears `deleted_at` in the same update, so it passes. An email of an agent's
-- mailbox (`meta.mail`) is not deleted but hidden while a person has it in Spam, and comes back as it was. Words from
-- outside beside its own leave their mark, `readOutside`: a run that read them goes on, still held as one that did.
CREATE OR REPLACE FUNCTION messages_keep_deleted_empty() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $f$
BEGIN
  NEW.body := '';
  NEW.mentioned_user_ids := '{}';
  NEW.meta := coalesce((SELECT jsonb_object_agg(kept.key, CASE WHEN kept.key = 'notice'
        THEN jsonb_build_object('kind', kept.value->'kind', 'text', '', 'refs', coalesce((
          SELECT jsonb_object_agg(ref.key, ref.value) FROM jsonb_each(CASE jsonb_typeof(kept.value->'refs')
            WHEN 'object' THEN kept.value->'refs' ELSE '{}'::jsonb END) AS ref
          WHERE ref.key IN ('personId', 'callId', 'runId', 'consultationId', 'relayed', 'apart', 'viaApp')), '{}'::jsonb))
        ELSE kept.value END)
    FROM jsonb_each(NEW.meta) AS kept
    WHERE kept.key IN ('confidential', 'clientId', 'routine', 'notice', 'agentDm', 'consultation', 'readOutside',
      'ownWords', 'background', 'replyToWorkId', 'forWork', 'forTask', 'answersAppOf', 'steeredRunIds', 'stoppedRunIds',
      'stopOfRunIds', 'mediaAfter')), '{}'::jsonb)
    || CASE WHEN NEW.meta ? 'outsideContext' OR NEW.meta->'choiceReply'->>'outside' = 'true'
      OR NEW.meta->'forwarded'->>'outside' = 'true' THEN '{"readOutside": true}'::jsonb ELSE '{}'::jsonb END;
  RETURN NEW;
END
$f$;--> statement-breakpoint
CREATE TRIGGER "messages_keep_deleted_empty" BEFORE UPDATE ON "messages"
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL AND NEW.meta->'mail' IS NULL)
  EXECUTE FUNCTION messages_keep_deleted_empty();
