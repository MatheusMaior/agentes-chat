CREATE TABLE "learned_models" (
	"model" text PRIMARY KEY NOT NULL,
	"info" jsonb NOT NULL,
	"agreed_at" timestamp with time zone DEFAULT now() NOT NULL
);
