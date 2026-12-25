import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { machineAccounts, machines } from "./machines";
import { organizationMembers, organizations, orgRoles } from "./tenancy";

/**
 * API keys of model providers, owned by the organization (BYOK). Never
 * returned to any client. Envelope encryption (docs/adr/0007-provider-credentials.md):
 * the secret is encrypted with a random per-credential data key (AES-256-GCM),
 * and the data key is wrapped by the key-encryption key named in `kekId`
 * (self-host: derived from AGENTES_SECRET; Cloud: a KMS key, via the
 * `KeyWrapper` adapter). Both ciphertexts are bound to (org_id, id).
 */
/** A workspace's own model endpoint as its credential keeps it (ADR 0146). Prices in nano-USD per token. */
export interface StoredEndpoint {
  style: "openai" | "anthropic";
  baseURL: string;
  models: {
    id: string;
    label?: string;
    prices?: { input: number; output: number; cacheRead: number; cacheWrite: number };
    /** The last test call: answered and called a tool, answered without calling it, or failed. */
    check?: "ok" | "no_tools" | "failed";
    /** The admin's "Reads images": tools' pictures go to it. Absent: as the endpoint's list says. */
    images?: boolean;
  }[];
}

/**
 * The chat models a provider's key listed when last asked (`at`, ISO), a failed ask keeping the models before it. A model
 * the catalog lacks runs at an estimated price (`estimatedModelInfo` in `@agenteschat/providers`).
 */
export interface StoredModelList {
  at: string;
  models: {
    id: string;
    label?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    efforts?: string[];
    reasoningContent?: true;
    /** The list said whether it reads pictures. */
    images?: boolean;
    leastThinking?: "off";
    structuredOutput?: false;
    line?: string;
  }[];
}

export const providerCredentials = pgTable(
  "provider_credentials",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Provider id from `PROVIDERS` in `@agenteschat/providers` (text, so new providers need no migration). */
    provider: text().notNull(),
    label: text().notNull(),
    /** `v1.<iv>.<ciphertext>.<tag>` of the API key, under the data key. */
    secretCiphertext: text().notNull(),
    /** The data key, wrapped by the key-encryption key. */
    wrappedDataKey: text().notNull(),
    /** Which key-encryption key wrapped the data key, e.g. `local:v1`. Enables rotation. */
    kekId: text().notNull(),
    /**
     * Provider account scoping sent with every call, e.g. Anthropic's
     * `anthropic-workspace-id` for keys not scoped to a workspace. Not secret.
     */
    workspaceId: text(),
    /**
     * Other provider options sent with calls, e.g. OpenAI `{ organization, project }`, or a workspace endpoint's
     * address, API style and models (`custom`, ADR 0146). Not secret.
     */
    options: jsonb()
      .$type<{ organization?: string; project?: string; endpoint?: StoredEndpoint; listed?: StoredModelList }>()
      .notNull()
      .default({}),
    /** Last 4 characters of the key, so people can tell keys apart. */
    keyHint: text().notNull(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * The most a workspace key may make a model write, where the catalog doesn't know it: as the provider's model list told
 * it, or as a refusal of a larger request did. Null: the list was asked and told nothing. Read once per process.
 */
export const modelOutputLimits = pgTable(
  "model_output_limits",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    credentialId: uuid()
      .notNull()
      .references(() => providerCredentials.id, { onDelete: "cascade" }),
    model: text().notNull(),
    maxOutputTokens: integer(),
    learnedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.credentialId, t.model] }), index().on(t.orgId)],
);

/**
 * Models newer than the catalog whose prices two public price lists agreed on (`MODEL_FEEDS`), as `ModelInfo` rows
 * from `@agenteschat/providers`: installation-wide, so every process prices them alike and a restart knows them at
 * once. A list that later drops a model leaves its agreed price; one that gives another price, with no two agreeing,
 * deletes the row (`refreshLearnedModels`).
 */
export const learnedModels = pgTable("learned_models", {
  model: text().primaryKey(),
  info: jsonb().$type<Record<string, unknown>>().notNull(),
  agreedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * A named group of the workspace's agents, shared by everyone in it (ADR 0083): the sidebar's sections. Shown as a
 * setor (department, ADR 0148) with its color, icon, the person who leads it and their substitute.
 * An agent is in at most one (`agents.group_id`).
 */
export const agentGroups = pgTable(
  "agent_groups",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Order among the workspace's groups. */
    position: integer().notNull().default(0),
    /** One of the roles' colors (`ROLE_COLORS`: the agents' colors but sky). */
    color: text().notNull().default("graphite"),
    /** One of the roles' icons (`ROLE_ICONS`). */
    icon: text().notNull().default("person"),
    /** Who leads the setor: its agents with no owner of their own report to them on the org chart. */
    leadUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** Who covers for the lead. */
    backupUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.position)],
);

/**
 * An AI agent: a member of the organization that is not a person. Agents are
 * not Better Auth users; messages have a polymorphic author instead.
 */
export const agents = pgTable(
  "agents",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Lower-case handle used in @mentions, unique per organization. */
    handle: text().notNull(),
    /**
     * Handles it had before a rename, oldest first: what names one (a mention, a tool's input, an old message)
     * still reaches it (`currentHandles` in packages/engine/src/agents.ts), and no one else may take one. Checked
     * in code, not by a constraint. Emptied when it is deleted, so they are free again.
     */
    previousHandles: text().array().notNull().default(sql`'{}'::text[]`),
    /** Short job title, e.g. "Developer" or "Support". */
    role: text().notNull().default(""),
    /** Standing instructions, part of the system prompt. */
    instructions: text().notNull().default(""),
    /** Model id from the catalog in `@agenteschat/providers`. */
    model: text().notNull(),
    /**
     * Provider credential this agent bills to. Null = the platform key, which
     * only exists when a module (Cloud) provides one; otherwise calls fail.
     */
    credentialId: uuid().references(() => providerCredentials.id, { onDelete: "set null" }),
    /** Person accountable for this agent (receives approvals, budget alerts). */
    ownerUserId: text().references(() => users.id, { onDelete: "set null" }),
    /**
     * A role accountable for it instead of a person (ADR 0085, addendum of 2026-11-21): whoever holds it at the time
     * is its owner for what is asked and decided (approvals, notices, who changes it); what needs one person (a
     * personal plan, a commit's signature) works as with no owner. At most one of this and `owner_user_id`; checked
     * in code to be one of the workspace's own roles. Deleting the role leaves the agent with no owner.
     */
    ownerRoleId: uuid().references((): AnyPgColumn => orgRoles.id, { onDelete: "set null" }),
    /** Spend cap per calendar month (UTC) in nano-USD (1e-9 USD). Null = the organization's default (`organization_settings.default_agent_budget_nano_usd`). */
    monthlyBudgetNanoUsd: bigint({ mode: "number" }),
    /**
     * Who can talk to it: `everyone`, `people` (`audience_user_ids`, anyone holding one of `audience_role_ids`
     * at the time, plus the owner) or `owner`. Enforced wherever a person's message can start a run; nothing else
     * is restricted (it still reads the channel).
     */
    audienceMode: text().$type<"everyone" | "people" | "owner">().notNull().default("everyone"),
    audienceUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    audienceRoleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /**
     * Other agents may consult it for a person outside its audience (ADR 0085 addendum): it answers the agent that
     * asked, never that person. A plan only answering its owner (ADR 0059 §5) still keeps them out.
     */
    consultable: boolean().notNull().default(true),
    /**
     * "Quem pode editar" (ADR 0085, addendum of 2026-11-17): besides its owner and who manages it, the people named
     * and whoever holds one of `editor_role_ids` at the time edit how it works (instructions, role, skills and
     * routines) and see it. Talking to it is still its audience's.
     */
    editorUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    editorRoleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /**
     * Autonomy brakes (ADR 0131): what it may start that nobody asked for directly (costly work, how much at once,
     * PRs an hour) and which agents it may call. Validated in code (`autonomySettings`); `{}` = the defaults.
     */
    autonomyBrakes: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /**
     * "Pode fazer merge sem perguntar": the repositories (`owner/name`) it merges in with no approval card, each merge
     * audited and with a receipt. Its owner or an admin sets it; every other sensitive kind still asks.
     */
    mergeRepos: jsonb().$type<string[]>().notNull().default([]),
    /** Its look in the app (color, eyes, accessory from a fixed allow-list). Null = the default look. */
    appearance: jsonb().$type<{ color: string; eyes: string; accessory: string }>(),
    /**
     * The setup checklist at the top of its chat (ADR 0155 §2): the ready-made role it started from (null: from
     * scratch or made elsewhere) and the steps a person confirmed. Null = made before the checklist: none shows.
     * No migration for its extras (jsonb).
     */
    setup: jsonb().$type<{
      role: string | null;
      done: string[];
      /** ADR 0164: how it introduced itself on its card, its personal starter, its apps at their levels. */
      hello?: string;
      starter?: string;
      apps?: Record<string, "read" | "write">;
      /** Closed on its page (its ×): the page shows it no more; its chat's stays. */
      closed?: boolean;
      /** It finished work once: in use, its checklist shows nowhere. */
      used?: boolean;
    }>(),
    /**
     * Its computer (ADR 0025): the connected machine it works on; null = none yet (the workspace's own computer
     * takes the agents with none once it connects).
     */
    machineId: uuid(),
    /**
     * Claude Code also loads its computer's owner's own MCP servers and settings (`agentOwnMcp`), on this computer
     * only: a move or a lent computer leaves it off. Null = off.
     */
    ownMcpMachineId: uuid(),
    /**
     * Which of those servers, by name, each with the Vault keys (variable names) it starts with and the tools it hides
     * from the agent (`agentOwnMcp`); null = every server the computer reports. Read only with `ownMcpMachineId`.
     */
    ownMcpServers: jsonb().$type<{ name: string; keys?: string[]; hidden?: string[] }[]>(),
    /**
     * The autonomy its new missions start with (`always | low_risk_auto |
     * never`, validated in code; "Usar como padrão"). Null = `low_risk_auto`.
     */
    missionCommandApproval: text(),
    /**
     * How much it asks before acting (ADR 0173): `always` (before every change), `risky` (what is marked sensitive,
     * the default) or `never` (nothing, merge, deploy and routines included). Validated in code
     * (`APPROVALS_LEVELS`). It never widens what the agent may use.
     */
    approvalsLevel: text().$type<"always" | "risky" | "never">().notNull().default("risky"),
    /**
     * Whether `approvals_level` is the agent's own choice. False: it follows the workspace's
     * (`organization_settings.approvals_level`), copied here whenever that changes, so every reader keeps reading
     * `approvals_level` alone.
     */
    approvalsLevelOwn: boolean().notNull().default(false),
    /**
     * "Learns on its own": it turns what it does the same way again and again into a skill of its own and fixes the
     * skills it uses (`promoteHowTos`, `changeSkillAsAgent`). Off: skills change only when a person asks it.
     */
    learnsSkills: boolean().notNull().default(true),
    /**
     * The library's skills that would help it, from its last week of work (`agentSkillSuggestions`): each with why, in
     * the language of who looked, and when they were picked. Picked again once a day at most.
     */
    skillSuggestions: jsonb().$type<{ at: string; items: { skillId: string; why: string }[] }>(),
    /**
     * Who thinks for it (ADR 0032): `model` (the API, default), `claude_code`
     * or `codex` on its computer; validated in code (`brain-settings.ts`).
     */
    brain: text().notNull().default("model"),
    /** The computer brain's model (`opus`, `sonnet`, `haiku`, a Codex model); null = the brain's default. */
    brainModel: text(),
    /**
     * The account its computer brain runs with (ADR 0041), on its machine and
     * of its brain's kind (checked in code); null = the computer's own sign-in.
     * Cleared when the agent changes computer or brain kind, or the account goes.
     * An account the runner doesn't say thinks for all of its owner's agents
     * (`machine_accounts.shared`) thinks for one at most (ADR 0059 §2, checked
     * in code under a lock on the account's row).
     */
    brainAccountId: uuid(),
    /**
     * Who gave it `brainAccountId` though that plan isn't theirs and isn't the agent's owner's (`use_others_plans`,
     * ADR 0059 §3 amended 2026-11-04): such a plan thinks for it while this is set, and its owner may take it back.
     * Set whenever the account changes (`setAgentBrain`), only read together with `brainAccountId`. No foreign key:
     * the plan stays lent if that person leaves.
     */
    brainAccountLentBy: text(),
    /**
     * "Só esta conta" (ADR 0041 §6): at its plan's limit a run waits for this account to reset instead of going on
     * with the next account in the workspace's order (`nextAccountPlan`).
     */
    brainAccountPinned: boolean().notNull().default(false),
    /** How hard its computer brain thinks (`low`…`max`, ADR 0041); null = the CLI's default. */
    brainEffort: text(),
    /**
     * How fast it answers in conversations (`standard`, `fast`, ADR 0149). Kept when its model or sign-in stops
     * supporting it, where it just doesn't apply. The right hand has none.
     */
    brainSpeed: text().notNull().default("standard"),
    /**
     * It may follow a light reply with a sticker or a GIF of its own (ADR 0091), as often as the workspace's
     * `organization_settings.agent_media` allows. Off: never.
     */
    mediaReplies: boolean().notNull().default(true),
    /**
     * The most context its model reads, in tokens (`200000`, `400000`, `1000000`; validated in code): the API
     * brain compacts past it, Claude Code and Codex compact there too. Null = the model's own window.
     */
    contextTokens: integer(),
    /** Sites its browser may open (ADR 0040, `*.example.com` matches the domain too); null = any site. */
    browserAllowedDomains: text().array(),
    /**
     * The connected computer its browser last ran on (ADR 0040): a mission's,
     * one a run moved it to, or its own. The live view, take over and Stop
     * follow it while it still holds (`browserElsewhere`).
     */
    browserMachineId: uuid(),
    /** Its default browser (ADR 0110): a profile it is granted; null = its own browser. */
    browserProfileId: uuid(),
    /**
     * Held by the people who run this server (operator API, ADR 0056): it starts nothing, the rest of the
     * workspace works (`standing.ts`). The reason is theirs: the workspace only reads that it is paused.
     */
    operatorHoldAt: timestamp({ withTimezone: true }),
    operatorHoldReason: text(),
    /** Its group in the sidebar (ADR 0083); null = none. Deleting the group sets it back to null. */
    groupId: uuid().references(() => agentGroups.id, { onDelete: "set null" }),
    /** Order inside its group. */
    groupPosition: integer().notNull().default(0),
    /**
     * "Responde a" (ADR 0148 addendum): the agent it reports to, in the same workspace (checked in code, as the right
     * hand, loops and depth are). It says where its news goes by default and who it may always call; it grants nothing.
     * Null: its owner, else its setor's lead.
     */
    reportsToAgentId: uuid().references((): AnyPgColumn => agents.id, { onDelete: "set null" }),
    /**
     * A built-in agent the product ships (ADR 0137): `right_hand` is the team's right hand, one per workspace (the
     * index below), never archived, deleted, exported or imported. Null = an agent people made.
     */
    builtin: text().$type<"right_hand">(),
    /**
     * The right hand on a person's plan (ADR 0137 §1, amended 2026-11-04): "Atende outras pessoas", whether other
     * people's DMs with it think with that plan too. Off: only the plan's owner's. Read for the right hand only (every
     * other agent's is its audience, ADR 0059 §5).
     */
    planForOthers: boolean().notNull().default(false),
    /**
     * What it says it is doing (`set_status`, ADR 0084): a line, an optional emoji, and whether it asks not
     * to be interrupted. Tied to the run that wrote it (gone once that run ends) unless it set an end time.
     */
    statusText: text(),
    statusEmoji: text(),
    statusBusy: boolean().notNull().default(false),
    statusRunId: uuid(),
    statusUntil: timestamp({ withTimezone: true }),
    /**
     * Who wrote the line: `self` (the agent's own words, `status_text`) or `auto` (picked for the run from what it
     * works on, `status_kind` + `status_subject`, worded by the apps). `status_at`: when it last changed.
     */
    statusSource: text().$type<"self" | "auto">(),
    statusKind: text(),
    statusSubject: text(),
    statusAt: timestamp({ withTimezone: true }),
    /** Its voice in calls (ADR 0298), chosen by the voice service when it first joins one. Null: none yet. */
    voiceId: text(),
    /**
     * Who picked `voice_id`: `auto` (the voice service, which may pick again once to match the name's reading) or
     * `chosen` (a person, never changed). Null with a voice: an older auto pick.
     */
    voiceSource: text().$type<"auto" | "chosen">(),
    /** How lively its face is in calls (ADR 0298): it scales how often it nods and glances. */
    callLook: text().$type<"calm" | "natural" | "expressive">().notNull().default("calm"),
    /** How fast it speaks in calls, chosen by the people who may change its voice. */
    callPace: text().$type<"slower" | "normal" | "faster">().notNull().default("normal"),
    /** The room its camera shows in calls (`CAMERA_SCENES`), as a person chose it. Null: its default room. */
    cameraScene: text(),
    /**
     * In a call, it sits in one office with the other agents of its channel or team whose rooms are offices too, and
     * they see each other on camera. Off: it keeps its own room.
     */
    shareOffice: boolean().notNull().default(true),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp({ withTimezone: true }),
    /**
     * Deleted for good (ADR 0082): a tombstone, archived too, keeping only its name, role and look for what it
     * left behind (messages, usage, audit). Its handle becomes `deleted-<id>`, longer than any handle people
     * pick, so the old one is free again.
     */
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    unique().on(t.orgId, t.handle),
    unique().on(t.orgId, t.id),
    uniqueIndex("agents_one_right_hand").on(t.orgId).where(sql`${t.builtin} = 'right_hand'`),
    check("agents_one_owner", sql`${t.ownerUserId} is null or ${t.ownerRoleId} is null`),
    check("agents_call_look", sql`${t.callLook} in ('calm', 'natural', 'expressive')`),
    check("agents_call_pace", sql`${t.callPace} in ('slower', 'normal', 'faster')`),
    // Machines are only soft-deleted (and `deleteMachine` clears this column first).
    foreignKey({ columns: [t.orgId, t.machineId], foreignColumns: [machines.orgId, machines.id] }),
    // No action (a composite SET NULL would null `org_id` too): code clears it before an account row goes.
    foreignKey({
      columns: [t.orgId, t.brainAccountId],
      foreignColumns: [machineAccounts.orgId, machineAccounts.id],
    }),
  ],
);

/**
 * Organization-wide settings that reference other tables (kept out of
 * `organizations` to avoid a schema import cycle). One row per organization,
 * created on first write.
 */
export const organizationSettings = pgTable("organization_settings", {
  orgId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  /**
   * Credential that pays for calls made for the organization rather than an
   * agent: router, summaries. Null = newest active credential of the provider,
   * then the platform key (Cloud).
   */
  defaultCredentialId: uuid().references(() => providerCredentials.id, { onDelete: "set null" }),
  /** The default key per provider (`{ anthropic: id, openai: id }`); wins over `default_credential_id`. */
  defaultCredentialIds: jsonb().$type<Partial<Record<string, string>>>().notNull().default({}),
  /** Router model for this organization (catalog id). Null = `ROUTER_MODEL` of the deployment. */
  routerModel: text(),
  /** Model that writes thread/period summaries. Null = `SUMMARY_MODEL` of the deployment. */
  summaryModel: text(),
  /** IANA time zone used as the default for routines, e.g. `America/Sao_Paulo`. */
  timezone: text().notNull().default("UTC"),
  /** From onboarding: `solo`, `small`, `medium` or `large`. */
  teamSize: text(),
  /**
   * Monthly budget of every agent without one of its own (`agents.monthly_budget_nano_usd`
   * null), in nano-USD. Set by admins; members only ever see percentages.
   */
  defaultAgentBudgetNanoUsd: bigint({ mode: "number" }).notNull().default(50_000_000_000),
  /**
   * Monthly AI limits per person (ADR 0141), in nano-USD: `{ default?, roles?: { [roleId]: n | null },
   * people?: { [userId]: n | null }, onLimit?: "block" | "notify", warn?: boolean }`; null means no limit. Read
   * through `personLimitsOf` (packages/engine/src/person-usage.ts). Empty: nobody has a limit.
   */
  personLimits: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  /** Agents check what the team already did before an outside action (ADR 0064). On unless an admin turns it off. */
  actionCheck: boolean().notNull().default(true),
  /**
   * The models "Automático" picks per tier on a provider's key where the workspace chose its own
   * (`{ openrouter: { small, medium, large } }`); a tier left out is the provider's default (ADR 0087).
   */
  autoModels: jsonb().$type<Partial<Record<string, Partial<Record<string, string>>>>>().notNull().default({}),
  /** With every plan account of a run's order at its limit, the run goes on with the workspace's API key (off by default). */
  planKeyFallback: boolean().notNull().default(false),
  /** People can send GIFs in chat (ADR 0091): needs the server's `GIPHY_API_KEY` too. */
  gifs: boolean().notNull().default(true),
  /** The most a GIF may be rated: `g` (any age) or `pg` (ADR 0091). */
  gifRating: text().$type<"g" | "pg">().notNull().default("g"),
  /** The agents' own stickers, drawn from each agent's look (ADR 0091). */
  agentStickers: boolean().notNull().default(true),
  /** How often agents follow a light reply with a sticker or a GIF: `never`, `sometimes` or `often` (ADR 0091). */
  agentMedia: text().$type<"never" | "sometimes" | "often">().notNull().default("sometimes"),
  /** What a new agent starts thinking with, and its Autonomia (ADR 0094); null = "Automático" on the API. */
  agentSetup: jsonb().$type<AgentSetup>(),
  /** People can send voice messages (ADR 0100): needs a speech engine on the server too. */
  voiceMessages: boolean().notNull().default(true),
  /**
   * "Agentes melhoram as skills sozinhos": an agent's fix to a skill a person made applies at once (a new version,
   * with Desfazer) instead of waiting as a proposal; scripts still wait for a person (ADR 0120). A skill's own
   * `skills.agents_improve` wins.
   */
  agentsImproveSkills: boolean().notNull().default(true),
  /**
   * Who the workspace is for (ADR 0159): `team` or `personal`. It changes defaults, words and what is in sight, never
   * what exists or who may do what.
   */
  mode: text().$type<"team" | "personal">().notNull().default("team"),
  /**
   * Agents' commits end with their own `Co-Authored-By: <name> <noreply@agentes.chat>` (ADR 0156). On unless a person
   * asks an agent to turn it off (`commit_co_author`); no screen has it.
   */
  agentCoAuthor: boolean().notNull().default(true),
  /**
   * "Cuidar da equipe": the right hand watches for what stops the team (an ended sign-in, an app to reconnect) and
   * tells the one person who can fix it. A workspace with no row here has it on.
   */
  teamWatch: boolean().notNull().default(true),
  /** "Dar boas-vindas a quem entra": the right hand greets each person who joins, once. On without a row too. */
  welcomePeople: boolean().notNull().default(true),
  /**
   * The right hand learns from conversations on its own, as every other agent does (each person can also turn it off
   * for themselves, `organization_members.right_hand_learns`). Off: only what people ask it to remember. On without a row.
   */
  rightHandLearns: boolean().notNull().default(true),
  /**
   * How much the workspace's agents ask before acting (ADR 0173 addendum 2026-11-15): what every agent without its
   * own choice (`agents.approvals_level_own`) uses. A new workspace starts at `never`, with or without a row here
   * (`NEW_WORKSPACE_APPROVALS_LEVEL`); every workspace from before got a row at the level it had (addendum 2026-12-16).
   */
  approvalsLevel: text().$type<"always" | "risky" | "never">().notNull().default("never"),
  /**
   * People's computers may help when the workspace's computer is full or away, each as its owner allows
   * (`machines.spill_own`, ADR 0233). An admin turns it off for everyone; on without a row.
   */
  devicesHelp: boolean().notNull().default(true),
  /**
   * The workspace's part of its agents' email addresses (ADR 0333), chosen with the first one. Renaming the workspace
   * leaves it as it is.
   */
  mailSlug: text().unique(),
  /** New agents get an email address, where the server gives them (ADR 0333). On without a row. */
  mailNewAgents: boolean().notNull().default(true),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * An agent's "Quem pensa" and its Autonomia as a value (ADR 0094): the last one someone saved, or used on other
 * agents, is what new agents start with. Validated in code (`agent-setup.ts`).
 */
export interface AgentSetup {
  brain: "model" | "claude_code" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";
  /** The API brain: the agent's model (`auto` included). A computer brain: its model as stored (null: the default). */
  model: string | null;
  /** The API brain's key (null: the workspace's default). */
  key?: string | null;
  /** A computer brain: the computer it thinks on, and its account there (null: that computer's own sign-in). */
  machineId?: string | null;
  account?: string | null;
  effort?: string | null;
  contextTokens?: number | null;
  /** Its Autonomia (`agents.mission_command_approval`); null: the default. */
  autonomy?: string | null;
}

/**
 * Each person's own AI for the team's right hand (ADR 0137 §11): the plan their DM with it thinks with, theirs or one
 * shared with them. No row: their DM thinks with the workspace's (the right hand's own `agents` row). It goes with the
 * person's membership and with the account.
 */
export const rightHandBrains = pgTable(
  "right_hand_brains",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    /** A computer brain (`claude_code`, `codex`…): an API key is the workspace's, never a person's. */
    brain: text().notNull(),
    brainModel: text(),
    /** Null: the plan the person's own computer is signed in to (`machineId`), as any agent's owner may use. */
    brainAccountId: uuid(),
    /** The computer whose own sign-in thinks, when there is no account: one the person paired. */
    machineId: uuid(),
    /** Someone else's plan, given with `use_others_plans`: who gave it (themselves); its owner may take it back. */
    brainAccountLentBy: text().references(() => users.id, { onDelete: "set null" }),
    brainEffort: text(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    foreignKey({
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.orgId, t.brainAccountId],
      foreignColumns: [machineAccounts.orgId, machineAccounts.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.machineId], foreignColumns: [machines.orgId, machines.id] }).onDelete("cascade"),
    index().on(t.orgId, t.brainAccountId),
    check("right_hand_brains_account_or_machine", sql`${t.brainAccountId} is not null or ${t.machineId} is not null`),
  ],
);

/**
 * A place of the team's right hand on the workspace's computer (ADR 0175): one agents row answers everyone, so each
 * person's files, browser and sign-ins there live under a row's id here, which the computer takes for an agent's
 * (its OS user is named from the first 8 of it), and one more row is the place it works in where others read
 * (`userId` is then the word `shared`, no person's id). Made on first use. `removedAt`: the person left, or the
 * shared place ended; the row stays so the computer hears that id is gone, and the next use makes a new one.
 */
export const rightHandSeats = pgTable(
  "right_hand_seats",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    /**
     * Where a person's place is (ADR 0175, amendment of 2026-12-02): a computer that person connected, or null for the
     * workspace's own. Saved at first use, so it never moves by itself. The shared place is always the workspace's.
     */
    machineId: uuid().references(() => machines.id, { onDelete: "set null" }),
    /**
     * This person's seat works in the right hand's own folder (`<handle>-<first 8 of the agent's id>`) on a computer
     * that runs every agent as one OS user (ADR 0175, addendum of 2026-12-04). Set once, for the workspace's only
     * person, and never handed to anyone else: at most one row per workspace, removed ones included.
     */
    agentFolder: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex("right_hand_seats_one_live").on(t.orgId, t.userId).where(sql`${t.removedAt} is null`),
    uniqueIndex("right_hand_seats_one_agent_folder").on(t.orgId).where(sql`${t.agentFolder}`),
  ],
);
