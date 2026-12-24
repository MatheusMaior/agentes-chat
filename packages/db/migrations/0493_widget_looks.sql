ALTER TABLE "dashboard_widget_updates" ADD COLUMN "pressed_by_user_id" text;--> statement-breakpoint
ALTER TABLE "dashboard_widget_updates" ADD COLUMN "press" jsonb;--> statement-breakpoint
ALTER TABLE "dashboard_widgets" ADD COLUMN "look" jsonb;--> statement-breakpoint
ALTER TABLE "dashboard_widgets" ADD COLUMN "look_set_by_user" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dashboard_widget_updates" ADD CONSTRAINT "dashboard_widget_updates_pressed_by_user_id_users_id_fk" FOREIGN KEY ("pressed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;