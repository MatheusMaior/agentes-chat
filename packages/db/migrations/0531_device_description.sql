ALTER TABLE "machine_phones" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "description" text DEFAULT '' NOT NULL;