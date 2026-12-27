import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";

/** The onboarding's steps, in order (the apps' `ONBOARDING_STEPS`, `packages/client/src/lib/onboarding.ts`). */
export const ONBOARDING_STEPS = ["workspace", "context", "import", "agents", "computer", "ai", "team", "done"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** What opens when the app starts (ADR 0108; the apps' `StartPage`, `packages/client/src/api/types.ts`). */
export const START_PAGES = ["home", "last", "channel"] as const;
export type StartPage = (typeof START_PAGES)[number];

/**
 * Top-level tenant. agentes.chat Cloud has many; a self-hosted install usually
 * has one. Every tenant-owned table carries `org_id` (docs/adr/0002-editions-and-modules.md).
 */
export const organizations = pgTable("organizations", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  /**
   * Free-form description of the company (what it does, how it works, house
   * rules). Goes into the system prompt of every agent of the organization.
   */
  context: text().notNull().default(""),
  /** The workspace logo (`/api/app/org-logos/{orgId}/{hash}.{ext}`, then `#ink=light` when its ink is light); null = the agent mark. */
  logo: text(),
  /** The workspace's accent, a lower-case "#rrggbb" (ADR 0193): the agent colors its apps derive; null = the default. */
  accent: text(),
  /**
   * Set by the people who run this server through the operator API (ADR 0056): `hold` stops its agents,
   * `suspended` the whole workspace. With the notice `silent` the workspace is told only that it is paused,
   * never why (`standing.ts`).
   */
  standing: text().$type<"active" | "hold" | "suspended">().notNull().default("active"),
  standingReason: text(),
  /** The operator's own note: never shown to the workspace. */
  standingNote: text(),
  standingNotice: text().$type<"shown" | "silent">().notNull().default("shown"),
  /** When `standing` last changed; null: never. */
  standingChangedAt: timestamp({ withTimezone: true }),
  /** The furthest step its owner's onboarding reached (`done` for one set up any other way). */
  onboardingStep: text().$type<OnboardingStep>().notNull().default("done"),
  /**
   * When its owner finished the onboarding; null while they haven't, and the apps open the onboarding instead of
   * the workspace. Only a workspace made through the app starts null (`createOrganization` with `onboarding`): the
   * default counts every other one, and every one made before the onboarding was kept, as set up.
   */
  onboardedAt: timestamp({ withTimezone: true }).defaultNow(),
  /**
   * Limits a billing service sets through the operator API (ADR 0079, `limits.ts`); null: no limit, all a
   * self-hosted server ever has. The platform's AI per UTC month is kept in nano-US$, the unit of
   * `usage_records.cost_nano_usd`.
   */
  limitMembers: integer(),
  /** The most people the workspace's plan takes with seats bought: past `limitMembers` up to it, a seat can be added. */
  limitMembersMax: integer(),
  /**
   * Who pays for the plan, the only one the billing service lets add seats or change plans; null: not said. No
   * foreign key: an id that left the workspace or never was in it just means no one here pays.
   */
  payerUserId: text(),
  limitStorageBytes: bigint({ mode: "number" }),
  limitUploadBytesPerDay: bigint({ mode: "number" }),
  limitPlatformNanoUsd: bigint({ mode: "number" }),
  /** What vendors that bill this server per call (X) may charge for the workspace in a UTC month (ADR 0079). */
  limitConnectorNanoUsd: bigint({ mode: "number" }),
  /** A bigger computer another plan gives, offered while agents wait for room on this one (ADR 0079); null: none. */
  limitBiggerComputer: jsonb().$type<{ cpus: number; memoryGb: number }>(),
  /** A bigger disk another plan gives, offered once its computer's disk is almost full (ADR 0079); null: none. */
  limitBiggerDisk: jsonb().$type<{ gb: number }>(),
  /** Calls one connection of an AI app may make to `/mcp` in 10 minutes (ADR 0119); null: the server's default. */
  limitMcpCallsPer10Min: integer(),
  /** When a limit last changed; null: never set. */
  limitsUpdatedAt: timestamp({ withTimezone: true }),
  /** The month (`YYYY-MM`) and highest share (50, 100) of the platform's AI already told (`platform_ai.threshold`). */
  platformAlertMonth: text(),
  platformAlertPercent: smallint(),
  /**
   * Set while an owner's deletion is pending: when the workspace goes for good. It is read-only meanwhile, its work
   * stopped (`closedRefusal`, `openOrg` in `standing.ts`), and restoring it clears the three.
   */
  deletionDueAt: timestamp({ withTimezone: true }),
  deletionRequestedAt: timestamp({ withTimezone: true }),
  deletionRequestedBy: text().references(() => users.id, { onDelete: "set null" }),
  /** The operator's deletion hold (a legal hold): the deletion waits while it is set. Never shown to the workspace. */
  deletionHoldAt: timestamp({ withTimezone: true }),
  deletionHoldReason: text(),
  /**
   * Set while an admin keeps every agent and routine of the workspace paused, and who did (`agents-pause.ts` in the
   * engine). A person's own switch: never read nor written by the operator's `standing`.
   */
  agentsPausedAt: timestamp({ withTimezone: true }),
  agentsPausedByUserId: text().references(() => users.id, { onDelete: "set null" }),
  /**
   * Set while an owner's reset is under way (`org.reset` job): its content goes and it starts over as a new one. The
   * job clears both in the transaction that erases it, so a retry after that erases nothing new.
   */
  resetRequestedAt: timestamp({ withTimezone: true }),
  resetRequestedBy: text().references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const memberRoleEnum = pgEnum("member_role", ["owner", "member"]);

/**
 * People in an organization (ADR 0085). `role` is only whether the person owns it: an `owner` may do everything,
 * including what no role grants (ownership, deleting the organization); a `member` may do what the `everyone` role
 * and their own roles (`organization_member_roles`) allow. An organization always keeps at least one owner.
 */
export const organizationMembers = pgTable(
  "organization_members",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRoleEnum().notNull(),
    /** Last time a WebSocket connection of this person to this organization closed (or opened). */
    lastSeenAt: timestamp({ withTimezone: true }),
    /** `@ana` in this organization: unique per org, from the name without accents, editable. */
    handle: text(),
    /** The person's IANA time zone ("hora local"); null = the organization's. */
    timezone: text(),
    /**
     * What the person chose to show: `auto` (online while connected), `away` (out for a while), `busy`
     * (online but not to be interrupted) or `hidden` (seen as offline by everyone else). Checked in
     * `memberPresence` (ADR 0084).
     */
    availability: text().$type<"auto" | "away" | "busy" | "out" | "hidden">().notNull().default("auto"),
    /** A line the person wrote about what they are doing ("Em reunião até 15h"), with an optional emoji. */
    statusText: text(),
    statusEmoji: text(),
    /** When the written status clears itself; null = it stays until changed. */
    statusUntil: timestamp({ withTimezone: true }),
    /**
     * What reaches this person's devices as a notification, by category (ADR 0071 §8): `{ "threads": true }`;
     * a category not here keeps its default (`NOTICE_DEFAULTS` in packages/engine/src/notice-prefs.ts).
     */
    noticePrefs: jsonb().$type<Record<string, boolean>>().notNull().default({}),
    /**
     * What opens when the app starts in this workspace (ADR 0108): `home` (Início, Conversas on the phone), `last`
     * (where the person was, which each device keeps) or `channel` (`start_channel_id`).
     */
    startPage: text().$type<StartPage>().notNull().default("home"),
    /** No foreign key: read against the person's channels, so one left, archived or deleted opens the home. */
    startChannelId: uuid(),
    /**
     * Where the person put each tool at the top of their sidebar (`{ "wiki": "always" }`); a tool not here keeps the
     * app's default (`sidebarItemsOf` in packages/engine/src/sidebar-items.ts).
     */
    sidebarItems: jsonb().$type<Record<string, string>>().notNull().default({}),
    /**
     * How the person looks at Tarefas in this workspace: board or list, the grouping and order, what the cards show,
     * the assignee and priority filters, canceled tasks. Here rather than in the browser so the web, the desktop app
     * and the phone open it the same way; read through `issuesViewOf` (packages/engine/src/issues-view.ts), which
     * drops whatever it doesn't know.
     */
    issuesView: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /**
     * Whether the person sees the summary of what agents did under each reply ("Usou 4 ferramentas"); off, only the
     * live step line while they work and the cards that carry content or wait for a person.
     */
    showActivity: boolean().notNull().default(false),
    /**
     * How agents talk to the person here (ADR 0147): `simple` (plain words, what to do first) or `technical` (paths,
     * codes and ids welcome). Null until they pick one: agents talk simply, and the right hand asks once.
     */
    agentStyle: text().$type<"simple" | "technical">(),
    /**
     * How conversations look to the person here: `{ channelStyle?, dmStyle?, channelTone?, dmTone?, openAt? }`. A key
     * not here keeps the app's default, so a default can change for everyone who never chose (read through
     * `chatPrefsOf`, packages/engine/src/chat-prefs.ts; the defaults live in packages/client/src/lib/chat-look.ts).
     */
    chatPrefs: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /**
     * The person's choice for Início (ADR 0135 §24), including their own home board. Null or a board they no longer
     * see follows the workspace default, which in turn falls back to their own home.
     */
    homeDashboardId: uuid(),
    /**
     * What this person lets the right hand do for them by itself (ADR 0177): when its daily and weekly cards come or
     * that they are off, its other switches of theirs and the suggestions they put away. A key not here keeps its
     * default. Read through `lodiPrefsOf` and saved by merging (packages/engine/src/right-hand-prefs.ts).
     */
    teamWeek: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /**
     * Who the person works for, when they come from outside the workspace (ADR 0191): shown beside their name. Not
     * null marks an outside collaborator, who never counts toward the workspace's limit of people (`limits.ts`).
     */
    outsideOf: text(),
    /** Since when Lodi goes, unasked, to every outside meeting this person organizes and invites it to; null: it asks. */
    alwaysMeetingsAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    index().on(t.userId),
    uniqueIndex("organization_members_org_handle").on(t.orgId, t.handle),
  ],
);

/**
 * A workspace's roles (ADR 0085): a person holds any number and may do what any of them allows.
 * `everyone` is the base every member holds without a row in `organization_member_roles`; there is exactly one
 * per organization, always below the others. `position` orders the rest, 0 the highest: whoever is higher
 * manages the roles and the people below. `permissions` holds `RolePermission` keys
 * (packages/engine/src/permissions.ts); `administrator` grants every one of them.
 */
export const orgRoles = pgTable(
  "org_roles",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text().$type<"custom" | "everyone">().notNull().default("custom"),
    /** As typed; the `everyone` role's own name is the apps' ("Todos"). */
    name: text().notNull(),
    /** One of the role icons the apps offer (`ROLE_ICONS`, packages/client/src/lib/roles.ts). */
    icon: text().notNull().default("shield"),
    /** One of the agents' colors except sky (`ROLE_COLORS`): the role's mark is drawn in it. */
    color: text().notNull().default("graphite"),
    position: integer().notNull().default(0),
    permissions: text().array().notNull().default(sql`'{}'::text[]`),
    /** Writing `@name` reaches every person who holds it. */
    mentionable: boolean().notNull().default(true),
    /** Its people are listed apart in the people list. */
    hoist: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.orgId, t.id),
    uniqueIndex("org_roles_everyone").on(t.orgId).where(sql`${t.kind} = 'everyone'`),
    index().on(t.orgId, t.position),
  ],
);

/** Who holds which role. A person always holds `everyone` too, without a row. */
export const organizationMemberRoles = pgTable(
  "organization_member_roles",
  {
    orgId: uuid().notNull(),
    userId: text().notNull(),
    roleId: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId, t.roleId] }),
    foreignKey({
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.roleId], foreignColumns: [orgRoles.orgId, orgRoles.id] }).onDelete("cascade"),
    index().on(t.orgId, t.roleId),
  ],
);

/**
 * Pending invitations. The link carries a random token; only its SHA-256 is
 * stored. Accepting requires signing in with the invited email address. A
 * pending invitation is the only thing that lets an email sign up when sign-up
 * is closed (ADR 0068): an invitation link never does.
 */
export const organizationInvitations = pgTable(
  "organization_invitations",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Lower-cased. */
    email: text().notNull(),
    role: memberRoleEnum().notNull(),
    /** The roles (`org_roles`) the person gets on accepting; ids no longer there are skipped. */
    roleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    tokenHash: text().notNull().unique(),
    invitedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** Channels the person also joins on accepting, besides `general` (ADR 0090); ids no longer there are skipped. */
    channelIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** The inviter's words, in the invitation email (ADR 0090). */
    note: text(),
    /**
     * The agents the person starts with (ADR 0184): pinned on joining, and a restricted one starts answering them while
     * whoever sent it may still open it. Ids no longer there are skipped.
     */
    agentIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /**
     * Its last email could never be delivered (`suppressed`: the mail provider stopped mailing the address after a
     * bounce; `rejected`: the address was refused), set by the `email.send` job; null again on each sending.
     */
    undelivered: text().$type<"suppressed" | "rejected">(),
    acceptedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId), index().on(t.email)],
);

/**
 * An invite link (ADR 0068, 0184): whoever opens it can only ask to join (`organization_join_requests`), until it
 * expires or is turned off. A workspace has many; the `plain` one is the workspace's link.
 * Its token is an HMAC of its id (`inviteLinkToken`), so it can be shown again; only the token's hash is stored. Links
 * made before that carry a random token and can't be shown again. `uses` counts the people approved through it
 * (the role is picked at approval). "Não expira" is a far-future `expires_at`
 * (`INVITE_LINK_NEVER`), so every `expires_at > now` check holds.
 */
export const organizationInviteLinks = pgTable(
  "organization_invite_links",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    tokenHash: text().notNull().unique(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    revokedAt: timestamp({ withTimezone: true }),
    uses: integer().notNull().default(0),
    /** Cargos an approval starts on (ADR 0184); ids no longer there are skipped. */
    roleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** Channels an approval adds, besides `general`, as far as the approver may give them. */
    channelIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** Agents an approval starts the person with, as an invitation's. */
    agentIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /**
     * Approvals it takes, then asking (`join.link_full`) and approving (`join.link_full_approval`) through it are
     * refused. Null: no limit.
     */
    maxUses: integer(),
    /**
     * The workspace's own link (`inviteLink`): made with no choice of cargo, channel, agent, expiry or maximum. One made
     * or edited with any is a link of its own, which the dialog's defaults never pick up nor renew.
     */
    plain: boolean().notNull().default(true),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * Someone who opened an invitation link and asks to join (ADR 0068, 0072). An admin approves (with a role) or
 * denies (with an optional reason the person is told). Approval lets in at once only a confirmed account with
 * `email` that proved it (`verified_at`, or it asked itself); anyone else gets an email invitation to it.
 * "Expired" isn't stored: a `pending` row whose `expires_at` passed. Rows answered or expired more than 90 days
 * ago are deleted.
 */
export const organizationJoinRequests = pgTable(
  "organization_join_requests",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    linkId: uuid().references(() => organizationInviteLinks.id, { onDelete: "set null" }),
    /** The account that asked, when signed in. */
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    /** Lower-cased. */
    email: text().notNull(),
    /** When the person proved the address: a code from its mailbox, or a confirmed account asking. */
    verifiedAt: timestamp({ withTimezone: true }),
    name: text().notNull(),
    /** Shown in the app only, never in an email or a push: it is an outsider's text. */
    note: text(),
    /** The page's language when the person asked, for the answer's email when they have no account. */
    locale: text(),
    status: text().$type<"pending" | "approved" | "denied" | "closed">().notNull().default("pending"),
    role: memberRoleEnum(),
    /** The roles given at approval. */
    roleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** Why it was denied, told to the person. */
    reason: text(),
    decidedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp({ withTimezone: true }),
    /** The invitation an approval sent, when the address wasn't proven. */
    invitationId: uuid().references(() => organizationInvitations.id, { onDelete: "set null" }),
    /** A member who suggested this person (ADR 0090): no link, no proof, so an approval sends an invitation. */
    suggestedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    /**
     * The password a proven ask chose (ADR 0090), hashed as Better Auth does: an approval makes the account with
     * it. Cleared once used, and when the request is denied, closes or expires.
     */
    passwordHash: text(),
    /** sha256 of the key the asking page keeps, traded once for a sign-in after an approval (ADR 0090). */
    claimHash: text(),
    /**
     * Who the person works for, on a request the operator API filed for an outside collaborator (ADR 0191): an
     * approval lets `userId` in with it, past the workspace's limit of people. Unlike other requests, one that ran out
     * is stored as `closed` by the daily sweep, which tells the operator once.
     */
    outsideOf: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("organization_join_requests_pending").on(t.orgId, t.email).where(sql`${t.status} = 'pending'`),
    index().on(t.orgId, t.email),
  ],
);

/**
 * The code emailed to an address typed on an invitation link's page (ADR 0072), one row per workspace and address.
 * `codeHash`, `tries`, `sentAt` and `expiresAt` hold the code waiting to be typed, and a new code writes only those.
 * Typed right, its hash moves to `verifiedHash`, good to ask with until `verifiedUntil`, which no newer code
 * replaces. Hashes are sha256 of `{orgId}:{email}:{code}`. The row goes when the request is sent, and a day after
 * both times pass.
 */
export const organizationJoinCodes = pgTable(
  "organization_join_codes",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Lower-cased. */
    email: text().notNull(),
    codeHash: text(),
    tries: integer().notNull().default(0),
    sentAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    verifiedHash: text(),
    verifiedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.email] })],
);

/**
 * Each join code sent and each wrong one typed (ADR 0072). Every limit on codes is a count here, so a restart
 * resets none. `mailbox` is the sha256 of the address's mailbox (`mailboxOf`). Rows go after a day.
 */
export const organizationJoinCodeEvents = pgTable(
  "organization_join_code_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** No foreign key: the counts outlive a deleted workspace, so deleting one resets no mailbox's or server's cap. */
    orgId: uuid().notNull(),
    mailbox: text().notNull(),
    kind: text().$type<"sent" | "wrong">().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.mailbox, t.at), index().on(t.at)],
);
