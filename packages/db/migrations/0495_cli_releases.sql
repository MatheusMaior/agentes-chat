CREATE TABLE "cli_releases" (
	"cli" text NOT NULL,
	"version" text NOT NULL,
	"channel" text NOT NULL,
	"builds" jsonb NOT NULL,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'canary' NOT NULL,
	"state_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"reason" text,
	"alerted_at" timestamp with time zone,
	CONSTRAINT "cli_releases_cli_version_pk" PRIMARY KEY("cli","version"),
	CONSTRAINT "cli_releases_state" CHECK ("cli_releases"."state" in ('canary', 'fleet', 'held', 'replaced'))
);
