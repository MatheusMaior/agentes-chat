import { createMemoryPubSub } from "@agenteschat/adapters";
import { and, eq, inArray, isNull, schema } from "@agenteschat/db";
import { LOCALE_CODES } from "@agenteschat/i18n/locale";
import { ownDomainAllowed } from "../agent-mail/addresses";
import {
  addOwnDomain,
  checkNewDomain,
  checkOwnDomain,
  getOwnDomain,
  removeOwnDomain,
  setOwnDomainInUse,
} from "../agent-mail/domains";
import { releaseAccountAgents } from "../ai-accounts/agents";
import { planKeyFallbackOn, setPlanKeyFallback } from "../ai-accounts/fallback";
import { endCover, getMyCovers, setMyCover } from "../approval-covers";
import { cancelAheadApproval, runApprovalNow } from "../approvals";
import { setOrgAccent } from "../avatars";
import { setAccountServes, takeBackPlan } from "../brain-settings";
import { makeDefaultCredential } from "../credentials";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { cancelSuggestion, renewInviteLink, suggestPerson, turnOffInviteLink } from "../invite-requests";
import { setMachinePause } from "../machine-pause";
import { deleteMachine, renameMachine } from "../machines";
import { setMyLocale, updateMyProfile } from "../organizations";
import { getPersonLimits, type PersonLimits, setPersonLimits } from "../person-usage";
import { placeName } from "../places";
import { getRightHandApprovals, setRightHandApprovals } from "../right-hand-approvals";
import { getSandboxSettings, updateSandboxSettings } from "../sandbox";
import type { ToolContext } from "../tools/types";
import type { ActionDeps, WorkspaceAction } from "../workspace-actions";
import {
  AlreadySoError,
  fromTo,
  idRef,
  obj,
  oneNamed,
  personNamed,
  pickOf,
  rolesNamed,
  same,
  str,
  words,
} from "./shared";

const { approvals, machineAccounts, machines, organizationInviteLinks, organizations, providerCredentials, users } =
  schema;

type Ctx = Pick<ToolContext, "db" | "orgId">;
const NANO_PER_USD = 1_000_000_000;
const usd = (v: unknown) => (typeof v === "number" ? Math.round(v * NANO_PER_USD) : v === null ? null : undefined);
const orgName = async (deps: Pick<ActionDeps, "db">, orgId: string) =>
  (await deps.db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)))[0]
    ?.name ?? "";

// ── AI keys and plans ────────────────────────────────────────────────────────

const defaultOf = async (deps: Pick<ActionDeps, "db">, orgId: string, provider: string) =>
  ((
    await deps.db
      .select({ ids: schema.organizationSettings.defaultCredentialIds })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, orgId))
  )[0]?.ids?.[provider] as string | undefined) ?? null;

const aiKeyAction: WorkspaceAction = {
  id: "ai_key",
  does: "Make an AI key the default of its provider for the workspace (agents without a key of their own use it). Adding, checking and removing keys: offer_connect_ai and remove_ai_key.",
  input: {
    type: "object",
    properties: {
      key: { type: "string", minLength: 1, maxLength: 120, description: "Its name, as Chaves de IA shows it." },
    },
    required: ["key"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_credentials",
  async resolve(ctx, _person, input) {
    const rows = await ctx.db
      .select({ id: providerCredentials.id, name: providerCredentials.label })
      .from(providerCredentials)
      .where(and(eq(providerCredentials.orgId, ctx.orgId), isNull(providerCredentials.revokedAt)));
    const key = oneNamed(rows, str(input.key), "AI key");
    if (typeof key === "string") return key;
    return { input: { credentialId: key.id }, words: words({ name: key.name }) };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.credentialId);
    const [row] = await deps.db.select().from(providerCredentials).where(eq(providerCredentials.id, id));
    if (!row) throw new NotFoundError("The key is gone", "action.target_gone");
    const before = await defaultOf(deps, orgId, row.provider);
    if (before === id) throw new AlreadySoError(`${row.label} already is the default`);
    await makeDefaultCredential(deps.db, actorId, orgId, id);
    return {
      target: { type: "workspace", id, title: row.label },
      words: words({ name: row.label }),
      before: { provider: row.provider, id: before },
      after: { provider: row.provider, id },
      // No key was the default before: nothing to put back.
      ...(before ? {} : { final: true }),
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    if ((await defaultOf(deps, a.orgId, str(from.provider))) !== from.id) throw changedSince();
    await makeDefaultCredential(deps.db, actorId, a.orgId, str(to.id));
    return undefined;
  },
};

/** The person's own plans (AI sign-ins on a computer), by their name or email. */
async function myPlan(ctx: Ctx, person: string, name: string) {
  const rows = await ctx.db
    .select({ id: machineAccounts.id, label: machineAccounts.label, email: machineAccounts.email })
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, ctx.orgId), eq(machineAccounts.createdBy, person)));
  const unique = [...new Map(rows.map((r) => [r.id, { id: r.id, name: r.email || r.label }])).values()];
  const key = name.trim().toLowerCase();
  const hit = unique.filter(
    (r) => r.name.toLowerCase() === key || rows.some((x) => x.id === r.id && x.label.toLowerCase() === key),
  );
  if (hit.length === 1 && hit[0]) return hit[0];
  if (!name && unique.length === 1 && unique[0]) return unique[0];
  return `${hit.length ? "Several" : "No"} plans of theirs match "${name}". Theirs: ${unique.map((r) => r.name).join(", ") || "none"}.`;
}

const servesOf = async (deps: Pick<ActionDeps, "db">, orgId: string, id: string) =>
  (
    await deps.db
      .select({ serves: machineAccounts.serves })
      .from(machineAccounts)
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, id)))
  )[0]?.serves ?? null;

const planSettingsAction: WorkspaceAction = {
  id: "plan_settings",
  does: "An AI plan's settings. serves: whether the person's own plan thinks for everyone's agents or only theirs. take_back: take their plan back from the agents someone else gave it to. release: take agents off their plan. key_fallback: whether agents on a plan that hits its limit go on with the workspace's API key (admins).",
  input: {
    type: "object",
    properties: {
      op: { enum: ["serves", "take_back", "release", "key_fallback"] },
      plan: { type: "string", maxLength: 200, description: "Its email or name, as AI shows it (leave out with one)." },
      serves: { enum: ["everyone", "owner"] },
      agents: {
        type: "array",
        items: { type: "string", maxLength: 64 },
        maxItems: 50,
        description: "@handles (release).",
      },
      on: { type: "boolean", description: "key_fallback." },
    },
    required: ["op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["take_back", "release"],
  needs: null,
  async resolve(ctx, person, input) {
    const op = str(input.op);
    if (op === "key_fallback") {
      if (typeof input.on !== "boolean") return "Say on or off.";
      return { input: { op, on: input.on }, words: words({ variant: `fallback_${input.on ? "on" : "off"}` }) };
    }
    const plan = await myPlan(ctx, person, str(input.plan));
    if (typeof plan === "string") return plan;
    if (op === "serves" && !str(input.serves)) return "Say everyone or owner.";
    let agentIds: string[] = [];
    if (op === "release") {
      const handles = (Array.isArray(input.agents) ? input.agents : []).map(str);
      const rows = await ctx.db
        .select({ id: schema.agents.id, handle: schema.agents.handle })
        .from(schema.agents)
        .where(
          and(
            eq(schema.agents.orgId, ctx.orgId),
            inArray(
              schema.agents.handle,
              handles.map((h) => h.replace(/^@/, "")),
            ),
          ),
        );
      if (rows.length === 0) return "Say which agents (@handles).";
      agentIds = rows.map((r) => r.id);
    }
    return {
      input: {
        op,
        accountId: plan.id,
        ...(op === "serves" ? { serves: str(input.serves) } : {}),
        ...(op === "release" ? { agentIds } : {}),
      },
      words: words({ name: plan.name, variant: op === "serves" ? `serves_${str(input.serves)}` : op }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const op = str(input.op);
    const p = { db: deps.db, pubsub: deps.pubsub };
    if (op === "key_fallback") {
      const before = await planKeyFallbackOn(deps.db, orgId);
      if (before === input.on) throw new AlreadySoError("It already is like that");
      await setPlanKeyFallback(deps.db, actorId, orgId, input.on);
      return {
        target: { type: "workspace", id: orgId, title: await orgName(deps, orgId) },
        words: words({ variant: `fallback_${input.on ? "on" : "off"}` }),
        before: { on: before },
        after: { on: input.on },
      };
    }
    const id = str(input.accountId);
    const [row] = await deps.db
      .select({ label: machineAccounts.label, email: machineAccounts.email })
      .from(machineAccounts)
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, id)));
    const name = row?.email || row?.label || "";
    const target = { type: "workspace" as const, id, title: name };
    if (op === "take_back") {
      const { agentIds } = await takeBackPlan(p, actorId, orgId, id);
      if (agentIds.length === 0) throw new ConflictError("No one else's agent thinks with it");
      return { target, words: words({ name, variant: op }), final: true };
    }
    if (op === "release") {
      await releaseAccountAgents(p, actorId, orgId, id, { agentIds: (input.agentIds as string[]) ?? [] });
      return { target, words: words({ name, variant: op }), final: true };
    }
    const before = await servesOf(deps, orgId, id);
    if (before === input.serves) throw new AlreadySoError("It already is like that");
    await setAccountServes(p, actorId, orgId, id, input.serves);
    return {
      target,
      words: words({ name, variant: `serves_${str(input.serves)}` }),
      before: { serves: before },
      after: { serves: input.serves },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    if ("on" in from) {
      if ((await planKeyFallbackOn(deps.db, a.orgId)) !== from.on) throw changedSince();
      await setPlanKeyFallback(deps.db, actorId, a.orgId, to.on);
      return undefined;
    }
    if ((await servesOf(deps, a.orgId, a.targetId)) !== from.serves) throw changedSince();
    await setAccountServes(deps, actorId, a.orgId, a.targetId, to.serves);
    return undefined;
  },
};

// ── Approvals ────────────────────────────────────────────────────────────────

const approvalAction: WorkspaceAction = {
  id: "approval",
  does: 'On one approval: withdraw an action approved ahead (or its request) before its time, or "Rodar este agora": run an approved action waiting its turn behind another run\'s requests.',
  input: {
    type: "object",
    properties: { approval: idRef("Its id."), op: { enum: ["cancel", "run_now"] } },
    required: ["approval", "op"],
    additionalProperties: false,
  },
  // Neither puts anything back (an action run ahead of its turn, an approval withdrawn): a card.
  mode: "card",
  needs: "approve_actions",
  async resolve(ctx, _person, input) {
    const [row] = await ctx.db
      .select({ id: approvals.id, tool: approvals.tool })
      .from(approvals)
      .where(and(eq(approvals.orgId, ctx.orgId), eq(approvals.id, str(input.approval))));
    if (!row) return `No approval ${str(input.approval)}.`;
    const op = input.op === "cancel" ? "cancel" : "run_now";
    return { input: { approvalId: row.id, op }, words: words({ tool: row.tool, variant: op }) };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.approvalId);
    const op = input.op === "cancel" ? "cancel" : "run_now";
    const view =
      op === "cancel"
        ? await cancelAheadApproval({ db: deps.db, pubsub: deps.pubsub ?? createMemoryPubSub() }, actorId, orgId, id)
        : await runApprovalNow(deps, actorId, orgId, id);
    return {
      target: { type: "workspace", id, title: view.tool },
      words: words({ tool: view.tool, variant: op }),
      final: true,
    };
  },
};

const coverOf = async (deps: Pick<ActionDeps, "db">, userId: string, orgId: string) => {
  const { cover } = await getMyCovers(deps.db, userId, orgId);
  return cover ? { userId: cover.userId, mode: cover.mode, risky: cover.risky, endsAt: cover.endsAt } : null;
};

const myCoverAction: WorkspaceAction = {
  id: "my_cover",
  does: "For the person themselves: who covers their approvals (always, or only while they're out; risky ones too or not), until when, or end it.",
  input: {
    type: "object",
    properties: {
      person: { type: "string", maxLength: 200, description: "Who covers them; leave out to end the cover." },
      mode: { enum: ["always", "while_out"] },
      risky: { type: "boolean", description: "Risky approvals too (default false)." },
      until: { type: "string", maxLength: 40, description: "ISO 8601; leave out: until they change it." },
    },
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(ctx, _person, input) {
    if (!str(input.person)) return { input: { end: true }, words: words({ variant: "end" }) };
    const who = await personNamed(ctx, str(input.person));
    if (typeof who === "string") return who;
    return {
      input: {
        userId: who.userId,
        mode: input.mode === "while_out" ? "while_out" : "always",
        risky: input.risky === true,
        endsAt: str(input.until) || null,
      },
      words: words({ name: who.name }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const before = await coverOf(deps, actorId, orgId);
    if (input.end === true) {
      if (!before) throw new ValidationError("No one covers them");
      await endCover(deps, actorId, orgId, actorId);
      return {
        target: { type: "person", id: actorId },
        words: words({ variant: "end" }),
        before: { cover: before },
        after: { cover: null },
      };
    }
    const cover = {
      userId: str(input.userId),
      mode: input.mode as "always" | "while_out",
      risky: input.risky === true,
      endsAt: (input.endsAt as string | null) ?? null,
    };
    await setMyCover(deps, actorId, orgId, cover);
    const [who] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, cover.userId));
    return {
      target: { type: "person", id: actorId },
      words: words({ name: who?.name ?? "" }),
      before: { cover: before },
      after: { cover: await coverOf(deps, actorId, orgId) },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    if (actorId !== a.targetId) throw new ConflictError("Only who it was for undoes it", "action.not_undoable");
    const [from, to] = fromTo(a, direction);
    if (!same(await coverOf(deps, actorId, a.orgId), from.cover)) throw changedSince();
    const cover = to.cover as Parameters<typeof setMyCover>[3] | null;
    if (cover) await setMyCover(deps, actorId, a.orgId, cover);
    else await endCover(deps, actorId, a.orgId, actorId);
    return undefined;
  },
};

const RIGHT_HAND_FIELDS = { enabled: "on", newAgents: "new_agents", agentChanges: "agent_changes" } as const;

const rightHandApprovalsAction: WorkspaceAction = {
  id: "right_hand_approvals",
  does: "For the person themselves: whether their right hand decides their approvals for them (on), and whether that covers proposed new agents and changes to agents, with its spend cap per agent and their guidance.",
  input: {
    type: "object",
    properties: {
      on: { type: "boolean" },
      new_agents: { type: "boolean" },
      agent_changes: { type: "boolean" },
      budget_cap_usd: { type: "number", minimum: 0, maximum: 50 },
      guidance: { type: "string", maxLength: 2000 },
    },
    additionalProperties: false,
  },
  mode: "now",
  standing: true,
  needs: null,
  self: true,
  async resolve(_ctx, _person, input) {
    if (Object.keys(input).length === 0) return "Say what changes.";
    return { input, words: words(input.on === false ? { variant: "off" } : {}) };
  },
  async run(deps, actorId, orgId, input) {
    const patch = {
      ...Object.fromEntries(
        Object.entries(RIGHT_HAND_FIELDS).flatMap(([k, i]) => (typeof input[i] === "boolean" ? [[k, input[i]]] : [])),
      ),
      ...(typeof input.budget_cap_usd === "number"
        ? { budgetCapNanoUsd: Math.round(input.budget_cap_usd * NANO_PER_USD) }
        : {}),
      ...(typeof input.guidance === "string" ? { guidance: input.guidance } : {}),
    };
    const now = await getRightHandApprovals(deps.db, actorId, orgId);
    const before = pickOf(now as unknown as Record<string, unknown>, patch);
    if (same(before, patch)) throw new AlreadySoError("It already is like that");
    await setRightHandApprovals(deps, actorId, orgId, patch);
    return {
      target: { type: "person", id: actorId },
      words: words(input.on === false ? { variant: "off" } : {}),
      before,
      after: patch,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    if (actorId !== a.targetId) throw new ConflictError("Only who it was for undoes it", "action.not_undoable");
    const [from, to] = fromTo(a, direction);
    const now = await getRightHandApprovals(deps.db, actorId, a.orgId);
    if (!same(pickOf(now as unknown as Record<string, unknown>, from), from)) throw changedSince();
    await setRightHandApprovals(deps, actorId, a.orgId, to);
    return undefined;
  },
};

// ── People and the workspace ─────────────────────────────────────────────────

const inviteLinkAction: WorkspaceAction = {
  id: "invite_link",
  does: `An invitation link (${placeName("invites")}): give it 30 more days, or turn it off (nobody new asks with it, and the requests through it close). Making and changing links stays in Settings.`,
  input: {
    type: "object",
    properties: { op: { enum: ["renew", "off"] }, link: idRef("Its id; leave out for the workspace's only live one.") },
    required: ["op"],
    additionalProperties: false,
  },
  // Neither puts anything back (a link kept alive longer, or turned off): a card.
  mode: "card",
  needs: "invite_people",
  async resolve(ctx, _person, input) {
    const live = await ctx.db
      .select({ id: organizationInviteLinks.id })
      .from(organizationInviteLinks)
      .where(and(eq(organizationInviteLinks.orgId, ctx.orgId), isNull(organizationInviteLinks.revokedAt)));
    const id = str(input.link) || (live.length === 1 ? live[0]?.id : "");
    if (!id || !live.some((l) => l.id === id))
      return live.length ? "Several links are live: say which (its id)." : "No invitation link is live.";
    const op = input.op === "off" ? "off" : "renew";
    return { input: { linkId: id, op }, words: words({ variant: op }) };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.linkId);
    if (input.op === "off") await turnOffInviteLink(deps, actorId, orgId, id);
    else await renewInviteLink(deps.db, actorId, orgId, id);
    return {
      target: { type: "workspace", id: orgId, title: await orgName(deps, orgId) },
      words: words({ variant: input.op === "off" ? "off" : "renew" }),
      final: true,
    };
  },
};

const suggestPersonAction: WorkspaceAction = {
  id: "suggest_person",
  does: "For a member who may not invite: suggest someone by email (whoever may invite answers it), or take back their suggestion still waiting.",
  input: {
    type: "object",
    properties: {
      email: { type: "string", minLength: 3, maxLength: 254 },
      note: { type: "string", maxLength: 300 },
      cancel: { type: "boolean" },
    },
    required: ["email"],
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(_ctx, _person, input) {
    const email = str(input.email).toLowerCase();
    return {
      input: { email, ...(str(input.note) ? { note: str(input.note) } : {}), cancel: input.cancel === true },
      words: { email, ...(input.cancel === true ? { variant: "cancel" } : {}) },
    };
  },
  async run(deps, actorId, orgId, input) {
    const email = str(input.email);
    const target = { type: "person" as const, id: actorId };
    if (input.cancel === true) {
      const [row] = await deps.db
        .select({ id: schema.organizationJoinRequests.id })
        .from(schema.organizationJoinRequests)
        .where(
          and(
            eq(schema.organizationJoinRequests.orgId, orgId),
            eq(schema.organizationJoinRequests.email, email),
            eq(schema.organizationJoinRequests.suggestedByUserId, actorId),
            eq(schema.organizationJoinRequests.status, "pending"),
          ),
        );
      if (!row) throw new NotFoundError("No suggestion of theirs waits for that address");
      await cancelSuggestion(deps, actorId, orgId, row.id);
      return { target, words: words({ email, variant: "cancel" }), final: true };
    }
    const { id } = await suggestPerson(deps, actorId, orgId, { email, note: str(input.note) || null });
    return { target, words: words({ email }), after: { requestId: id } };
  },
  async revert(deps, actorId, a, direction) {
    if (direction === "redo") throw new ConflictError("Suggest them again instead", "action.not_undoable");
    await cancelSuggestion(deps, actorId, a.orgId, str(obj(a.after).requestId));
    return undefined;
  },
};

const ACCENT = { type: "string", pattern: "^#[0-9a-fA-F]{6}$", description: '"#rrggbb"; "" for the default.' };

const accentAction: WorkspaceAction = {
  id: "workspace_accent",
  does: "The workspace's accent color (the color its agents' looks derive from), or back to the default.",
  input: {
    type: "object",
    properties: { accent: { anyOf: [ACCENT, { const: "" }] } },
    required: ["accent"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "configure",
  async resolve(_ctx, _person, input) {
    const accent = str(input.accent).toLowerCase() || null;
    return { input: { accent }, words: words(accent ? { color: accent } : { variant: "default" }) };
  },
  async run(deps, actorId, orgId, input) {
    const [org] = await deps.db
      .select({ accent: organizations.accent, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    const accent = (input.accent as string | null) ?? null;
    if ((org?.accent ?? null) === accent) throw new AlreadySoError("It already is like that");
    await setOrgAccent(deps, actorId, orgId, accent);
    return {
      target: { type: "workspace", id: orgId, title: org?.name ?? "" },
      words: words(accent ? { color: accent } : { variant: "default" }),
      before: { accent: org?.accent ?? null },
      after: { accent },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const [org] = await deps.db
      .select({ accent: organizations.accent })
      .from(organizations)
      .where(eq(organizations.id, a.orgId));
    if ((org?.accent ?? null) !== (from.accent ?? null)) throw changedSince();
    await setOrgAccent(deps, actorId, a.orgId, (to.accent as string | null) ?? null);
    return undefined;
  },
};

const usageLimitsAction: WorkspaceAction = {
  id: "usage_limits",
  does: `People's monthly AI spend limits (${placeName("ai")}): the default, one role's or one person's (null: none), what happens at the limit (block their agents' new work, or notify admins), and the 80% warning.`,
  input: {
    type: "object",
    properties: {
      default_usd: { type: ["number", "null"], minimum: 0, maximum: 100_000 },
      role: { type: "string", maxLength: 80 },
      person: { type: "string", maxLength: 200 },
      usd: { type: ["number", "null"], minimum: 0, maximum: 100_000, description: "The role's or person's limit." },
      on_limit: { enum: ["block", "notify"] },
      warn: { type: "boolean" },
    },
    additionalProperties: false,
  },
  mode: "now",
  needs: "configure",
  async resolve(ctx, _person, input) {
    if (Object.keys(input).length === 0) return "Say what changes.";
    const out: Record<string, unknown> = { ...input };
    if (str(input.role)) {
      const roles = await rolesNamed(ctx, [str(input.role)]);
      if (typeof roles === "string") return roles;
      out.roleId = roles[0]?.id;
    }
    if (str(input.person)) {
      const who = await personNamed(ctx, str(input.person));
      if (typeof who === "string") return who;
      out.userId = who.userId;
    }
    if ((out.roleId || out.userId) && input.usd === undefined) return "Say their limit (usd, or null for none).";
    return { input: out, words: words({ name: str(input.person) || str(input.role) }) };
  },
  async run(deps, actorId, orgId, input) {
    const before = await getPersonLimits(deps.db, actorId, orgId);
    const next: PersonLimits = structuredClone(before);
    if (input.default_usd !== undefined) next.default = usd(input.default_usd) ?? null;
    if (str(input.roleId)) next.roles[str(input.roleId)] = usd(input.usd) ?? null;
    if (str(input.userId)) next.people[str(input.userId)] = usd(input.usd) ?? null;
    if (input.on_limit === "block" || input.on_limit === "notify") next.onLimit = input.on_limit;
    if (typeof input.warn === "boolean") next.warn = input.warn;
    if (same(before, next)) throw new AlreadySoError("The limits already are like that");
    await setPersonLimits(deps.db, actorId, orgId, next);
    return {
      target: { type: "workspace", id: orgId, title: await orgName(deps, orgId) },
      words: words({ name: str(input.person) || str(input.role) }),
      before: before as unknown as Record<string, unknown>,
      after: (await getPersonLimits(deps.db, actorId, orgId)) as unknown as Record<string, unknown>,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    if (!same(await getPersonLimits(deps.db, actorId, a.orgId), from)) throw changedSince();
    await setPersonLimits(deps.db, actorId, a.orgId, to as unknown as PersonLimits);
    return undefined;
  },
};

const sandboxAction: WorkspaceAction = {
  id: "sandbox_settings",
  does: "The workspace's code sandbox: on or off, and how long one command may run (seconds).",
  input: {
    type: "object",
    properties: { on: { type: "boolean" }, timeout_seconds: { type: "integer", minimum: 5, maximum: 3600 } },
    additionalProperties: false,
  },
  mode: "now",
  needs: "configure",
  async resolve(_ctx, _person, input) {
    if (Object.keys(input).length === 0) return "Say what changes.";
    return { input, words: words({}) };
  },
  async run(deps, actorId, orgId, input) {
    const patch = {
      ...(typeof input.on === "boolean" ? { enabled: input.on } : {}),
      ...(typeof input.timeout_seconds === "number" ? { execTimeoutSeconds: input.timeout_seconds } : {}),
    };
    const now = await getSandboxSettings(deps.db, orgId);
    const before = pickOf(now as unknown as Record<string, unknown>, patch);
    const saved = await updateSandboxSettings(deps.db, actorId, orgId, patch);
    const after = pickOf(saved as unknown as Record<string, unknown>, patch);
    if (same(before, after)) throw new AlreadySoError("It already is like that");
    return {
      target: { type: "workspace", id: orgId, title: await orgName(deps, orgId) },
      words: words({}),
      before,
      after,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    if (!same(pickOf((await getSandboxSettings(deps.db, a.orgId)) as unknown as Record<string, unknown>, from), from))
      throw changedSince();
    await updateSandboxSettings(deps.db, actorId, a.orgId, to);
    return undefined;
  },
};

// ── Email ────────────────────────────────────────────────────────────────────

/** What an email domain's receipt compares: which domain, and whether the agents are on it. */
const emailDomainNow = async (deps: Pick<ActionDeps, "db">, actorId: string, orgId: string) => {
  const own = await getOwnDomain(deps.db, actorId, orgId);
  return { domain: own?.domain ?? null, inUse: own?.inUse ?? false };
};

const emailDomainAction: WorkspaceAction = {
  id: "set_email_domain",
  does: "The workspace's own domain for its agents' email addresses (ada@example.com in place of the address they came with). show: it with the DNS records it needs, and which are there. check: look for the records now. add: ask for a domain; show then gives the records to add where it is managed (in a minute at most). use: put every agent's address on it, once it is ready. stop: back to the addresses they came with. remove: let it go (its inboxes are deleted).",
  input: {
    type: "object",
    properties: {
      op: { enum: ["show", "check", "add", "use", "stop", "remove"] },
      domain: { type: "string", minLength: 1, maxLength: 300, description: "Such as example.com (add)." },
    },
    required: ["op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["remove"],
  needs: "configure",
  here: ownDomainAllowed,
  async look(ctx, person, input) {
    if (input.op !== "show" && input.op !== "check") return null;
    const own = await getOwnDomain(ctx.db, person, ctx.orgId);
    if (!own) return "This workspace has no domain of its own for its agents' email.";
    return JSON.stringify(input.op === "check" ? await checkOwnDomain(ctx.db, person, ctx.orgId) : own);
  },
  async resolve(ctx, _person, input) {
    if (!ownDomainAllowed(ctx.orgId)) return "This server gives this workspace no email domain of its own.";
    const op = str(input.op);
    const [row] = await ctx.db
      .select({ domain: schema.agentMailDomains.domain })
      .from(schema.agentMailDomains)
      .where(eq(schema.agentMailDomains.orgId, ctx.orgId));
    const domain = op === "add" ? str(input.domain) : row?.domain;
    if (!domain) return op === "add" ? "Say which domain." : "This workspace has no domain of its own.";
    if (op === "add") await checkNewDomain(domain);
    return { input: { op, domain }, words: words({ name: domain, variant: op }) };
  },
  async run(deps, actorId, orgId, input) {
    const [op, domain] = [str(input.op), str(input.domain)];
    const before = await emailDomainNow(deps, actorId, orgId);
    // A card may wait for days: it never touches a domain that took this one's place.
    if (op !== "add" && before.domain !== domain) {
      throw new NotFoundError("That domain is not the workspace's any more", "action.target_gone");
    }
    if (op === "add") await addOwnDomain(deps.db, actorId, orgId, domain, { later: true });
    else if (op === "remove") await removeOwnDomain(deps.db, actorId, orgId);
    else await setOwnDomainInUse(deps.db, actorId, orgId, op === "use");
    const after = await emailDomainNow(deps, actorId, orgId);
    if (same(before, after)) throw new AlreadySoError("It already is like that");
    return {
      target: { type: "workspace", id: orgId, title: await orgName(deps, orgId) },
      words: words({ name: after.domain ?? domain, variant: op }),
      before,
      after,
      ...(op === "remove" ? { final: true } : {}),
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    if (!same(await emailDomainNow(deps, actorId, a.orgId), from)) throw changedSince();
    if (!to.domain) await removeOwnDomain(deps.db, actorId, a.orgId);
    else if (!from.domain) await addOwnDomain(deps.db, actorId, a.orgId, str(to.domain), { later: true });
    else await setOwnDomainInUse(deps.db, actorId, a.orgId, to.inUse === true);
    return undefined;
  },
};

// ── Computers ────────────────────────────────────────────────────────────────

const computerAction: WorkspaceAction = {
  id: "computer",
  does: `A connected computer (${placeName("devices")}; its owner or an admin): rename it, pause it (no new work goes to it) until a time or until resumed, resume it, or remove it from the workspace.`,
  input: {
    type: "object",
    properties: {
      computer: { type: "string", minLength: 1, maxLength: 120, description: "Its name." },
      op: { enum: ["rename", "pause", "resume", "remove"] },
      name: { type: "string", minLength: 1, maxLength: 80 },
      until: { type: "string", maxLength: 40, description: "ISO 8601 (pause); leave out: until resumed." },
    },
    required: ["computer", "op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["remove"],
  needs: "pair_computers",
  async resolve(ctx, _person, input) {
    const rows = await ctx.db
      .select({ id: machines.id, name: machines.name })
      .from(machines)
      .where(and(eq(machines.orgId, ctx.orgId), isNull(machines.deletedAt)));
    const m = oneNamed(rows, str(input.computer), "computer");
    if (typeof m === "string") return m;
    const op = str(input.op);
    if (op === "rename" && !str(input.name)) return "Say its new name.";
    return {
      input: {
        machineId: m.id,
        op,
        ...(str(input.name) ? { name: str(input.name) } : {}),
        until: str(input.until) || null,
      },
      words: words({ name: m.name, variant: op }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.machineId);
    const [m] = await deps.db.select().from(machines).where(eq(machines.id, id));
    if (!m) throw new NotFoundError("The computer is gone", "action.target_gone");
    const op = str(input.op);
    const target = { type: "workspace" as const, id, title: m.name };
    if (op === "remove") {
      await deleteMachine(deps, actorId, orgId, id);
      return { target, words: words({ name: m.name, variant: op }), final: true };
    }
    if (op === "rename") {
      await renameMachine(deps, actorId, orgId, id, { name: str(input.name) });
      return {
        target,
        words: words({ name: m.name, variant: op }),
        before: { name: m.name },
        after: { name: str(input.name) },
      };
    }
    const paused = op === "pause";
    if (m.paused === paused) throw new AlreadySoError(`${m.name} already is ${paused ? "paused" : "running"}`);
    await setMachinePause(
      hubDeps(deps),
      actorId,
      orgId,
      id,
      paused ? { paused, until: (input.until as string | null) ?? null } : { paused },
    );
    return { target, words: words({ name: m.name, variant: op }), before: { paused: m.paused }, after: { paused } };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const [m] = await deps.db.select().from(machines).where(eq(machines.id, a.targetId));
    if (!m || m.deletedAt) throw new NotFoundError("The computer is gone", "action.target_gone");
    if ("name" in from) {
      if (m.name !== from.name) throw changedSince();
      await renameMachine(deps, actorId, a.orgId, m.id, { name: str(to.name) });
      return undefined;
    }
    if (m.paused !== from.paused) throw changedSince();
    await setMachinePause(
      hubDeps(deps),
      actorId,
      a.orgId,
      m.id,
      to.paused === true ? { paused: true, until: null } : { paused: false },
    );
    return undefined;
  },
};

const hubDeps = (deps: ActionDeps) => {
  const hub = deps.hub ?? deps.services?.hub;
  if (!hub)
    throw new ValidationError("This server can't do that from the chat: do it in the app.", "action.no_service");
  return { db: deps.db, pubsub: deps.pubsub, hub };
};

// ── Me ───────────────────────────────────────────────────────────────────────

const myProfileAction: WorkspaceAction = {
  id: "set_my_profile",
  does: `For the person themselves: their @handle in this workspace, or the app's language (${LOCALE_CODES.join(", ")}). Their time zone is set_my_timezone.`,
  input: {
    type: "object",
    properties: { handle: { type: "string", minLength: 1, maxLength: 40 }, language: { enum: [...LOCALE_CODES] } },
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(_ctx, _person, input) {
    if (!str(input.handle) && !str(input.language)) return "Say their new handle or language.";
    return {
      input: {
        ...(str(input.handle) ? { handle: str(input.handle).replace(/^@/, "") } : {}),
        ...(str(input.language) ? { locale: str(input.language) } : {}),
      },
      words: words({ handle: str(input.handle), language: str(input.language) }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const before = pickOf(await profileOf(deps, actorId, orgId), input);
    if (same(before, input)) throw new AlreadySoError("It already is like that");
    await setProfile(deps, actorId, orgId, input);
    return {
      target: { type: "person", id: actorId },
      words: words({ handle: str(input.handle), language: str(input.locale) }),
      before,
      after: input,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    if (actorId !== a.targetId) throw new ConflictError("Only who it was for undoes it", "action.not_undoable");
    const [from, to] = fromTo(a, direction);
    if (!same(pickOf(await profileOf(deps, actorId, a.orgId), from), from)) throw changedSince();
    await setProfile(deps, actorId, a.orgId, to);
    return undefined;
  },
};

async function profileOf(deps: Pick<ActionDeps, "db">, userId: string, orgId: string) {
  const [row] = await deps.db
    .select({ handle: schema.organizationMembers.handle, locale: users.locale })
    .from(schema.organizationMembers)
    .innerJoin(users, eq(users.id, schema.organizationMembers.userId))
    .where(and(eq(schema.organizationMembers.orgId, orgId), eq(schema.organizationMembers.userId, userId)));
  return { handle: row?.handle ?? null, locale: row?.locale ?? null } as Record<string, unknown>;
}

async function setProfile(deps: ActionDeps, userId: string, orgId: string, to: Record<string, unknown>) {
  if (typeof to.handle === "string") await updateMyProfile(deps.db, userId, orgId, { handle: to.handle });
  if (typeof to.locale === "string") await setMyLocale(deps.db, userId, to.locale as never, false, deps.pubsub);
}

export const WORKSPACE_ADMIN_ACTIONS: readonly WorkspaceAction[] = [
  aiKeyAction,
  planSettingsAction,
  approvalAction,
  myCoverAction,
  rightHandApprovalsAction,
  inviteLinkAction,
  suggestPersonAction,
  accentAction,
  usageLimitsAction,
  sandboxAction,
  emailDomainAction,
  computerAction,
  myProfileAction,
];
