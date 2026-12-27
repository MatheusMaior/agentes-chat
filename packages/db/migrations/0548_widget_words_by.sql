ALTER TABLE "dashboard_widgets" ADD COLUMN "prompt_by" text[];--> statement-breakpoint
ALTER TABLE "dashboard_widgets" ADD COLUMN "alert_by" text;--> statement-breakpoint
-- Who wrote what each widget asks (ADR 0135, addendum of 2026-12-26). Its instructions: its person and who its routine
-- runs as, since the rows don't say which of two wrote them. Its alert's condition: who last set it. One an agent made
-- with nobody asking was made for its board's owner.
UPDATE "dashboard_widgets" w
SET "prompt_by" = ARRAY(
    SELECT DISTINCT p.id FROM unnest(ARRAY[
      coalesce(w."created_by_user_id", d."owner_user_id"),
      (SELECT r."created_by_user_id" FROM "routines" r WHERE r."id" = w."routine_id")
    ]) AS p(id) WHERE p.id IS NOT NULL
  ),
  "alert_by" = CASE WHEN w."alert_condition" <> ''
    THEN coalesce(w."alert_user_id", w."created_by_user_id", d."owner_user_id") END
FROM "dashboards" d
WHERE d."id" = w."dashboard_id";
