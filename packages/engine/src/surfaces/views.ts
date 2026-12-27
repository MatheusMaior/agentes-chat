import { and, asc, type Database, type Executor, eq, gt, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { agentsByHandle } from "../agents";
import { approvalTitleIn } from "../approval-wording";
import { type ApprovalView, getApproval, takesCertificate } from "../approvals";
import { connectorMark } from "../connectors/listing";
import { randomToken, sha256 } from "../crypto";
import { requireDesktopAccess } from "../desktop";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { getIssue } from "../issues";
import { publicPageLink } from "../message-links";
import { can, getMembership, requireActiveMembership, requirePermission } from "../organizations";
import { place } from "../places";
import { personLocale } from "../requester";
import { isRightHand } from "../right-hand";
import type { SecretRequestView } from "../secrets";
import { billingHold } from "../standing";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { VAULT_LIMITS, type VaultScope } from "../vault/service";
import { SEND_VIEW_LINK_TOOL, surfaceAllowed, surfaceOn } from "./config";
import { surfaceReaderOfRun } from "./deliveries";

/**
 * Pages of ours that open from a link in the outside chat, each built for one view (ADR 0187 §12): an agent's live
 * screen, the board of tasks, one task, the workspace's way to a plan while it waits for one, and a field to type a
 * secret in. The right hand asks for the screen, the board, a task and a secret for the Vault with `send_view_link` on
 * a turn that came from the surface; the plan view is minted by core alone, on a billing hold (`planViewLinks`), and
 * a secret view for an agent's request by its card's delivery (`secretViewLinks`). Three more open what the app would
 * show as a card: `connect_ai` (a key, or a plan's sign-in) and `connect` (an app's own sign-in, a mailbox, a
 * database), asked with `offer_connect_ai` and `offer_connect_app` on a surface turn (`surfaceConnectView`), and
 * `approval`, one waiting request decided on the page (`approvalViewLinks`). A link is minted when the reply's
 * delivery is listed, for the linked person alone, and its token is the proof: no sign-in. The page trades the token
 * for a session it keeps in its tab, and every request of that session checks again the link, the membership and what
 * the person may see. Every link opens again (a reload, another tab, another phone) until it runs out
 * (`VIEW_LINK_MS`) or its page did what it is for (a key saved, an account connected, an approval decided): then every
 * page of it ends at once and opening it again says so (`view.done`).
 *
 * ponytail: the link and its sessions are rows of `verifications`, like link codes. A table of their own when views
 * need listing, or closing from somewhere else.
 */

const { verifications, surfaceLinks, surfaceDeliveries, users, agents, agentRunSteps, secretRequests, notifications } =
  schema;

export const SURFACE_VIEW_KINDS = [
  "screen",
  "board",
  "task",
  "plan",
  "secret",
  "connect_ai",
  "connect",
  "approval",
] as const;
export type SurfaceViewKind = (typeof SURFACE_VIEW_KINDS)[number];
/** Listed only to a service that asks for them (`pages`): an older one can't read their kind. */
export const PAGE_VIEW_KINDS = ["connect_ai", "connect", "approval"] as const satisfies readonly SurfaceViewKind[];
const isPageKind = (kind: SurfaceViewKind) => (PAGE_VIEW_KINDS as readonly string[]).includes(kind);
/** The tools whose result may carry a view for the reply: the card tools send one in place of their card. */
const VIEW_TOOLS = [SEND_VIEW_LINK_TOOL, "offer_connect_ai", "offer_connect_app"];
/** The views the right hand may ask for. Never `plan`: only a billing hold makes one. */
const ASKED_VIEW_KINDS = ["screen", "board", "task", "secret"] as const satisfies readonly SurfaceViewKind[];

const HOUR_MS = 60 * 60_000;
/**
 * How long each kind's link lasts from when it is sent, and every page opened from it with it. A chat keeps a sent
 * button forever and a forwarded one opens for whoever has it, so a screen, whose page can take control of a computer,
 * lasts minutes, and a page that acts (a secret, a connection, an approval) ends sooner when it is done.
 */
export const VIEW_LINK_MS: Record<SurfaceViewKind, number> = {
  board: 48 * HOUR_MS,
  task: 48 * HOUR_MS,
  plan: 48 * HOUR_MS,
  connect_ai: 48 * HOUR_MS,
  connect: 48 * HOUR_MS,
  secret: 48 * HOUR_MS,
  approval: 48 * HOUR_MS,
  screen: 30 * 60_000,
};
/** How a link's lifetime reads in a tool result: "48 hours", "30 minutes". */
const lastsFor = (kind: SurfaceViewKind) => {
  const ms = VIEW_LINK_MS[kind];
  return ms >= HOUR_MS ? `${ms / HOUR_MS} hours` : `${ms / 60_000} minutes`;
};
/** A link's page path: `/v/connect-ai`. The web app routes it by the same name. */
export const viewPath = (kind: SurfaceViewKind) => `/v/${kind.replaceAll("_", "-")}`;
/** Taking control on a screen's page closes it this long after, at the latest. */
export const VIEW_CONTROL_MS = 15 * 60_000;
/** Links one reply carries at most. */
export const VIEWS_PER_REPLY = 3;
/**
 * Pages one link keeps open at once: an open past it ends that link's oldest page, so whoever taps now gets in and a
 * link that leaked grows no more than this many sessions. Its last opens are kept as many.
 */
export const VIEW_SESSIONS_PER_LINK = 20;

const linkId = (token: string) => `surface-view:${sha256(token)}`;
const sessionId = (secret: string) => `surface-view-session:${sha256(secret)}`;

/** What a link opens, for whom: kept on the tool's step, on the link and on the session. */
interface ViewGrant {
  kind: SurfaceViewKind;
  /** The agent whose screen it is, the task, or the workspace for its board or its plan. */
  targetId: string;
  userId: string;
  linkId: string;
  orgId: string;
  /** A screen's session after "Take control". */
  control?: true;
  /** A secret view for the Vault: what is saved, never its value. Absent on one that answers an agent's request. */
  draft?: SecretDraft;
  /** A `connect_ai` view: what the right hand offered. */
  ai?: ConnectAiDraft;
  /** A `connect` view: the app it connects. */
  app?: ConnectDraft;
  /** A `connect_ai` page's plan sign-ins, last begun last: the only ones the page reads or answers. */
  signIns?: { machineId: string; loginId: string }[];
  /** A `connect_ai` page core offered for a no-AI card: connecting there answers that card (`SURFACE_ANSWER_JOB`). */
  answers?: string;
  /** A `connect` page's mailbox, once its sign-in began: the only one the page may say is connected. */
  mailAccountId?: string;
  /** On a session: the id of its link's row, which ending the page's purpose marks done. */
  linkRow?: string;
}

/** What a `connect_ai` view offers, as `offer_connect_ai` was asked. */
export interface ConnectAiDraft {
  /** The way it leads with: a Claude plan, a ChatGPT plan, an API key; null for any. */
  what: "claude" | "chatgpt" | "api_key" | null;
  /** With `api_key`: whose key. */
  provider: string | null;
  /** The agents that think with a plan once it is signed in. */
  agentIds: string[];
}

/** What a `connect` view connects: a catalog connector or one-click server, a mailbox, or a database. */
export interface ConnectDraft {
  /** A catalog or preset id, `gmail` or `outlook` for a mailbox, `database` for a Postgres database. */
  connector: string;
  label: string;
  /** The person's own connection; a team's takes `manage_connectors`. */
  personal: boolean;
}

/** What a secret view saves in the Vault, checked when the right hand asked for it. Never a value. */
export interface SecretDraft {
  kind: "login" | "key";
  title: string;
  /** A login's site (https origin) and the username to keep with it. */
  website: string | null;
  username: string | null;
  /** A key's variable name. */
  keyName: string | null;
  scope: VaultScope;
  /** The agents that may use it. */
  agentIds: string[];
}

/**
 * A link's row: its grant, its last opens (`VIEW_SESSIONS_PER_LINK` of them, oldest first, each with the session row it
 * made), how many there were in all, and whether a page of it already did what it is for.
 */
interface ViewLinkRecord extends ViewGrant {
  opened?: { at: string; session: string }[];
  opens?: number;
  done?: true;
}

export interface SurfaceViewSession extends ViewGrant {
  expiresAt: Date;
  /** What the page's bar names: the agent, or the task. */
  subject: ViewSubject;
}

type ViewSubject =
  | { kind: "screen"; agentId: string; name: string }
  | { kind: "board" }
  | { kind: "task"; number: number; title: string }
  | { kind: "plan"; orgName: string }
  /** `requestId`: the agent's request it answers; null for one that saves to the Vault. */
  | { kind: "secret"; title: string; requestId: string | null }
  | { kind: "connect_ai" }
  | { kind: "connect"; label: string }
  | { kind: "approval"; approval: ApprovalView };

export const viewGone = () => new NotFoundError("This link ran out. Ask for a new one in the chat.", "view.gone");
const viewDone = () => new ConflictError("This was already done on this link.", "view.done");

const grantOf = (stored: unknown): ViewGrant | null => {
  const v = (stored ?? {}) as Partial<ViewGrant>;
  const known = SURFACE_VIEW_KINDS.includes(v.kind as SurfaceViewKind);
  return known && v.targetId && v.userId && v.linkId && v.orgId ? (v as ViewGrant) : null;
};

/** A row's value as the grant it holds. */
const storedGrant = (value: string | undefined): ViewGrant | null => {
  try {
    return value ? grantOf(JSON.parse(value)) : null;
  } catch {
    return null;
  }
};

/**
 * What the person may see of a view's object now, by the app's own rule for it: the agent's screen
 * (`requireDesktopAccess`), the task (`getIssue`), the board (a member), the plan (`manage_billing`, as the billing
 * link's own rule), a connection for the team (`manage_connectors`), a request to decide (`getApproval`'s
 * `canDecide`, while it waits). Throws what the app's route would.
 */
async function subjectOf(
  db: Database,
  grant: Pick<ViewGrant, "kind" | "targetId" | "userId" | "orgId" | "draft" | "app">,
): Promise<ViewSubject> {
  if (grant.kind === "board") return { kind: "board" };
  // Any member signs in their own plan; adding a key is checked when one is sent (`manage_credentials`).
  if (grant.kind === "connect_ai") return { kind: "connect_ai" };
  if (grant.kind === "connect") {
    if (!grant.app) throw new NotFoundError();
    if (!grant.app.personal) await requirePermission(db, grant.userId, grant.orgId, "manage_connectors");
    return { kind: "connect", label: grant.app.label };
  }
  if (grant.kind === "approval") {
    const approval = await getApproval(db, grant.userId, grant.orgId, grant.targetId);
    // The page draws a card, not all that one to read first holds, nor all of a long command, which could copy the
    // certificate it takes: those are decided in the app.
    if (approval.status !== "pending" || !approval.canDecide || approval.readFirst || takesCertificate(approval))
      throw new NotFoundError();
    return { kind: "approval", approval };
  }
  if (grant.kind === "secret") return secretSubject(db, grant);
  if (grant.kind === "plan") {
    const membership = await requirePermission(db, grant.userId, grant.orgId, "manage_billing");
    return { kind: "plan", orgName: membership.orgName };
  }
  if (grant.kind === "task") {
    const task = await getIssue(db, { type: "person", userId: grant.userId }, grant.orgId, { id: grant.targetId });
    return { kind: "task", number: task.number, title: task.title };
  }
  await requireDesktopAccess(db, grant.userId, grant.orgId, grant.targetId);
  const [agent] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(and(eq(agents.orgId, grant.orgId), eq(agents.id, grant.targetId)));
  if (!agent) throw new NotFoundError();
  return { kind: "screen", agentId: grant.targetId, name: agent.name };
}

/**
 * A secret view's subject: for the Vault, a team item still takes `manage_credentials`; for an agent's request, it is
 * still this person's and still waits for an answer.
 */
async function secretSubject(
  db: Database,
  grant: Pick<ViewGrant, "targetId" | "userId" | "orgId" | "draft">,
): Promise<ViewSubject> {
  const { draft } = grant;
  if (draft) {
    if (
      draft.scope === "team" &&
      !can(await requireActiveMembership(db, grant.userId, grant.orgId), "manage_credentials")
    )
      throw new ForbiddenError();
    return { kind: "secret", title: draft.title, requestId: null };
  }
  // Imported on use, as the Vault's code is: the request's module reaches the agents' computers.
  const { secretLabelOf, secretRequestView } = await import("../secrets");
  const [row] = await db
    .select()
    .from(secretRequests)
    .where(and(eq(secretRequests.orgId, grant.orgId), eq(secretRequests.id, grant.targetId)));
  // A card for several items is answered in the app: this page takes one value.
  if (!row || row.items || row.requestedForUserId !== grant.userId || secretRequestView(row).status !== "pending")
    throw new NotFoundError();
  return { kind: "secret", title: secretLabelOf(row), requestId: row.id };
}

/**
 * Whether the grant still stands: the surface is on, the link it was made for is the person's and active, their
 * account may use the surface, they are a member in good standing, and they may see what it shows. The subject, or
 * null.
 */
async function standing(db: Database, grant: ViewGrant): Promise<ViewSubject | null> {
  const surface = surfaceOn();
  if (!surface) return null;
  const [link] = await db
    .select({ email: users.email })
    .from(surfaceLinks)
    .innerJoin(users, eq(users.id, surfaceLinks.userId))
    .where(
      and(
        eq(surfaceLinks.id, grant.linkId),
        eq(surfaceLinks.userId, grant.userId),
        eq(surfaceLinks.surface, surface.id),
        eq(surfaceLinks.status, "active"),
      ),
    );
  if (!link || !surfaceAllowed(link.email)) return null;
  try {
    await requireActiveMembership(db, grant.userId, grant.orgId);
    return await subjectOf(db, grant);
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) return null;
    throw error;
  }
}

/** The view's name in the person's language, as its link's button and the page's bar say it. */
export function viewTitle(locale: AppLocale, subject: ViewSubject): string {
  if (subject.kind === "screen") return serverText(locale, "surface.view.title.screen", { name: subject.name });
  if (subject.kind === "task") return `#${subject.number} ${subject.title}`;
  if (subject.kind === "plan") return serverText(locale, "surface.view.title.plan", { org: subject.orgName });
  if (subject.kind === "secret") return serverText(locale, "surface.view.title.secret", { title: subject.title });
  if (subject.kind === "connect_ai") return serverText(locale, "connectAi.title.any");
  if (subject.kind === "connect") return serverText(locale, "surface.view.title.connect", { name: subject.label });
  if (subject.kind === "approval") {
    return serverText(locale, "surface.view.title.approval", { title: approvalTitleIn(locale, subject.approval) });
  }
  return serverText(locale, "surface.view.title.board");
}

// ── Asked for by the right hand ───────────────────────────────────────────────

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

async function requestView(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  const surface = surfaceOn();
  const refused = (content: string): ToolOutput => ({ content, isError: true });
  const reader = surface ? await surfaceReaderOfRun(ctx.db, ctx.orgId, ctx.runId, ctx.channelId) : null;
  if (!surface || !reader) {
    return refused(
      "Nobody reads this conversation on an outside chat right now, so no link is sent. In the app the person opens the screen, the board or the task themselves: say where it is.",
    );
  }
  const kind = input.view as (typeof ASKED_VIEW_KINDS)[number];
  if (!ASKED_VIEW_KINDS.includes(kind)) return refused(`Pick a view: ${ASKED_VIEW_KINDS.join(", ")}.`);
  let targetId = ctx.orgId;
  if (kind === "secret") return requestSecretView(input, ctx, { surface, reader, refused });
  if (kind === "screen") {
    const named = await agentsByHandle(ctx.db, ctx.orgId, [input.agent]);
    const agent = named.rows[0];
    if (!agent) return refused("Say whose screen in `agent`: the @handle of an agent of this workspace.");
    targetId = agent.id;
  }
  if (kind === "task") {
    const number = Number(input.task);
    if (!Number.isInteger(number) || number < 1) return refused("Say which task in `task`: its number.");
    const person = { type: "person" as const, userId: reader.userId };
    const task = await getIssue(ctx.db, person, ctx.orgId, { number }).catch(() => null);
    if (!task) return refused(`They see no task #${number}.`);
    targetId = task.id;
  }
  const grant: ViewGrant = { kind, targetId, orgId: ctx.orgId, ...reader };
  const subject = await standing(ctx.db, grant);
  if (!subject) {
    return refused(
      kind === "screen"
        ? "They may not watch this agent's whole screen, or it has none to show (a browser alone shows in the agentes.chat app). Say so in one line."
        : "They can't open this from there right now. Say so in one line.",
    );
  }
  const lasts = `It opens as often as they like for ${lastsFor(kind)}.`;
  return {
    content: `A link to ${viewTitle("en", subject)} goes with your reply on ${surface.name}, as a button that opens the page as them for whoever has it, so they should keep it to themselves. ${lasts} Say in one line what it opens and how long it works. Never write a link yourself.`,
    data: { surfaceView: grant },
  };
}

/** A view a reply sent a link to, as the app keeps it on the message (`meta.views`): what it opens, never a link. */
export interface SurfaceViewRef {
  kind: SurfaceViewKind;
  /** The agent whose screen it is, the task, or the workspace for its board. */
  id: string;
  /** The task's number: the app opens a task by it. */
  number?: number;
}

const IN_APP_NOTE =
  "The same reply in the agentes.chat app carries a button that opens this page there too. Write your line so it reads right in both places: say what it opens, without saying which app the button is in.";

/**
 * `requestView`, and the same view for the app (`appView`, the reply's `meta.views`): there its button opens the page
 * in the app, under the app's own rules for who may see it.
 */
async function requestViewBoth(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  const out = await requestView(input, ctx);
  const grant = out.isError ? null : grantOf(out.data?.surfaceView);
  if (!grant) return out;
  const appView: SurfaceViewRef = {
    kind: grant.kind,
    id: grant.targetId,
    ...(grant.kind === "task" ? { number: Number(input.task) } : {}),
  };
  return { ...out, content: `${out.content} ${IN_APP_NOTE}`, data: { ...out.data, appView } };
}

/**
 * A secret view for the Vault: what the person types there is saved as the login or key `input.secret` describes,
 * checked here by the Vault's own rules, so the page only takes a value. A team item falls back to a personal one for
 * someone who can't manage credentials.
 */
async function requestSecretView(
  input: Record<string, unknown>,
  ctx: ToolContext,
  {
    surface,
    reader,
    refused,
  }: {
    surface: { name: string };
    reader: { userId: string; linkId: string };
    refused: (content: string) => ToolOutput;
  },
): Promise<ToolOutput> {
  const asked = (input.secret ?? {}) as Record<string, unknown>;
  const { cleanKeyName, cleanKind, cleanScope, cleanText, cleanWebsite } = await import("../vault/items");
  let draft: SecretDraft;
  let personalOnly = false;
  try {
    const kind = cleanKind(asked.kind);
    if (kind !== "login" && kind !== "key")
      return refused(
        "This page is for a password or a key: a contact is saved with vault_save, and a person adds a certificate in the Vault.",
      );
    const website = kind === "login" ? cleanWebsite(str(asked.website)) : null;
    const keyName = kind === "key" ? cleanKeyName(str(asked.keyName)) : null;
    const username =
      kind === "login" ? cleanText(str(asked.username), VAULT_LIMITS.username, "username") || null : null;
    const title =
      cleanText(str(asked.title), VAULT_LIMITS.title, "title") || (website ? new URL(website).host : (keyName ?? ""));
    let scope = cleanScope(asked.scope ?? "personal");
    const membership = await getMembership(ctx.db, reader.userId, ctx.orgId);
    if (scope === "team" && !(membership && can(membership, "manage_credentials"))) {
      scope = "personal";
      personalOnly = true;
    }
    const handles = Array.isArray(asked.agents) ? asked.agents : [];
    const named = await agentsByHandle(ctx.db, ctx.orgId, handles);
    if (named.missing.length > 0)
      return refused(`No agent here goes by ${named.missing.map((h) => `@${h}`).join(", ")}.`);
    const agentIds = handles.length > 0 ? named.rows.map((r) => r.id) : [ctx.agentId];
    draft = { kind, title, website, username, keyName, scope, agentIds };
  } catch (error) {
    if (error instanceof ValidationError) return refused(`${error.message}. Fix it and call again.`);
    throw error;
  }
  const grant: ViewGrant = { kind: "secret", targetId: ctx.orgId, orgId: ctx.orgId, ...reader, draft };
  if (!(await standing(ctx.db, grant)))
    return refused("They can't open this from there right now. Say so in one line.");
  const fallback = personalOnly
    ? " They can't manage the team's credentials, so it is saved as theirs alone: say so in a few words."
    : "";
  return {
    content: `A button to type ${draft.title} goes with your reply on ${surface.name}. It opens a page for them alone, as often as they like for ${lastsFor("secret")} or until it is saved. The value goes straight into the Vault and never reaches you or this chat. A line here says when it is saved.${fallback} Say in one line what to tap, and never ask for the value in the chat.`,
    data: { surfaceView: grant },
  };
}

/**
 * A card tool on a surface turn (`offer_connect_ai`, `offer_connect_app`): instead of a card the surface can't show,
 * a page of ours goes with the reply, where the person does what the card's dialog would. Null when nobody reads the
 * run on a surface now: the tool posts its card as in the app.
 */
export async function surfaceConnectView(
  ctx: ToolContext,
  /** `byKey`: the app connects with a key alone, which no page of ours takes. */
  view: { kind: "connect_ai"; ai: ConnectAiDraft } | { kind: "connect"; app: ConnectDraft; byKey?: boolean },
): Promise<ToolOutput | null> {
  const surface = surfaceOn();
  const reader = surface ? await surfaceReaderOfRun(ctx.db, ctx.orgId, ctx.runId, ctx.channelId) : null;
  if (!surface || !reader) return null;
  if (view.kind === "connect" && view.byKey) {
    return {
      content: `${view.app.label} connects with a key, typed in the agentes.chat app (${place("connectors")}), never in this chat. Say so in one line.`,
      isError: true,
    };
  }
  const asked = view.kind === "connect" ? { kind: view.kind, app: view.app } : view;
  const grant: ViewGrant = { ...asked, targetId: ctx.orgId, orgId: ctx.orgId, ...reader };
  if (!(await standing(ctx.db, grant))) {
    return {
      content:
        view.kind === "connect"
          ? `Connecting ${view.app.label} for the whole team is for admins, and they can't. Say so in one line, and offer to ask an admin.`
          : "They can't open this from there right now. Say so in one line.",
      isError: true,
    };
  }
  const what =
    view.kind === "connect_ai"
      ? "they sign in with their AI plan or add an API key"
      : view.app.connector === "database"
        ? "they type the database's connection string"
        : `they sign in to ${view.app.label}`;
  return {
    content: `A button goes with your reply on ${surface.name}: it opens a page of ours for them alone, as often as they like for ${lastsFor(view.kind)} or until it is connected, where ${what}. Nothing typed there passes through you or this chat, and a line here says when it is connected. Say in one line what to tap. Never ask for a key, password or code in the chat.`,
    data: { surfaceView: grant },
  };
}

/**
 * `send_view_link`, the right hand's alone and only where a surface is on: it asks for a link to one page of ours to
 * go out with its reply. Nothing is minted here and the model never reads a link, so none can end up in its words.
 */
export function createSurfaceViewToolSource(): ToolSource {
  const tool: ToolDefinition = {
    name: SEND_VIEW_LINK_TOOL,
    description:
      "Send the person a link that opens one page of ours inside the outside chat they are reading you on, with no sign-in: an agent's live screen (where they may also take control of it), the board of the workspace's tasks, or one task. Use it when they ask to see, watch or open any of these, or to take control of an agent's computer. With view secret it opens a field where they type a password or key that goes straight into the Vault, never through the chat: use it whenever they want to save one, or a task needs one. The link goes with your next reply as a button, opens as them for whoever has it, and stops by itself: a board, a task or a secret after 2 days (a secret once saved), a screen after 30 minutes. Only for a conversation they read on the outside chat: in the app it sends nothing.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        view: {
          type: "string",
          enum: [...ASKED_VIEW_KINDS],
          description:
            "screen: an agent's live screen, with Take control on it. board: the workspace's tasks. task: one task. secret: a field to type a password or key into the Vault.",
        },
        agent: { type: "string", minLength: 1, maxLength: 64, description: "With `screen`: the agent's @handle." },
        task: { type: "integer", minimum: 1, description: "With `task`: the task's number." },
        secret: {
          type: "object",
          description: "With `secret`: what is saved. Never the value: they type it on the page.",
          properties: {
            kind: {
              type: "string",
              enum: ["login", "key"],
              description: "login: a site's password. key: an API key or token.",
            },
            title: {
              type: "string",
              maxLength: VAULT_LIMITS.title,
              description: "Its name in the Vault. Default: the site, or the key's name.",
            },
            website: { type: "string", maxLength: VAULT_LIMITS.website, description: "A login's site, https." },
            username: {
              type: "string",
              maxLength: VAULT_LIMITS.username,
              description: "A login's username, when known.",
            },
            keyName: {
              type: "string",
              maxLength: 64,
              description: "A key's variable name, capitals, digits and _ (like GITHUB_TOKEN).",
            },
            scope: {
              type: "string",
              enum: ["personal", "team"],
              description: "personal (default): theirs alone. team: the workspace's.",
            },
            agents: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 64 },
              maxItems: 20,
              description: "@handles of the agents that may use it. Default: you.",
            },
          },
          required: ["kind"],
          additionalProperties: false,
        },
      },
      required: ["view"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Send a link to a page (${str(input.view)})` }),
    execute: requestViewBoth,
  };
  return {
    name: "surface-views",
    async tools(ctx) {
      if (!ctx.runId || !surfaceOn()) return [];
      const [agent] = await ctx.db
        .select({ builtin: agents.builtin })
        .from(agents)
        .where(and(eq(agents.orgId, ctx.orgId), eq(agents.id, ctx.agentId)));
      return isRightHand(agent) ? [tool] : [];
    },
  };
}

// ── Minted as the delivery is listed ──────────────────────────────────────────

/**
 * The views the run asked for before it posted this message and after its last one that went out on the surface,
 * oldest first. A line the surface never got (work in progress, a quiet notice) takes no link with it.
 */
async function askedBefore(
  db: Executor,
  orgId: string,
  message: { id: string; agentRunId: string | null },
): Promise<ViewGrant[]> {
  if (!message.agentRunId) return [];
  const posted = sql`(select s.seq from ${agentRunSteps} s where s.run_id = ${message.agentRunId} and s.kind = 'message' and s.data->>'messageId' = ${message.id} limit 1)`;
  const rows = await db
    .select({ data: agentRunSteps.data })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, orgId),
        eq(agentRunSteps.runId, message.agentRunId),
        eq(agentRunSteps.kind, "tool_result"),
        or(...VIEW_TOOLS.map((name) => sql`${agentRunSteps.data}->>'name' = ${name}`)),
        sql`${agentRunSteps.data}->'data' ? 'surfaceView'`,
        sql`${agentRunSteps.seq} < ${posted}`,
        sql`${agentRunSteps.seq} > coalesce((select max(p.seq) from ${agentRunSteps} p where p.run_id = ${message.agentRunId} and p.kind = 'message' and p.seq < ${posted} and exists (select 1 from ${surfaceDeliveries} d where d.kind = 'reply' and d.message_id = (p.data->>'messageId')::uuid)), -1)`,
      ),
    )
    .orderBy(asc(agentRunSteps.seq));
  return rows.flatMap((r) => {
    const grant = grantOf((r.data.data as { surfaceView?: unknown } | undefined)?.surfaceView);
    return grant ? [grant] : [];
  });
}

export interface SurfaceViewLink {
  kind: SurfaceViewKind;
  title: string;
  url: string;
}

/**
 * The links a reply's delivery carries, minted now: one per view its run asked for, for the link the delivery goes
 * out on and that person alone, while they may still see it. Each listing mints new ones, so a link's time starts as
 * the service gets it. The token is shown here once and kept only hashed.
 */
export async function viewLinksOf(
  db: Database,
  orgId: string,
  message: { id: string; agentRunId: string | null },
  link: { id: string; userId: string },
  locale: AppLocale,
  /** `secrets`, `pages`: the service shows a secret view, the `PAGE_VIEW_KINDS` (an older one can't read them). */
  options: { secrets?: boolean; pages?: boolean } = {},
): Promise<SurfaceViewLink[]> {
  const asked = (await askedBefore(db, orgId, message)).filter(
    (g) =>
      g.linkId === link.id &&
      g.userId === link.userId &&
      g.orgId === orgId &&
      (g.kind !== "secret" || options.secrets === true) &&
      (!isPageKind(g.kind) || options.pages === true),
  );
  const what = (g: ViewGrant) =>
    `${g.kind}:${g.targetId}:${g.draft?.keyName ?? g.draft?.website ?? g.app?.connector ?? ""}`;
  const unique = asked.filter((g, i) => asked.findIndex((o) => what(o) === what(g)) === i);
  const out: SurfaceViewLink[] = [];
  for (const { control: _, ...grant } of unique.slice(0, VIEWS_PER_REPLY)) {
    const subject = await standing(db, grant);
    if (subject) out.push(await mint(db, grant, viewTitle(locale, subject)));
  }
  return out;
}

/** A link's token, kept hashed, and the link that shows it once. */
async function mint(db: Database, grant: ViewGrant, title: string): Promise<SurfaceViewLink> {
  const token = randomToken(32);
  await db.insert(verifications).values({
    id: Bun.randomUUIDv7(),
    identifier: linkId(token),
    value: JSON.stringify(grant),
    expiresAt: new Date(Date.now() + VIEW_LINK_MS[grant.kind]),
  });
  // After the `#`: a browser sends no fragment to a server, so the token stays out of every request and log.
  return { kind: grant.kind, title, url: publicPageLink(`${viewPath(grant.kind)}#t=${token}`) };
}

/**
 * The plan view for the linked person, minted now: one link while the workspace waits on a billing hold and they may
 * pay for it (`manage_billing`), none otherwise. Only the billing service writes a billing hold, so a server with no
 * billing service never mints one.
 */
export async function planViewLinks(
  db: Database,
  orgId: string,
  link: { id: string; userId: string },
  locale: AppLocale,
): Promise<SurfaceViewLink[]> {
  if ((await billingHold(db, orgId)) === null) return [];
  const grant: ViewGrant = { kind: "plan", targetId: orgId, userId: link.userId, linkId: link.id, orgId };
  const subject = await standing(db, grant);
  return subject ? [await mint(db, grant, viewTitle(locale, subject))] : [];
}

/**
 * The `connect_ai` view a no-AI card offers on the surface, minted now: it opens on the way the card's message asked
 * for (`intent`, `provider`), its plan sign-in thinks for `agentId`, and connecting there answers the message the
 * card kept (`answers`). None while the person may not open it, or could do nothing there: no key to add
 * (`manage_credentials`) and no computer to sign a plan in on.
 */
export async function connectAiViewLinks(
  db: Database,
  orgId: string,
  link: { id: string; userId: string },
  card: { id: string; agentId: string; intent?: unknown; provider?: unknown },
  locale: AppLocale,
): Promise<SurfaceViewLink[]> {
  const what = card.intent === "claude" || card.intent === "chatgpt" || card.intent === "api_key" ? card.intent : null;
  const provider = what === "api_key" && typeof card.provider === "string" ? card.provider : null;
  const grant: ViewGrant = {
    kind: "connect_ai",
    targetId: orgId,
    userId: link.userId,
    linkId: link.id,
    orgId,
    ai: { what, provider, agentIds: [card.agentId] },
    answers: card.id,
  };
  const subject = await standing(db, grant);
  if (!subject) return [];
  const membership = await getMembership(db, link.userId, orgId);
  const { signInMachine } = await import("./connect-views");
  if (!membership || (!can(membership, "manage_credentials") && !(await signInMachine(db, grant)))) return [];
  return [await mint(db, grant, viewTitle(locale, subject))];
}

/**
 * The secret view for an agent's request, minted now: one link while the request still waits on the linked person,
 * none otherwise. The page seals the value to the agent's computer, as the app's card does.
 */
export async function secretViewLinks(
  db: Database,
  orgId: string,
  link: { id: string; userId: string },
  requestId: string,
  locale: AppLocale,
): Promise<SurfaceViewLink[]> {
  const grant: ViewGrant = { kind: "secret", targetId: requestId, userId: link.userId, linkId: link.id, orgId };
  const subject = await standing(db, grant);
  return subject ? [await mint(db, grant, viewTitle(locale, subject))] : [];
}

/**
 * The approval view for one request, minted now: one link while it waits and the linked person may decide it, none
 * otherwise.
 */
export async function approvalViewLinks(
  db: Database,
  orgId: string,
  link: { id: string; userId: string },
  approvalId: string,
  locale: AppLocale,
): Promise<SurfaceViewLink[]> {
  const grant: ViewGrant = { kind: "approval", targetId: approvalId, userId: link.userId, linkId: link.id, orgId };
  const subject = await standing(db, grant);
  return subject ? [await mint(db, grant, viewTitle(locale, subject))] : [];
}

/**
 * For a nudge: a page for each request that waits on the linked person in the workspace (an approval they decide, an
 * agent's request for a secret), oldest first and at most `VIEWS_PER_REPLY`, so the nudge is answered where it is read.
 */
export async function waitingViewLinks(
  db: Database,
  orgId: string,
  link: { id: string; userId: string },
  locale: AppLocale,
  options: { secrets: boolean; pages: boolean },
): Promise<SurfaceViewLink[]> {
  const kinds = [...(options.pages ? ["approval"] : []), ...(options.secrets ? ["secret_request"] : [])];
  if (kinds.length === 0) return [];
  const rows = await db
    .select({
      kind: notifications.kind,
      groupKey: notifications.groupKey,
      source: notifications.source,
      latest: notifications.latest,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, orgId),
        eq(notifications.userId, link.userId),
        eq(notifications.waiting, true),
        isNull(notifications.doneAt),
        inArray(notifications.kind, kinds),
      ),
    )
    .orderBy(asc(notifications.createdAt))
    .limit(VIEWS_PER_REPLY * 3);
  const out: SurfaceViewLink[] = [];
  for (const row of rows) {
    if (out.length >= VIEWS_PER_REPLY) break;
    const approvalId = row.kind === "approval" ? row.source.approvalId : null;
    const grant: ViewGrant | null =
      typeof approvalId === "string"
        ? { kind: "approval", targetId: approvalId, userId: link.userId, linkId: link.id, orgId }
        : row.kind === "secret_request"
          ? {
              kind: "secret",
              targetId: row.groupKey.slice("secret_request:".length),
              userId: link.userId,
              linkId: link.id,
              orgId,
            }
          : null;
    const subject = grant ? await standing(db, grant).catch(() => null) : null;
    if (!grant || !subject) continue;
    // A request asked in a confidential thread (ADR 0190) keeps no title on its notification: none leaves for the
    // chat app either.
    const sealed = row.kind === "approval" && !row.latest.title;
    out.push(
      await mint(
        db,
        grant,
        sealed ? serverText(locale, "surface.view.title.approvalSealed") : viewTitle(locale, subject),
      ),
    );
  }
  return out;
}

// ── Opened by the page ────────────────────────────────────────────────────────

export interface SurfaceViewInfo {
  kind: SurfaceViewKind;
  /** A screen's page whose person took control on it. */
  control: boolean;
  orgId: string;
  orgName: string;
  title: string;
  /** The agent whose screen it shows, and its name for the page's words. */
  agentId: string | null;
  agentName: string | null;
  /** The task it shows. */
  taskId: string | null;
  /** When the page closes. */
  expiresAt: string;
  /** The same, as milliseconds from this answer: a phone's own clock may be wrong. */
  closesInMs: number;
  /** The person's language: the page is written in it. */
  locale: AppLocale;
  /** The outside chat's name, for "ask for a new one in …". */
  surface: string;
}

async function infoOf(db: Database, session: SurfaceViewSession): Promise<SurfaceViewInfo> {
  const [membership, locale] = await Promise.all([
    getMembership(db, session.userId, session.orgId),
    personLocale(db, session.userId),
  ]);
  return {
    kind: session.kind,
    control: session.control === true,
    orgId: session.orgId,
    orgName: membership?.orgName ?? "",
    title: viewTitle(locale, session.subject),
    agentId: session.kind === "screen" ? session.targetId : null,
    agentName: session.subject.kind === "screen" ? session.subject.name : null,
    taskId: session.kind === "task" ? session.targetId : null,
    expiresAt: session.expiresAt.toISOString(),
    closesInMs: Math.max(0, session.expiresAt.getTime() - Date.now()),
    locale,
    surface: surfaceOn()?.name ?? "",
  };
}

/**
 * The page trades its link's token for a session: the secret it then sends with every request, kept only hashed. A
 * link trades again until it ends (a reload, another tab, another phone), each session ending with it or when the
 * link's `VIEW_SESSIONS_PER_LINK` later opens push it out, and each open is kept on the link's row. `view.done` once a
 * page of it did what it is for; `view.gone` for one that ran out, never existed, or whose person lost what it shows.
 */
export async function openSurfaceView(
  db: Database,
  token: string,
): Promise<{ session: string; view: SurfaceViewInfo }> {
  const at = new Date();
  const secret = randomToken(32);
  const live = and(eq(verifications.identifier, linkId(token)), gt(verifications.expiresAt, at));
  const opened = await db.transaction(async (tx) => {
    // Locked: two opens at once each keep their session in the link's list, and the cap counts both.
    const [row] = await tx
      .select({ id: verifications.id, value: verifications.value, expiresAt: verifications.expiresAt })
      .from(verifications)
      .where(live)
      .for("update");
    const stored = storedGrant(row?.value) as ViewLinkRecord | null;
    if (!row || !stored) return null;
    if (stored.done) return "done" as const;
    const { opened: earlier = [], opens = 0, ...grant } = stored;
    const value = JSON.stringify({ ...grant, linkRow: row.id });
    const session = { id: Bun.randomUUIDv7(), identifier: sessionId(secret), value };
    const last = [...earlier, { at: at.toISOString(), session: session.id }];
    const ended = last.splice(0, Math.max(0, last.length - VIEW_SESSIONS_PER_LINK)).map((o) => o.session);
    if (ended.length > 0) await tx.delete(verifications).where(inArray(verifications.id, ended));
    await tx.insert(verifications).values({ ...session, expiresAt: row.expiresAt });
    const record: ViewLinkRecord = { ...grant, opened: last, opens: opens + 1 };
    await tx
      .update(verifications)
      .set({ value: JSON.stringify(record), updatedAt: at })
      .where(eq(verifications.id, row.id));
    return { grant, expiresAt: row.expiresAt };
  });
  if (opened === "done") throw viewDone();
  if (!opened) throw viewGone();
  const subject = await standing(db, opened.grant);
  if (!subject) {
    await db.delete(verifications).where(eq(verifications.identifier, sessionId(secret)));
    throw viewGone();
  }
  return { session: secret, view: await infoOf(db, { ...opened.grant, expiresAt: opened.expiresAt, subject }) };
}

/**
 * The session behind a page's secret, checked whole on every use (`standing`): `view.gone` once its time is up, its
 * link or membership ended, or the person may no longer see what it shows.
 */
export async function surfaceViewSession(db: Database, secret: string): Promise<SurfaceViewSession> {
  const [row] = await db
    .select({ value: verifications.value, expiresAt: verifications.expiresAt })
    .from(verifications)
    .where(and(eq(verifications.identifier, sessionId(secret)), gt(verifications.expiresAt, new Date())));
  const grant = storedGrant(row?.value);
  const subject = grant ? await standing(db, grant) : null;
  if (!row || !grant || !subject) throw viewGone();
  return { ...grant, expiresAt: row.expiresAt, subject };
}

/** What the page shows around its view. */
export const surfaceViewInfo = async (db: Database, secret: string) => infoOf(db, await surfaceViewSession(db, secret));

/**
 * The person took control on a screen's page: the session is a control one from now, and closes `VIEW_CONTROL_MS`
 * from now at the latest, never later than it would have.
 */
export async function markViewControl(db: Database, secret: string): Promise<SurfaceViewInfo> {
  const session = await surfaceViewSession(db, secret);
  if (session.kind !== "screen") throw new ForbiddenError("This page shows no screen", "view.not_allowed");
  const { expiresAt: was, subject, ...grant } = session;
  const expiresAt = new Date(Math.min(was.getTime(), Date.now() + VIEW_CONTROL_MS));
  await db
    .update(verifications)
    .set({ value: JSON.stringify({ ...grant, control: true }), expiresAt })
    .where(eq(verifications.identifier, sessionId(secret)));
  return infoOf(db, { ...grant, control: true, expiresAt, subject });
}

/** What a plan view's page shows: whose plan, whether the workspace still waits for one, and the way back to the chat. */
export interface SurfaceViewPlan {
  orgName: string;
  /** Still on a billing hold: the page offers the plan, or, back from paying, waits for the hold to lift. */
  held: boolean;
  surface: string;
  /** Opens the outside chat with nothing typed. */
  backUrl: string;
}

export async function viewPlan(db: Database, session: SurfaceViewSession): Promise<SurfaceViewPlan> {
  if (session.subject.kind !== "plan") throw new ForbiddenError("This page shows no plan", "view.not_allowed");
  const surface = surfaceOn();
  return {
    orgName: session.subject.orgName,
    held: (await billingHold(db, session.orgId)) !== null,
    surface: surface?.name ?? "",
    backUrl: surface?.openUrl.replace("{text}", "") ?? "",
  };
}

/** What a secret view's page shows: what is saved (or the agent's request it answers), and the way back to the chat. */
export interface SurfaceViewSecret {
  /** Saving to the Vault: what, where it is kept and who may use it. Null on a page that answers a request. */
  draft:
    | (Omit<SecretDraft, "agentIds"> & {
        /** The person may keep it as the team's (`manage_credentials`). */
        canTeam: boolean;
        /** The agents that may use it, by name. */
        agents: string[];
        /**
         * Per scope the page may pick: saving there replaces a value already in the Vault (the same key name, or the
         * same login with the draft's username), whose access stays as it is.
         */
        replaces: Record<"personal" | "team", boolean>;
      })
    | null;
  /** The agent's request the page answers. */
  request: SecretRequestView | null;
  /** The agent that asked, by name. */
  agent: string | null;
  surface: string;
  /** Opens the outside chat with nothing typed. */
  backUrl: string;
}

export async function viewSecretPage(db: Database, session: SurfaceViewSession): Promise<SurfaceViewSecret> {
  if (session.subject.kind !== "secret") throw new ForbiddenError("This page takes no secret", "view.not_allowed");
  const surface = surfaceOn();
  const back = { surface: surface?.name ?? "", backUrl: surface?.openUrl.replace("{text}", "") ?? "" };
  const namesOf = async (ids: string[]) =>
    ids.length === 0
      ? []
      : (
          await db
            .select({ id: agents.id, name: agents.name })
            .from(agents)
            .where(and(eq(agents.orgId, session.orgId), inArray(agents.id, ids)))
        )
          .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
          .map((a) => a.name);
  const { draft } = session;
  if (draft) {
    const membership = await getMembership(db, session.userId, session.orgId);
    const { draftItem } = await import("./secret-view");
    const { agentIds, ...rest } = draft;
    const canTeam = Boolean(membership && can(membership, "manage_credentials"));
    const saved = (ownerUserId: string | null) =>
      draftItem(db, session.orgId, ownerUserId, draft, draft.username).then(Boolean);
    return {
      draft: {
        ...rest,
        canTeam,
        agents: await namesOf(agentIds),
        replaces: { personal: await saved(session.userId), team: canTeam && (await saved(null)) },
      },
      request: null,
      agent: null,
      ...back,
    };
  }
  const { secretRequestView } = await import("../secrets");
  const [row] = await db
    .select()
    .from(secretRequests)
    .where(and(eq(secretRequests.orgId, session.orgId), eq(secretRequests.id, session.targetId)));
  if (!row) throw viewGone();
  const [agent] = await namesOf([row.agentId]);
  return { draft: null, request: secretRequestView(row), agent: agent ?? null, ...back };
}

/**
 * The page did what it is for (a value saved, an account connected, a request decided): its link is marked done and
 * every page opened from it ends. False when this page had already ended, so a write made under the same transaction
 * can be the only one: a second answer, from this page or another of the link's, waits on the link's row, then finds
 * its page gone.
 */
export async function endSurfaceView(db: Executor, secret: string): Promise<boolean> {
  const own = and(eq(verifications.identifier, sessionId(secret)), gt(verifications.expiresAt, new Date()));
  return db.transaction(async (tx) => {
    const [session] = await tx.select({ value: verifications.value }).from(verifications).where(own);
    const linkRow = storedGrant(session?.value)?.linkRow;
    const [link] = linkRow
      ? await tx
          .select({ value: verifications.value })
          .from(verifications)
          .where(eq(verifications.id, linkRow))
          .for("update")
      : [];
    const ended = (await tx.delete(verifications).where(own).returning({ id: verifications.id })).length > 0;
    const record = storedGrant(link?.value) as ViewLinkRecord | null;
    if (ended && linkRow && record) {
      const pages = (record.opened ?? []).map((o) => o.session);
      if (pages.length > 0) await tx.delete(verifications).where(inArray(verifications.id, pages));
      await tx
        .update(verifications)
        .set({ value: JSON.stringify({ ...record, opened: [], done: true }), updatedAt: new Date() })
        .where(eq(verifications.id, linkRow));
    }
    return ended;
  });
}

/** The sign-ins a page keeps: one begun late, after another was picked, can still be given up on by its own id. */
const VIEW_SIGN_INS = 5;

/** Adds a sign-in the page began to its session, under the row's lock: two begun at once both stay. */
export async function addViewSignIn(db: Database, secret: string, signIn: { machineId: string; loginId: string }) {
  const own = and(eq(verifications.identifier, sessionId(secret)), gt(verifications.expiresAt, new Date()));
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ value: verifications.value }).from(verifications).where(own).for("update");
    const grant = storedGrant(row?.value);
    if (!grant) return;
    const signIns = [...(grant.signIns ?? []), signIn].slice(-VIEW_SIGN_INS);
    await tx
      .update(verifications)
      .set({ value: JSON.stringify({ ...grant, signIns }) })
      .where(own);
  });
}

/** Keeps a change to a page's grant (the mailbox its sign-in began) on its session, which closes when it would have. */
export async function updateViewSession(db: Executor, secret: string, session: SurfaceViewSession): Promise<void> {
  const { expiresAt: _, subject: __, ...grant } = session;
  await db
    .update(verifications)
    .set({ value: JSON.stringify(grant) })
    .where(and(eq(verifications.identifier, sessionId(secret)), gt(verifications.expiresAt, new Date())));
}

const backTo = () => {
  const surface = surfaceOn();
  return { surface: surface?.name ?? "", backUrl: surface?.openUrl.replace("{text}", "") ?? "" };
};

/** The agents' names in the order of their ids. */
async function agentNames(db: Database, orgId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), inArray(agents.id, ids)));
  return rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map((a) => a.name);
}

/** What a `connect_ai` page shows: the way offered first, what the person may do, and the way back to the chat. */
export interface SurfaceViewConnectAi {
  what: ConnectAiDraft["what"];
  provider: string | null;
  /** The person may add the workspace's API key (`manage_credentials`). */
  canKey: boolean;
  /** The agents that think with a plan once signed in, by name. */
  agents: string[];
  surface: string;
  backUrl: string;
}

export async function viewConnectAiPage(db: Database, session: SurfaceViewSession): Promise<SurfaceViewConnectAi> {
  if (session.kind !== "connect_ai") throw new ForbiddenError("This page connects no AI", "view.not_allowed");
  const membership = await getMembership(db, session.userId, session.orgId);
  const ai = session.ai ?? { what: null, provider: null, agentIds: [] };
  return {
    what: ai.what,
    provider: ai.provider,
    canKey: Boolean(membership && can(membership, "manage_credentials")),
    agents: await agentNames(db, session.orgId, ai.agentIds),
    ...backTo(),
  };
}

/** What a `connect` page shows: the app, whose connection it makes, and the way back to the chat. */
export interface SurfaceViewConnect {
  connector: string;
  label: string;
  /** Its mark, as the connectors store shows it (`connectorMark`): null for a monogram. */
  iconUrl: string | null;
  brandColor: string | null;
  personal: boolean;
  /** `oauth`: the app's own sign-in; `database`: a connection string typed on the page. */
  way: "oauth" | "database";
  surface: string;
  backUrl: string;
}

export function viewConnectPage(session: SurfaceViewSession): SurfaceViewConnect {
  const { app } = session;
  if (session.kind !== "connect" || !app) throw new ForbiddenError("This page connects no app", "view.not_allowed");
  return {
    connector: app.connector,
    label: app.label,
    ...connectorMark(app.connector),
    personal: app.personal,
    way: app.connector === "database" ? "database" : "oauth",
    ...backTo(),
  };
}

/** What an approval page shows: the request as the app's card reads it, the agent that asked, the way back. */
export interface SurfaceViewApproval {
  approval: ApprovalView;
  agent: string | null;
  surface: string;
  backUrl: string;
}

export async function viewApprovalPage(db: Database, session: SurfaceViewSession): Promise<SurfaceViewApproval> {
  if (session.subject.kind !== "approval") throw new ForbiddenError("This page decides nothing", "view.not_allowed");
  const { approval } = session.subject;
  const [agent] = await agentNames(db, session.orgId, [approval.agentId]);
  return { approval, agent: agent ?? null, ...backTo() };
}
