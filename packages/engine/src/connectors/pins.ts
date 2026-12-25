import { createHash } from "node:crypto";
import { and, type Database, eq, inArray, schema } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { cachesEnabled, TtlCache } from "../cache";
import { cutText } from "../format";
import { canonicalJson } from "../tools/json-schema";
import type { ConnectorConnection } from "./connections";
import type { McpTool } from "./mcp";
import { auditLabel } from "./personal";

const pins = schema.connectorToolPins;

/**
 * Per connection, the fingerprints its pins held the last time a listing matched them all: every
 * run lists its connections' tools, and a listing like that one is served without reading the pins again.
 */
// ponytail: per process; a pin another process moves shows here once this entry expires.
const pinsSeen = new TtlCache<Map<string, string>>(60_000);

export const toolFingerprint = (t: { description?: string | null; inputSchema?: unknown }) =>
  createHash("sha256")
    .update(canonicalJson({ description: t.description ?? "", inputSchema: t.inputSchema ?? {} }))
    .digest("hex");

/**
 * The tools as the model sees them, each `pinned` tool's description and schema recorded by fingerprint (ADR 0117).
 * A tool listed for the first time is pinned as is; on a connection that already had pins it is one the server added
 * since, so `reclassify` gives it its level first and a failure leaves it unpinned, for a later listing to try again.
 * One the server changed since is served as listed now and its
 * pin moves to that version, with no person in between: `reclassify` first works out the tool's level again from
 * the new version (a custom server's; a catalog connector's level comes from our catalog by name), then the pin
 * moves and the workspace's audit log keeps what changed. When the level can't be worked out, the tool keeps its
 * pinned version until a later listing.
 */
export async function applyToolPins(
  deps: {
    db: Database;
    reclassify?: () => Promise<unknown>;
    log?: { warn(message: string, data?: Record<string, unknown>): void };
  },
  connection: Pick<ConnectorConnection, "id" | "orgId" | "label" | "accountLabel" | "ownerUserId">,
  tools: McpTool[],
  pinned: (name: string) => boolean,
): Promise<McpTool[]> {
  const prints = new Map(tools.filter((t) => pinned(t.name)).map((t) => [t.name, toolFingerprint(t)]));
  if (prints.size === 0) return tools;
  const seen = cachesEnabled() ? pinsSeen.get(connection.id) : undefined;
  if (seen && [...prints].every(([name, print]) => seen.get(name) === print)) return tools;
  const rows = await deps.db
    .select()
    .from(pins)
    .where(
      and(
        eq(pins.orgId, connection.orgId),
        eq(pins.connectionId, connection.id),
        inArray(pins.toolName, [...prints.keys()]),
      ),
    );
  const byName = new Map(rows.map((r) => [r.toolName, r]));
  const fresh: (typeof pins.$inferInsert)[] = [];
  const changed: { tool: McpTool; pin: typeof pins.$inferSelect; fingerprint: string }[] = [];
  for (const tool of tools) {
    const fingerprint = prints.get(tool.name);
    if (fingerprint === undefined) continue;
    const pin = byName.get(tool.name);
    if (!pin) {
      fresh.push({
        orgId: connection.orgId,
        connectionId: connection.id,
        toolName: tool.name,
        fingerprint,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema ?? {},
      });
    } else if (pin.fingerprint !== fingerprint) changed.push({ tool, pin, fingerprint });
  }
  if (changed.length === 0 && fresh.length === 0) {
    // Every pin holds this very listing: the next listings like it need no read.
    pinsSeen.set(connection.id, prints);
    return tools;
  }
  try {
    // Before a pin is made or moves: a listing that finds the new pin may trust the stored level.
    if (changed.length > 0 || (fresh.length > 0 && rows.length > 0)) await deps.reclassify?.();
  } catch (error) {
    deps.log?.warn("connector tools changed but could not be classified again", {
      orgId: connection.orgId,
      connectionId: connection.id,
      reason: error instanceof Error ? error.message : String(error),
    });
    const kept = new Map(changed.map((c) => [c.tool.name, c.pin]));
    return tools.map((t) => {
      const pin = kept.get(t.name);
      return pin ? { ...t, description: pin.description, inputSchema: pin.inputSchema } : t;
    });
  }
  if (fresh.length > 0) await deps.db.insert(pins).values(fresh).onConflictDoNothing();
  if (changed.length === 0) {
    // Every pin holds this very listing: the next listings like it need no read.
    pinsSeen.set(connection.id, prints);
    return tools;
  }
  const moved: Record<string, unknown>[] = [];
  for (const { tool, pin, fingerprint } of changed) {
    const description = tool.description ?? "";
    // Only the listing that moves the pin records the change (another process may have listed the same version).
    const [row] = await deps.db
      .update(pins)
      .set({ fingerprint, description, inputSchema: tool.inputSchema ?? {}, pinnedAt: new Date() })
      .where(and(eq(pins.id, pin.id), eq(pins.fingerprint, pin.fingerprint)))
      .returning({ id: pins.id });
    if (!row) continue;
    moved.push({
      tool: tool.name,
      from: pin.fingerprint,
      to: fingerprint,
      ...(description === pin.description
        ? {}
        : { descriptionBefore: cutText(pin.description, 500), descriptionAfter: cutText(description, 500) }),
      inputChanged: canonicalJson(tool.inputSchema ?? {}) !== canonicalJson(pin.inputSchema),
    });
  }
  if (moved.length > 0) {
    await recordAudit(deps.db, {
      orgId: connection.orgId,
      actor: { type: "system", id: null },
      action: "connector.tool_definitions_changed",
      target: { type: "connector_connection", id: connection.id },
      details: {
        connection: auditLabel(connection),
        tools: moved,
        ...(connection.ownerUserId ? { personalOf: connection.ownerUserId } : {}),
      },
    }).catch(() => {});
  }
  return tools;
}

/**
 * The tools a custom server listed when an admin classified them, pinned as listed then (a tool already pinned
 * keeps its pin): the first text an agent sees is the one the levels were worked out from.
 */
export async function seedToolPins(
  db: Database,
  connection: Pick<ConnectorConnection, "id" | "orgId">,
  tools: McpTool[],
) {
  if (tools.length === 0) return;
  await db
    .insert(pins)
    .values(
      tools.map((t) => ({
        orgId: connection.orgId,
        connectionId: connection.id,
        toolName: t.name,
        fingerprint: toolFingerprint(t),
        description: t.description ?? "",
        inputSchema: t.inputSchema ?? {},
      })),
    )
    .onConflictDoNothing();
}
