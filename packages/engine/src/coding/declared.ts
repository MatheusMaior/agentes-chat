import { findPullRequestUrl } from "@agenteschat/adapters";
import { z } from "zod";
import { type CodingMcpCall, type CodingSession, type CodingStep, codingBranch } from "./provider";
import { cleanLine, type ListedSession, mcpData, type SessionCan, type SessionSource, stepBody } from "./source";

/**
 * Where an MCP server says its sessions can be named with `#` (ADR 0320): this key in the `_meta` of the tool that
 * lists them. `docs/session-sources.md` is its documentation.
 */
export const SESSIONS_META_KEY = "chat.agentes/sessions";

const name = z.string().regex(/^[\w./:-]{1,128}$/);
const argument = z.string().regex(/^[\w-]{1,64}$/);
/** `thread.title`: names, one inside the other. */
const place = z.string().regex(/^[\w-]{1,64}(\.[\w-]{1,64}){0,5}$/);
/** A tool alone, its arguments by our names, or with the names it gives them. */
const tool = <T extends z.ZodRawShape>(args: T) =>
  z.preprocess((value) => (typeof value === "string" ? { tool: value } : value), z.object({ tool: name, ...args }));
const STATES = ["working", "waiting", "completed", "failed", "stopped"] as const;
const FIELDS = ["id", "title", "project", "state", "updatedAt", "text", "url", "branch", "prUrl"] as const;
type Field = (typeof FIELDS)[number];

const declaration = z.object({
  /** The app's name for people. Without it, the connection's. */
  name: z.string().trim().min(1).max(60).optional(),
  list: z.object({ query: argument.default("query"), items: place.default("sessions") }).prefault({}),
  read: tool({ id: argument.default("id"), session: place.optional() }),
  send: tool({ id: argument.default("id"), text: argument.default("text") }).optional(),
  stop: tool({ id: argument.default("id") }).optional(),
  steps: tool({ id: argument.default("id"), after: argument.default("after") }).optional(),
  /** Where a field is, for one that isn't under its own name. */
  fields: z.partialRecord(z.enum(FIELDS), place).default({}),
  /** The app's words for a state. */
  states: z.record(z.string().max(64), z.enum(STATES)).default({}),
});
export type SessionsDeclaration = z.infer<typeof declaration>;

/** A server's declaration as it sent it, or null: one we can't read offers nothing, and breaks nothing. */
export function readDeclaration(raw: unknown): SessionsDeclaration | null {
  if (raw === null || raw === undefined || JSON.stringify(raw).length > 8000) return null;
  return declaration.safeParse(raw).data ?? null;
}

/** The tools that only look, which a server must also list as such: `#` calls them with nobody pressing anything. */
export const readingTools = (declared: SessionsDeclaration, list: string) =>
  [list, declared.read.tool, declared.steps?.tool].filter((t) => t !== undefined);

const LISTED = 30;
/** Pages of one read of its steps, as for an app we adapt. */
const PAGES = 5;
const step = z.object({
  position: z.number().int().nonnegative(),
  kind: z.enum(["read", "search", "run", "edit", "web", "tool", "agent", "ship", "say", "me"]),
  status: z.enum(["running", "done", "failed"]).default("done"),
  label: z.string().default(""),
  change: z.enum(["create", "edit", "delete", "move"]).optional(),
  additions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  text: z.string().optional(),
  at: z.iso.datetime({ offset: true }),
});
const stepsPage = z.object({ steps: z.array(z.unknown()), more: z.boolean().default(false) });

function at(value: unknown, path: string): unknown {
  let found = value;
  for (const key of path.split(".")) {
    if (typeof found !== "object" || found === null || !Object.hasOwn(found, key)) return undefined;
    found = (found as Record<string, unknown>)[key];
  }
  return found;
}

function httpsUrl(value: string | undefined) {
  if (!value || value.length > 2048 || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
}

/** A server's own sessions, read by the names it declared. */
export function declaredSource(
  declared: SessionsDeclaration,
  list: string,
  app: { name: string; icon: string | null },
  callTool: CodingMcpCall,
): SessionSource {
  const { read, send, stop, steps } = declared;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await callTool(tool, args);
    // Its words may echo a credential or a private prompt: only that it refused goes on.
    if (result.isError) throw new Error(`The connected app refused ${tool}`);
    return mcpData(result);
  };
  const text = (value: unknown, field: Field) => {
    const found = at(value, declared.fields[field] ?? field);
    return typeof found === "string" ? found : typeof found === "number" ? String(found) : undefined;
  };
  const stateOf = (value: unknown): CodingSession["state"] => {
    const said = text(value, "state") ?? "";
    if (Object.hasOwn(declared.states, said)) return declared.states[said] ?? "completed";
    // A word nobody explained is a session at rest: never one people wait on for ever.
    return STATES.find((state) => state === said) ?? "completed";
  };

  async function readSession(session: CodingSession): Promise<CodingSession> {
    const answer = await call(read.tool, { [read.id]: session.id });
    const found = read.session ? at(answer, read.session) : answer;
    if (typeof found !== "object" || found === null) throw new Error(`Invalid response to ${read.tool}`);
    const said = text(found, "text")?.trim() || undefined;
    return {
      id: session.id,
      state: stateOf(found),
      text: said,
      branch: codingBranch(text(found, "branch")),
      url: httpsUrl(text(found, "url")) ?? session.url,
      prUrl: httpsUrl(text(found, "prUrl")) ?? findPullRequestUrl(said) ?? session.prUrl,
    };
  }

  const can: SessionCan[] = [
    ...(send ? (["send"] as const) : []),
    ...(stop ? (["stop"] as const) : []),
    ...(steps ? (["steps"] as const) : []),
  ];
  return {
    app: { id: null, name: cleanLine(declared.name ?? app.name, 60) || "MCP", icon: app.icon },
    can,
    async list(query) {
      const found = at(
        await call(list, query ? { [declared.list.query]: query.slice(0, 200) } : {}),
        declared.list.items,
      );
      if (!Array.isArray(found)) throw new Error(`Invalid response to ${list}`);
      return found.slice(0, LISTED).flatMap((item): ListedSession[] => {
        const id = text(item, "id");
        const title = text(item, "title");
        if (!id || id.length > 512 || /\p{Cc}/u.test(id) || !title) return [];
        const updated = Date.parse(text(item, "updatedAt") ?? "");
        return [
          {
            id,
            title,
            project: text(item, "project") ?? "",
            state: stateOf(item),
            updatedAt: new Date(Number.isNaN(updated) ? 0 : updated).toISOString(),
          },
        ];
      });
    },
    open: () => ({
      read: readSession,
      async send(session, prompt) {
        if (!send) throw new Error("This app takes no messages");
        await call(send.tool, { [send.id]: session.id, [send.text]: prompt });
        return { ...session, state: "working", text: undefined };
      },
      async stop(session) {
        if (!stop) throw new Error("This app can't be stopped from here");
        await call(stop.tool, { [stop.id]: session.id });
        return readSession(session);
      },
      ...(steps && {
        async activity(session, after) {
          const done: CodingStep[] = [];
          let last = after;
          let more = true;
          for (let i = 0; more && i < PAGES; i++) {
            const page = stepsPage.parse(await call(steps.tool, { [steps.id]: session.id, [steps.after]: last }));
            // One step in a shape we don't know must not hide the others.
            const found = page.steps.flatMap((raw) => step.safeParse(raw).data ?? []).filter((s) => s.position > last);
            for (const { text: said, label, ...s } of found)
              done.push({
                ...s,
                itemId: String(s.position),
                label: cleanLine(label, 400),
                ...(said?.trim() && { body: stepBody(said) }),
              });
            more = page.more && found.length > 0;
            last = Math.max(last, ...found.map((s) => s.position));
          }
          const { state } = await readSession(session);
          const running = done.filter((s) => s.status === "running").map((s) => s.position - 1);
          return { state, steps: done, after: more ? last : Math.max(-1, Math.min(last, ...running)), behind: more };
        },
      }),
    }),
  };
}
