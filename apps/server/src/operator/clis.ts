import { createMemoryPubSub } from "@agenteschat/adapters";
import { desc, schema } from "@agenteschat/db";
import {
  type CliReleaseRow,
  type ReleaseTurns,
  releaseTurns,
  setCliReleaseState,
  watchedReleases,
} from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { errorResponse } from "../http/errors";
import { body, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";
import { Count, Instant } from "./runs";

const tags = ["Operator"];
/** The newest releases listed, by when they were found. */
const RELEASES_LISTED = 100;

const Turns = z.object({ runs: Count, failed: Count, baseRuns: Count, baseFailed: Count }).openapi({
  description:
    "The turns that ended with the release every computer has since it went to them, while it is watched (7 days), and the same CLI's other versions' in the 7 days before it did (`baseRuns`, `baseFailed`). Null for any other release.",
});

const Release = z
  .object({
    cli: z.string(),
    version: z.string(),
    channel: z.string(),
    state: z.enum(["canary", "fleet", "held", "replaced"]),
    foundAt: Instant,
    stateAt: Instant,
    confirmedAt: Instant.nullable().openapi({ description: "When its hash held; null: sent to no computer yet." }),
    reason: z.string().nullable().openapi({ description: "Why it was held or is waiting, in the server's words." }),
    turns: Turns.nullable(),
  })
  .openapi("OperatorCliRelease");

const releaseOut = (row: CliReleaseRow, turns: ReleaseTurns | null) => ({
  cli: row.cli,
  version: row.version,
  channel: row.channel,
  state: row.state,
  foundAt: row.foundAt.toISOString(),
  stateAt: row.stateAt.toISOString(),
  confirmedAt: row.confirmedAt?.toISOString() ?? null,
  reason: row.reason,
  turns,
});

export function registerOperatorClis(api: OpenAPIHono, deps: OperatorDeps) {
  const { db, config } = deps;
  api.openapi(
    createRoute({
      method: "get",
      path: "/clis/releases",
      tags,
      summary: "The coding CLIs' vendor releases and where each went",
      description: `How this server follows the coding CLIs' vendor releases (ADR 0327), and the ${RELEASES_LISTED} newest it found: \`canary\` is found and goes to no computer yet (its hash waits for a second download; one confirmed goes to every computer within the hour), \`fleet\` goes to every computer, \`held\` to no computer that doesn't have it, \`replaced\` is one a newer release went to every computer before. There is no canary stage or soak. A computer that has a release keeps it whatever its state.`,
      responses: {
        200: json(
          z
            .object({
              on: z.boolean().openapi({ description: "`CLI_RELEASES`: off, computers get this server's own pins." }),
              channel: z.enum(["stable", "latest"]).openapi({ description: "`CLI_CHANNEL`, for Claude Code." }),
              releases: z.array(Release),
            })
            .openapi("OperatorCliReleases"),
        ),
        401: errorResponse("Missing or wrong token"),
      },
    }),
    async (c) => {
      const rows = await db
        .select()
        .from(schema.cliReleases)
        .orderBy(desc(schema.cliReleases.foundAt))
        .limit(RELEASES_LISTED);
      // The watched releases alone: at most one per CLI, each counted over a bounded window.
      const watched = new Set(watchedReleases(rows));
      const releases = await Promise.all(
        rows.map(async (row) =>
          releaseOut(row, watched.has(row) ? await releaseTurns(db, row.cli, row.version, row.stateAt) : null),
        ),
      );
      return c.json(
        {
          on: config.CLI_RELEASES,
          channel: config.CLI_CHANNEL,
          releases,
        },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/clis/releases/{cli}/{version}/state",
      tags,
      summary: "Hold a coding CLI's release, or send it to every computer",
      description:
        "`held`: no computer that doesn't have it gets it, and the hourly job never moves it on. Holding a release whose hash isn't confirmed yet (`confirmedAt` null) is final: the job stops checking its hash, so it can't be confirmed, and `fleet` then answers 409 `unconfirmed`. Held after it went to every computer, it stops reaching more computers: a computer that has it keeps it, since its runner never switches to an older version, so this is no rollback. `fleet`: every computer is sent it at once (each downloads it within its own 30 minutes), as a held one again, and it is watched for a rise for 7 days. 404: no such release. 409 `unconfirmed`: `fleet` for a release whose hash never held.",
      request: {
        params: z.object({ cli: z.string().max(40), version: z.string().max(80) }),
        body: body(z.object({ state: z.enum(["held", "fleet"]) })),
      },
      responses: {
        200: json(Release),
        400: errorResponse("Invalid request"),
        401: errorResponse("Missing or wrong token"),
        404: errorResponse("Not found"),
        409: errorResponse("Its hash isn't confirmed"),
      },
    }),
    async (c) => {
      const { cli, version } = c.req.valid("param");
      const pubsub = deps.pubsub ?? createMemoryPubSub();
      const row = await setCliReleaseState({ db, pubsub }, cli, version, c.req.valid("json").state);
      return c.json(releaseOut(row, null), 200);
    },
  );
}
