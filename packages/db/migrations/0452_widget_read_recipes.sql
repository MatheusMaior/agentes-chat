CREATE TABLE "dashboard_widget_recipes" (
	"widget_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"field" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL,
	"active_alert" text
);
--> statement-breakpoint
CREATE TABLE "dashboard_widget_samples" (
	"widget_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"value" double precision NOT NULL,
	CONSTRAINT "dashboard_widget_samples_widget_id_at_pk" PRIMARY KEY("widget_id","at")
);
--> statement-breakpoint
ALTER TABLE "dashboard_widget_recipes" ADD CONSTRAINT "dashboard_widget_recipes_widget_id_dashboard_widgets_id_fk" FOREIGN KEY ("widget_id") REFERENCES "public"."dashboard_widgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_widget_recipes" ADD CONSTRAINT "dashboard_widget_recipes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_widget_samples" ADD CONSTRAINT "dashboard_widget_samples_widget_id_dashboard_widget_recipes_widget_id_fk" FOREIGN KEY ("widget_id") REFERENCES "public"."dashboard_widget_recipes"("widget_id") ON DELETE cascade ON UPDATE no action;