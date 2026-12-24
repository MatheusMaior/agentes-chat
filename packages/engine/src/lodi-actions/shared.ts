import { eq, schema } from "@agenteschat/db";
import { listChannels, namesChannel, typedChannelName } from "../channels";
import { findMember } from "../chat-tools";
import { ValidationError } from "../errors";
import { canonicalJson } from "../tools/json-schema";
import type { ToolContext } from "../tools/types";
import type { ActionDeps, ActionServices } from "../workspace-actions";

/** What the catalog's entries (`workspace-actions.ts` and `lodi-actions/*`) share: reading input and names. */

export type Input = Record<string, unknown>;
export type ActionRow = typeof schema.agentActions.$inferSelect;

/**
 * The thing an action would change already is that way (someone made it since the card was posted, or another card
 * did): a card applied then ends as stale (`decideWorkspaceAction`), never as an error its reader can't act on.
 */
export class AlreadySoError extends ValidationError {
  constructor(message: string) {
    super(message, "action.already");
  }
}

export const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
export const list = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
export const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
export const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
export const sameSet = (a: readonly string[], b: readonly string[]) => same([...a].sort(), [...b].sort());
/** The state Undo leaves from and the one it puts back (Redo: the other way). */
export const fromTo = (a: ActionRow, direction: "undo" | "redo"): [Record<string, unknown>, Record<string, unknown>] =>
  direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
/** A receipt's words, typed as `ActionDone` keeps them (an entry's returns differ in which words they carry). */
export const words = (w: Record<string, string>) => w;
/** Only the keys `from` names, of `now`: a receipt compares what it changed and nothing else. */
export const pickOf = (now: Record<string, unknown>, from: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(from).map((k) => [k, now[k] ?? null]));

export const agentRef = { type: "string", minLength: 1, maxLength: 64, description: "Its @handle." } as const;
export const idRef = (what: string) => ({ type: "string", minLength: 36, maxLength: 36, description: what }) as const;

const EVERYONE_NAMES = new Set(["everyone", "todos", "@everyone", "@todos"]);
/** A name that stands for the `everyone` role. */
export const isEveryoneName = (name: string) => EVERYONE_NAMES.has(name.trim().toLowerCase());

/** A role by name (`everyone` and its words too), or why not. */
export async function roleNamed(ctx: Pick<ToolContext, "db" | "orgId">, name: string) {
  const rows = await ctx.db
    .select({ id: schema.orgRoles.id, name: schema.orgRoles.name, kind: schema.orgRoles.kind })
    .from(schema.orgRoles)
    .where(eq(schema.orgRoles.orgId, ctx.orgId));
  const key = name.trim().toLowerCase();
  const hit = isEveryoneName(key)
    ? rows.find((r) => r.kind === "everyone")
    : rows.find((r) => r.kind === "custom" && r.name.toLowerCase() === key);
  return (
    hit ??
    `No role "${name}". Roles here: ${
      rows
        .filter((r) => r.kind === "custom")
        .map((r) => r.name)
        .join(", ") || "none but everyone"
    }.`
  );
}

/** Several roles by name, or why not. */
export async function rolesNamed(ctx: Pick<ToolContext, "db" | "orgId">, names: string[]) {
  const out: { id: string; name: string }[] = [];
  for (const n of names) {
    const role = await roleNamed(ctx, n);
    if (typeof role === "string") return role;
    out.push(role);
  }
  return out;
}

/** One member by @handle, email or name, or why not. */
export async function personNamed(ctx: Pick<ToolContext, "db" | "orgId">, who: string) {
  const found = await findMember(ctx, who);
  if (found.length === 1 && found[0]) return found[0];
  return found.length
    ? `Several people match "${who}": ${found.map((m) => (m.handle ? `${m.name} (@${m.handle})` : m.name)).join(", ")}. Ask which one.`
    : `No one called "${who}" in this workspace.`;
}

/** A channel the person sees, by name. */
export async function channelNamed(ctx: Pick<ToolContext, "db" | "orgId">, person: string, name: string) {
  const wanted = typedChannelName(name);
  const channel = (await listChannels(ctx.db, person, ctx.orgId)).find((c) => namesChannel(c.name, wanted));
  return channel ?? `They see no channel #${wanted}.`;
}

/** One row of `rows` whose `name` is `name` (any case), or why not, naming the others. */
export function oneNamed<T extends { name: string }>(rows: T[], name: string, what: string): T | string {
  const key = name.trim().toLowerCase();
  const hits = rows.filter((r) => r.name.toLowerCase() === key);
  if (hits.length === 1 && hits[0]) return hits[0];
  const names = rows.map((r) => r.name).join(", ") || "none";
  return hits.length
    ? `Several ${what}s are called "${name}". Ask which one.`
    : `No ${what} "${name}". Here: ${names}.`;
}

/** The server's own wiring an entry needs (a webhook's keys, the connectors' adapters), or why it can't from here. */
export function serviceOf<K extends keyof ActionServices>(deps: ActionDeps, key: K): NonNullable<ActionServices[K]> {
  const s = deps.services?.[key];
  if (!s) throw new ValidationError("This server can't do that from the chat: do it in the app.", "action.no_service");
  return s as NonNullable<ActionServices[K]>;
}
