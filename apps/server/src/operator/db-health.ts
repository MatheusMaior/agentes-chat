import { FINGERPRINT_CHARS } from "@agenteschat/db";
import { OPERATOR_DB_HEALTH_ROWS, operatorDbHealth } from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { errorResponse } from "../http/errors";
import { json } from "../routes/app/context";
import type { OperatorDeps } from "./app";
import { Time } from "./runs";

const tags = ["Operator"];
const Pids = z.array(z.number().int()).openapi({ description: "The sessions it waits for (`pg_blocking_pids`)." });
const Seconds = z.number().nullable();

const DbHealth = z
  .object({
    at: Time.openapi({ description: "When it was read." }),
    sessions: z
      .array(
        z.object({
          pid: z.number().int(),
          application: z.string().openapi({ description: "Its `application_name`; empty for none." }),
          state: z.string().nullable(),
          waitEventType: z.string().nullable(),
          waitEvent: z.string().nullable(),
          querySeconds: Seconds.openapi({ description: "Since its statement started." }),
          xactSeconds: Seconds.openapi({ description: "Since its transaction started; null outside one." }),
          blockedBy: Pids,
          fingerprint: z
            .string()
            .nullable()
            .openapi({
              description: `Its statement with every string and number a \`?\` and every comment gone, ${FINGERPRINT_CHARS} characters at most; null where it can't be read so (a comment inside another) or the role may not see it.`,
            }),
        }),
      )
      .openapi({
        description: `This database's client sessions that are not idle, the one open longest first, ${OPERATOR_DB_HEALTH_ROWS} at most.`,
      }),
    locks: z
      .array(
        z.object({
          pid: z.number().int(),
          blockedBy: Pids,
          lockType: z.string(),
          mode: z.string(),
          relation: z.string().nullable().openapi({ description: "The table's or index's name, for a lock on one." }),
          waitSeconds: Seconds,
        }),
      )
      .openapi({
        description: `Each lock not granted, the longest waiting first, ${OPERATOR_DB_HEALTH_ROWS} at most.`,
      }),
    connections: z
      .array(z.object({ application: z.string(), state: z.string().nullable(), count: z.number().int() }))
      .openapi({ description: "This database's client connections by application and state, the most first." }),
    replication: z
      .array(
        z.object({
          application: z.string(),
          state: z.string().nullable(),
          lagBytes: Seconds.openapi({ description: "WAL not yet replayed there; null on a standby." }),
          replayLagSeconds: Seconds,
        }),
      )
      .openapi({ description: "Each replica streaming from this database; empty with none." }),
  })
  .openapi("OperatorDbHealth");

export function registerOperatorDbHealth(api: OpenAPIHono, { db }: OperatorDeps) {
  api.openapi(
    createRoute({
      method: "get",
      path: "/db-health",
      tags,
      summary: "What this server's database is doing",
      description:
        "Its sessions, lock waits, connections and replicas, from Postgres' statistics views alone: never a table's rows, and never a statement with its values. Postgres shows the server's role the state and statement of its own sessions alone, unless the role holds pg_read_all_stats.",
      responses: { 200: json(DbHealth), 401: errorResponse("Missing or wrong token") },
    }),
    async (c) => c.json(await operatorDbHealth(db), 200),
  );
}
