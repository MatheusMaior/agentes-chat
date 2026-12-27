/**
 * What the silent measuring found (`ASKED_MEASURE`, ADR 0338), by kind of action, for the people who run the server.
 * Reads only; it prints names of actions and numbers.
 *
 *   bun run report:asked [--days 14] [--org <workspace id>]
 *
 * In the server's container: `docker compose exec agentes bun run report:asked`.
 */
import { parseArgs } from "node:util";
import { loadConfig } from "@agenteschat/config";
import { createDatabase } from "@agenteschat/db";
import { askedMeasureReport } from "@agenteschat/engine";

const { values } = parseArgs({ options: { days: { type: "string", default: "14" }, org: { type: "string" } } });
const days = Number(values.days);
if (!(days > 0)) {
  console.error("--days takes a number of days, like 14");
  process.exit(2);
}
const since = new Date(Date.now() - days * 86_400_000);
const database = createDatabase({ url: loadConfig().DATABASE_URL, poolMax: 1 });
try {
  const rows = await askedMeasureReport(database.db, { since, orgId: values.org });
  console.table(
    rows.map(({ rules, ...row }) => ({
      ...row,
      rules: Object.entries(rules)
        .map(([rule, n]) => `${rule} ${n}`)
        .join(", "),
    })),
  );
} finally {
  await database.close();
}
