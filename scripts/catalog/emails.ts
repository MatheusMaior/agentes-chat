/**
 * Every email the server sends, rendered by the server's own code for the catalog's `Email/...` stories:
 *
 *   bun scripts/catalog/emails.ts [--out tools/catalog/emails]
 *
 * writes `<out>/<locale>/<id>.html` for every language. The stories (`apps/web/stories/emails`) load these files
 * into a frame, so the browser bundle never imports server code. Pictures and the font come from
 * `apps/web/public/email/`, which the catalog serves at `email/`: nothing loads from the network.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { formatWhen } from "../../packages/engine/src/calendar";
import { type EmailLocale, type EmailTemplate, renderEmail } from "../../packages/engine/src/email";
import { type Feedback, renderFeedback } from "../../packages/engine/src/feedback";
import { LOCALE_CODES } from "../../packages/i18n/src/locale";

export type Sample = EmailTemplate | { kind: "feedback"; feedback: Feedback };

const APP = "https://agentes.chat";
/** A self-hosted server's address, for the emails pictured as a self-hosted server sends them. */
const SELF_HOSTED = "https://chat.example.com";
const ORG = "0b9a4c1e-7d2f-4e8a-9c3b-5f6d7e8a9b0c";
const ORG_URL = `${APP}/org/${ORG}`;
const TOKEN = "made-up-link-token";
const DUE = "2026-10-21T18:00:00.000Z";
/** The onboarding's agents, drawn whole in the emails. */
const THEO = { color: "indigo", eyes: "round", accessory: "cap" };
const ADA = { color: "green", eyes: "wide", accessory: "headphones" };
const LIA = { color: "rose", eyes: "dots", accessory: "flower" };
const ATLAS = { color: "amber", eyes: "round", accessory: "antenna" };
const LONG_ORG = "Acme International Logistics and Customer Operations Department";

/** The emails pictured, by story id. A function gets the email's language, for words the server formats itself. */
export const EMAILS: Record<string, Sample | ((locale: EmailLocale) => Sample)> = {
  // Account
  verify_email: { kind: "verify_email", url: `${APP}/api/auth/verify-email?token=${TOKEN}` },
  "verify_email-self-hosted": { kind: "verify_email", url: `${SELF_HOSTED}/api/auth/verify-email?token=${TOKEN}` },
  password_reset: { kind: "password_reset", url: `${APP}/reset-password?token=${TOKEN}` },
  email_change_code: {
    kind: "email_change_code",
    locale: "en",
    code: "482913",
    email: "walter@example.com",
    newEmail: "walter.white@example.com",
    support: "help@example.com",
    url: APP,
  },
  sign_in_code: {
    kind: "sign_in_code",
    locale: "en",
    code: "482913",
    email: "walter@example.com",
    support: "help@example.com",
    url: APP,
  },
  email_change_link: { kind: "email_change_link", locale: "en", url: `${APP}/api/auth/verify-email?token=${TOKEN}` },
  email_changed: {
    kind: "email_changed",
    locale: "en",
    email: "walter@example.com",
    newEmail: "walter.white@example.com",
    url: `${APP}/email-undo?token=${TOKEN}`,
  },
  github_linked: {
    kind: "github_linked",
    locale: "en",
    login: "walter-gh",
    at: "2026-10-14T13:44:00.000Z",
    timeZone: "America/New_York",
    url: `${APP}/email-undo?kind=github&token=${TOKEN}`,
  },
  google_linked: {
    kind: "google_linked",
    locale: "en",
    login: "walter@example.com",
    at: "2026-10-14T13:44:00.000Z",
    timeZone: "America/New_York",
    url: `${APP}/email-undo?kind=google&token=${TOKEN}`,
  },
  app_connected: {
    kind: "app_connected",
    locale: "en",
    appName: "Claude",
    orgName: "Acme",
    url: `${ORG_URL}/settings/apps`,
  },
  deletion_code: {
    kind: "deletion_code",
    locale: "en",
    code: "482913",
    email: "walter@example.com",
    support: "help@example.com",
    url: APP,
  },
  "deletion_code-workspace": {
    kind: "deletion_code",
    locale: "en",
    code: "482913",
    email: "walter@example.com",
    orgName: "Acme",
    support: null,
    url: APP,
  },
  account_deleting: {
    kind: "account_deleting",
    locale: "en",
    email: "walter@example.com",
    orgNames: ["Acme"],
    dueAt: DUE,
    timeZone: "America/New_York",
    support: "help@example.com",
    url: APP,
  },
  account_deleted: {
    kind: "account_deleted",
    locale: "en",
    email: "walter@example.com",
    orgNames: ["Acme"],
    dueAt: DUE,
    timeZone: "America/New_York",
    support: "help@example.com",
    url: APP,
  },
  "account_deleted-many": {
    kind: "account_deleted",
    locale: "en",
    email: "walter@example.com",
    orgNames: ["Acme", LONG_ORG, "Walter's drafts", "Side project", "Book club", "Family"],
    dueAt: DUE,
    timeZone: "America/New_York",
    support: null,
    url: APP,
  },

  // Joining
  invitation: {
    kind: "invitation",
    orgName: "Acme",
    inviterName: "Walter",
    inviterEmail: "walter@example.com",
    crew: [THEO, ADA, LIA],
    url: `${APP}/invite/T7xQ2mVb9KpL`,
    role: "member",
  },
  "invitation-start": {
    kind: "invitation",
    orgName: "Acme",
    inviterName: "Walter",
    inviterEmail: "walter@example.com",
    crew: [ATLAS, THEO],
    url: `${APP}/invite/T7xQ2mVb9KpL`,
    role: "member",
    note: "Welcome aboard! Ada already has the first tickets ready for you.",
    roles: ["Support"],
    channels: ["support", "urgent-tickets"],
    agents: ["Ada", "Atlas"],
  },
  "invitation-long-name": {
    kind: "invitation",
    orgName: LONG_ORG,
    inviterName: "",
    url: `${APP}/invite/T7xQ2mVb9KpL`,
    role: "owner",
  },
  invite_request: {
    kind: "invite_request",
    orgName: "Acme",
    email: "joao@example.com",
    url: `${ORG_URL}/settings/members`,
  },
  join_request: {
    kind: "join_request",
    orgName: "Acme",
    name: "João",
    email: "joao@example.com",
    url: `${ORG_URL}/settings/members?request=jr_7&do=approve`,
    denyUrl: `${ORG_URL}/settings/members?request=jr_7&do=deny`,
  },
  "join_request-outside": {
    kind: "join_request",
    orgName: "Acme",
    name: "João",
    email: "joao@example.com",
    url: `${ORG_URL}/settings/members?request=jr_8&do=approve`,
    denyUrl: `${ORG_URL}/settings/members?request=jr_8&do=deny`,
    outsideOf: "Northwind Consulting",
  },
  join_code: { kind: "join_code", orgName: "Acme", code: "482913", url: APP },
  join_answer: {
    kind: "join_answer",
    outcome: "joined",
    orgName: "Acme",
    approverName: "Walter",
    role: "member",
    crew: [THEO, ADA],
    url: ORG_URL,
  },
  "join_answer-denied": {
    kind: "join_answer",
    outcome: "denied",
    orgName: "Acme",
    reason: "We only take people from the support team for now.",
  },
  waitlist_confirm: {
    kind: "waitlist_confirm",
    locale: "en",
    email: "joao@example.com",
    url: `${APP}/?confirm=wl_8Hq2`,
  },
  partner_waitlist: { kind: "partner_waitlist", locale: "en", url: APP },
  early_access: {
    kind: "early_access",
    locale: "en",
    email: "joao@example.com",
    url: `${APP}/signup?email=joao%40example.com&access=${TOKEN}`,
    days: 14,
  },
  early_access_allowed: {
    kind: "early_access_allowed",
    locale: "en",
    email: "joao@example.com",
    url: `${APP}/onboarding`,
  },

  // Workspace
  calendar_invite: (locale) => ({
    kind: "calendar_invite",
    orgName: "Acme",
    inviterName: "Walter",
    title: "Weekly support review",
    when: formatWhen(new Date("2026-10-20T13:00:00.000Z"), "America/New_York", locale),
    url: `${ORG_URL}/calendar?open=4c0a&day=2026-10-20`,
  }),
  budget: {
    kind: "budget",
    level: "warning",
    agentName: "Ada",
    agentColor: "green",
    orgName: "Acme",
    percent: 82.4,
    url: `${ORG_URL}/agents/a1?tab=settings&sec=budget`,
  },
  "budget-exhausted": {
    kind: "budget",
    level: "exhausted",
    agentName: "Atlas",
    agentColor: "amber",
    orgName: "Acme",
    percent: 100,
    url: `${ORG_URL}/agents/a2?tab=settings&sec=budget`,
  },
  disk_full: {
    kind: "disk_full",
    level: "warning",
    computerName: "Acme's computer",
    orgName: "Acme",
    usedGb: 172.4,
    sizeGb: 200,
    url: `${ORG_URL}/settings/storage`,
  },
  "disk_full-last": {
    kind: "disk_full",
    level: "last",
    computerName: "Acme's computer",
    orgName: "Acme",
    usedGb: 478,
    sizeGb: 500,
    biggerGb: 1000,
    url: `${ORG_URL}/settings/storage`,
  },
  approval_digest: {
    kind: "approval_digest",
    orgName: "Acme",
    items: [{ agentName: "Ada", agentColor: "green", title: "Merge pull request #42: new order form", ageHours: 5 }],
    url: `${ORG_URL}/approvals?open=ap_91`,
  },
  "approval_digest-many": {
    kind: "approval_digest",
    orgName: "Acme",
    items: [
      { agentName: "Ada", agentColor: "green", title: "Merge pull request #42: new order form", ageHours: 5 },
      { agentName: "Atlas", agentColor: "amber", title: "Deploy the site to production", ageHours: 4.6 },
      { agentName: "Lodi", agentColor: "sky", title: "Send the October newsletter to 1,240 customers", ageHours: 4.2 },
      {
        agentName: "Atlas",
        agentColor: "amber",
        title: "Deploy 3f2a9c1e5b7d8f0a2c4e6b8d0f1a3c5e7b9d1f3a to production",
        ageHours: 4.1,
      },
      { agentName: "", title: "Refund order #10293 for joao@example.com", ageHours: 4 },
    ],
    url: `${ORG_URL}/approvals`,
  },
  workspace_deleting: {
    kind: "workspace_deleting",
    locale: "en",
    orgName: "Acme",
    byName: "Walter",
    dueAt: DUE,
    timeZone: "America/New_York",
    owner: true,
    url: ORG_URL,
  },
  "workspace_deleting-member": {
    kind: "workspace_deleting",
    locale: "en",
    orgName: "Acme",
    byName: "Walter",
    dueAt: DUE,
    timeZone: "America/New_York",
    owner: false,
    url: ORG_URL,
  },
  workspace_restored: { kind: "workspace_restored", locale: "en", orgName: "Acme", byName: "Walter", url: ORG_URL },
  computer_ready: {
    kind: "computer_ready",
    orgName: "Acme",
    needsAi: true,
    hasAgents: true,
    crew: [THEO, ADA, LIA, ATLAS],
    url: ORG_URL,
  },
  "computer_ready-no-agents": {
    kind: "computer_ready",
    orgName: "Acme",
    needsAi: false,
    hasAgents: false,
    url: ORG_URL,
  },

  // AI plans
  plan_opened: {
    kind: "plan_opened",
    locale: "en",
    orgName: "Acme",
    byName: "João",
    agentName: "Ada",
    plan: "Claude",
    was: { mode: "people", names: ["Support", "Lodi"] },
    now: { mode: "everyone", names: [] },
    url: `${ORG_URL}/agents/a1?tab=settings&sec=audience`,
  },
  account_opened: {
    kind: "account_opened",
    locale: "en",
    orgName: "Acme",
    byName: "João",
    account: "Work",
    plan: "Claude",
    right: "reply",
    was: { mode: "owner", names: [] },
    now: { mode: "everyone", names: [] },
    url: `${ORG_URL}/settings/usage`,
  },
  plan_waiting: {
    kind: "plan_waiting",
    locale: "en",
    orgName: "Acme",
    agents: 4,
    channels: 3,
    routines: 2,
    crew: [THEO, ADA, LIA, ATLAS],
    url: `${ORG_URL}/settings/billing`,
  },
  "plan_waiting-picked": {
    kind: "plan_waiting",
    locale: "en",
    orgName: "Acme",
    agents: 1,
    channels: 1,
    routines: 1,
    url: `${ORG_URL}/settings/billing`,
    picked: {
      agentName: "Ada",
      role: "Billing",
      today: ["The list of who is late", "A reminder ready for each one", "A summary for Walter"],
      ai: "Claude",
    },
  },
  // The second reminder, three days on: the deliveries still waiting.
  "plan_waiting-later": {
    kind: "plan_waiting",
    locale: "en",
    orgName: "Acme",
    agents: 1,
    channels: 1,
    routines: 1,
    url: `${ORG_URL}/settings/billing`,
    picked: {
      agentName: "Ada",
      role: "Billing",
      today: ["The list of who is late", "A reminder ready for each one", "A summary for Walter"],
      ai: "Claude",
      later: true,
    },
  },

  // Chat surfaces
  surface_linked: {
    kind: "surface_linked",
    locale: "en",
    surface: "Example Chat",
    display: "+1 202 555 0123",
    orgName: "Acme",
    url: `${APP}/email-undo?kind=surface&token=${TOKEN}`,
  },
  surface_unlinked: {
    kind: "surface_unlinked",
    locale: "en",
    surface: "Example Chat",
    display: "+1 202 555 0123",
    url: `${ORG_URL}/settings/links`,
  },
  surface_request: {
    kind: "surface_request",
    locale: "en",
    surface: "Example Chat",
    display: "+1 202 555 0123",
    url: `${ORG_URL}/settings/links?link=1`,
  },
  surface_code: {
    kind: "surface_code",
    locale: "en",
    surface: "Example Chat",
    display: "+1 202 555 0123",
    code: "482913",
    url: APP,
  },
  surface_code_account: {
    kind: "surface_code",
    locale: "en",
    surface: "Example Chat",
    display: "+1 202 555 0123",
    code: "482913",
    url: APP,
    account: true,
  },
  surface_unavailable: {
    kind: "surface_unavailable",
    locale: "en",
    surface: "Example Chat",
    display: "+1 202 555 0123",
    url: APP,
  },
  surface_shared: {
    kind: "surface_shared",
    locale: "en",
    surface: "Example Chat",
    display: "+1 202 555 0123",
    url: `${APP}/email-undo?kind=surface&token=${TOKEN}`,
  },

  // To the people who run the server
  support_reply: {
    kind: "support_reply",
    locale: "en",
    reply: "received",
    assistedByAi: true,
    support: "help@example.com",
    url: APP,
  },
  "support_reply-written": {
    kind: "support_reply",
    locale: "en",
    text: "The export stopped because the file was over the size limit.\nThe limit is higher now, so the same export works.",
    assistedByAi: false,
    support: null,
    url: APP,
  },
  autonomy_report: {
    kind: "autonomy_report",
    day: "2026-10-13",
    totalStalls: 68,
    stalls: [
      { metric: "mentionNoRun", today: 7, average: 4.3 },
      { metric: "readOnly", today: 40, average: 12.1 },
      { metric: "promiseUnkept", today: 3, average: 0.6 },
      { metric: "promiseIgnored", today: 1, average: 0 },
      { metric: "handoffUnanswered", today: 5, average: 2 },
      { metric: "limitStops", today: 2, average: 1.4 },
      { metric: "personUnanswered", today: 3, average: 0.9 },
      { metric: "taskStartFailed", today: 8, average: 1.1 },
    ],
    noise: [
      { metric: "noiseRuns", today: 12, average: 9.7 },
      { metric: "quietRuns", today: 10, average: 8.1 },
      { metric: "ackReplies", today: 1, average: 1.3 },
      { metric: "idleWakes", today: 1, average: 0.3 },
      { metric: "noiseTokens", today: 1_204_311, average: 980_412.6 },
      { metric: "noiseCostNanoUsd", today: 3_104_000_000, average: 2_410_000_000 },
    ],
    topStalls: [
      { name: "Acme", count: 61 },
      { name: LONG_ORG, count: 7 },
    ],
    topNoise: [{ name: "Acme", count: 12, costNanoUsd: 3_104_000_000 }],
    url: APP,
  },
  "autonomy_report-quiet": {
    kind: "autonomy_report",
    day: "2026-10-13",
    totalStalls: 0,
    stalls: [{ metric: "readOnly", today: 0, average: 5.7 }],
    noise: [{ metric: "noiseRuns", today: 0, average: 9.7 }],
    topStalls: [],
    topNoise: [],
    url: APP,
  },
  feedback: {
    kind: "feedback",
    feedback: {
      to: "feedback@example.com",
      name: "João",
      email: "joao@example.com",
      orgName: "Acme",
      text: "The approvals page jumps to the top every time an agent asks for something new.",
      where: `/org/${ORG}/approvals`,
      app: "web",
      version: "2026.10.14.1",
    },
  },
  "feedback-about": {
    kind: "feedback",
    feedback: {
      to: "feedback@example.com",
      name: "João",
      email: "joao@example.com",
      orgName: LONG_ORG,
      text: "Ada answered in the wrong channel.\nShe was asked in #support and posted the answer in #general.",
      where: `/org/${ORG}/c/support`,
      app: "desktop 0.6.1",
      about: { kind: "message", label: "Ada", text: "The refund for order #10293 is done." },
      facts: [
        ["Channel", "#support"],
        ["Agent", "Ada"],
      ],
      files: [
        {
          id: "f1",
          name: "screen-recording.mov",
          contentType: "video/quicktime",
          size: 18_400_000,
          kind: "video",
          url: `${APP}/api/feedback-files/f1?token=${TOKEN}`,
          expiresAt: "2026-10-28T13:44:00.000Z",
        },
      ],
      version: "2026.10.14.1",
    },
  },
};

/** Served from the catalog's own files: what the emails' `<img>` and font addresses start with. */
export const ART_BASE = "email/";
/** The emails a self-hosted server sends, whose footer names it; the rest come from the Cloud's. */
const HOME: Record<string, string> = { "verify_email-self-hosted": SELF_HOSTED };

export function sampleFor(id: string, locale: EmailLocale): Sample {
  const fixture = EMAILS[id];
  if (!fixture) throw new Error(`No email ${id}`);
  const sample = typeof fixture === "function" ? fixture(locale) : fixture;
  return sample.kind === "feedback" ? sample : ({ ...sample, locale } as EmailTemplate);
}

/** The HTML the server sends for `id` in `locale`. A feedback is in English whatever the language. */
export function renderSample(id: string, locale: EmailLocale): string {
  const sample = sampleFor(id, locale);
  if (sample.kind === "feedback") return renderFeedback(sample.feedback).html;
  return renderEmail(sample, { home: HOME[id] ?? APP, base: ART_BASE, files: null }).html;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const out = resolve(args.includes("--out") ? String(args[args.indexOf("--out") + 1]) : "tools/catalog/emails");
  rmSync(out, { recursive: true, force: true });
  for (const locale of LOCALE_CODES) {
    mkdirSync(join(out, locale), { recursive: true });
    for (const id of Object.keys(EMAILS)) writeFileSync(join(out, locale, `${id}.html`), renderSample(id, locale));
  }
  console.log(`${Object.keys(EMAILS).length} emails in ${LOCALE_CODES.length} languages in ${out}`);
}
