import {
  type AgentStatusLine,
  type AiAccounts,
  type ApiClient,
  ApiError,
  type AppNotification,
  type Approval,
  type BrowserProfile,
  type CodeSession,
  type DriveFolder,
  type EndedTask,
  type MachineOutages,
  type ManagedTask,
  type PersonUsage,
  type PluginInstall,
  type PluginRecipe,
  type VaultItem,
  type VaultItemDetail,
  type VaultOverview,
} from "@agenteschat/client";
import { type CallMarks, MY_SPEECH_IDLE, NO_MARKS } from "@agenteschat/client/lib/call-room";
import type { AppLocale } from "@agenteschat/i18n/locale";
import {
  agentClientId,
  colIds,
  renameSheet,
  rowIds,
  SYSTEM,
  setValues,
  sheetIds,
  sheetLocale,
  writeDocument,
} from "@agenteschat/live";
import { type ExampleWords, exampleWidgetSpec } from "@agenteschat/ui/widgets/spec";
import { macWith, planAccount, used } from "../../web/stories/agents/limits";
import {
  bundle,
  installedStudio,
  installedVideo,
  largerStudio,
  packageStory,
  studioApps,
  studioVideo,
} from "../../web/stories/chat/agent-package";
import { views as landscapes, report } from "../../web/stories/chat/album";
import { dailySummary } from "../../web/stories/chat/daily-summary";
import { channelEvents } from "../../web/stories/chat/events";
import { groupFaces } from "../../web/stories/chat/group-faces";
import { groupedMessages } from "../../web/stories/chat/grouped";
import { lineOf, lodiOffers, OPEN_PAGE_WHY, openPageOffer } from "../../web/stories/chat/open-page";
import { OVERNIGHT, VISITED_YESTERDAY } from "../../web/stories/chat/overnight";
import { stoppedReplies } from "../../web/stories/chat/stopped";
import { nameApprovalThread, threadApproval, threadApprovalsInChannel } from "../../web/stories/chat/thread-approval";
import { lodiViews, VIEW_TASK_TITLE, viewTask } from "../../web/stories/chat/view-chips";
import { SCRIPT_RUNS, SCRIPTED, scripted } from "../../web/stories/work/routine-script";
import { codeSession, codeTerminals } from "../../web/test/code-session-fixture";
import {
  ADA_ID,
  ATLAS_ID,
  ENG_ID,
  type FakeState,
  fakeAgentBrain,
  fakeDashboardsOf,
  fakeLiveOf,
  fakeMachinesOf,
  fakeUsageOverview,
  GENERAL_ID,
  LODI_ID,
  meWithRole,
  NOW,
  ORG_ID,
  seedDm,
  withRightHand,
} from "../../web/test/fake-api";
import type { FakeSocket } from "../../web/test/fake-socket";
import { notification } from "../../web/test/fakes/notifications";
import { bubbleAlbum, bubbleFiles, bubbleRequests, bubbleTallPhoto, bubbleWork } from "./bubbles";

/**
 * A made-up workspace a shot opens in (`screens.ts`), on the web tests' fake server seeded in English, as the web's
 * screen stories have it (`apps/web/stories/app.tsx`). Names only from that seed (Acme, Walter, João, Ada, Atlas) and
 * addresses at example.com.
 */
export type World = {
  signedIn: boolean;
  /** Offline gallery images for this screenshot, keyed by fixed attachment id. */
  gallery?: { pictures: Record<string, string>; channelId?: string; note?: { id: string; name: string; text: string } };
  /** The fake's own sample files, wiki pages, skills and routines; off: none. */
  samples?: boolean;
  /** Changes the seeded (English) state; its return value replaces it. */
  state?: (state: FakeState) => FakeState | undefined;
  /** Seeds the fake's parts that FakeState has no field for, by wrapping the api (synchronously). */
  prepare?: (api: ApiClient) => void;
  /** Frames pushed on the first socket once it is open (an agent at work: `agent.run`). */
  live?: (socket: FakeSocket) => void;
  /** A notice that arrives while reading a different conversation. */
  notice?: AppNotification;
  /**
   * What the world adds through the fake's own api before any screen reads it, and fixed ids for what the fake names
   * as it seeds (`mockId`: a name that changes with the order screens first read things): each key stands for the id
   * it maps to, in what screens send and in what they are answered (`swapped`). Every call waits for it.
   */
  made?: (api: ApiClient) => Promise<Record<string, string | undefined>>;
  /** The forms that open a pushed picker are open (`forms.ts`): each picker's link shows its form's list. */
  forms?: true;
  /** The computers that went offline (`GET …/machines/outages`, read outside the api: host.tsx answers it). */
  outages?: MachineOutages;
  /** The language the person picked (`/me`'s locale); English when unset. */
  locale?: AppLocale;
  /** When Walter last opened the workspace (ms): the day before the fake's now, and the first channel opened greets. */
  lastVisit?: number;
};

const plain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

/** `value` with every string (and object key) `to` names exchanged for its value, in a copy: the fake's own stays. */
export function swapped<T>(value: T, to: ReadonlyMap<string, string>): T {
  if (to.size === 0) return value;
  if (typeof value === "string") return (to.get(value) ?? value) as T;
  if (Array.isArray(value)) return value.map((item) => swapped(item, to)) as T;
  if (!plain(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [to.get(k) ?? k, swapped(v, to)])) as T;
}

export const DESIGN_ID = "00000000-0000-4000-8000-0000000000c3";
export const DM_ADA_ID = `dm-${ADA_ID}`;
export const QUESTION_ID = "n-question";
export const REPORTS_FOLDER_ID = "folder-reports";
export const EMPTY_FOLDER_ID = "folder-empty";
/** Stands for the first sample file, whose id the fake makes up as it seeds. */
export const FIRST_FILE_ID = "file-first";
export const FAILED_SESSION_ID = "s-failed";
export const DM_LODI_ID = `dm-${LODI_ID}`;
/** The threads of #general where Lodi answered with an offer to open a screen, by what each one shows. */
export const OFFER_THREADS = {
  none: "t-none",
  roles: "t-roles",
  long: "t-long",
  agent: "t-agent",
  channel: "t-channel",
} as const;

const DAY = 24 * 3_600_000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** The timing walk's other destination. A recent DM has a last message to prefetch, a live agent in the
 * header and a full viewport of text to lay out. The ordinary pictures and channel walk keep their fixtures. */
export function timingDm(state: FakeState) {
  const me = state.me?.user.id;
  if (!me) return;
  for (let i = 0; i < 32; i++) {
    const issue = Math.floor(i / 2) + 1;
    const ask = i % 2 === 0;
    state.messages.push({
      id: `report-${i}`,
      channelId: DM_ADA_ID,
      threadId: null,
      author: ask ? { type: "person", id: me } : { type: "agent", id: ADA_ID },
      body: ask
        ? `What changed in report ${issue}? Please include the feedback from the team.`
        : `**Weekly report ${issue}**\n\nThe team sent the new cover and the updated table of contents. I moved the summary to the first page and kept the detailed notes next to each chart.\n\nThe final page now lists the remaining questions for the next meeting.`,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: ago((32 - i) / 3),
    });
  }
}

/** The first picture has a generated filename. The last, a tall screenshot, is past the mosaic's visible tiles. */
const { sunrise, ...otherViews } = landscapes;
export const GALLERY = { "image-20261204172356-847206": sunrise, ...otherViews, ...report };

function galleryConversation(state: FakeState) {
  const channelId = seedDm(state, { type: "agent", id: ADA_ID }, { body: "Pode mandar as capas e o relatório?" });
  const artifacts = Object.keys(GALLERY).map((id) => ({ id, title: `${id}.png`, version: 1 }));
  state.messages.push(
    lineOf("gallery", channelId, { type: "person", id: "u-walter" }, "Qual capa você prefere?", 1, {
      meta: { artifacts },
    }),
  );
  return state;
}

/** A file whose bytes are local, so holding, exporting and cancelling work with no real server or account. */
export async function demoAttachment(api: ApiClient) {
  const doc = await api.artifacts.create(ORG_ID, {
    title: "Meeting notes",
    channelId: ENG_ID,
    content: { kind: "document", markdown: "# Meeting notes\n\nReview the weekly report and update the cover." },
  });
  await api.chat.post(ORG_ID, ENG_ID, { body: "Notes from our last meeting.", attachments: [doc.id] });
}

function team(state: FakeState) {
  state.channels.push({
    id: DESIGN_ID,
    name: "design",
    topic: "Screens, icons and copy",
    visibility: "public",
    isMember: true,
    createdAt: ago(9000),
  });
  state.channelMembers[DESIGN_ID] = [
    { type: "person", id: "u-walter" },
    { type: "person", id: "u-joao" },
  ];
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 12, unread: 1, body: "The weekly report is in the Drive." });
  const reply = (id: string, author: { type: "person" | "agent"; id: string }, body: string, minutes: number) => ({
    id,
    channelId: ENG_ID,
    threadId: "m-1",
    author,
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: ago(minutes),
  });
  state.messages.push(
    reply("m-1-r0", { type: "person", id: "u-walter" }, "Only on the phone, or on the web too?", 50),
    reply("m-1-r1", { type: "agent", id: ADA_ID }, "The fix is ready and reviewed: tokens compare in seconds now.", 32),
    reply("m-1-r2", { type: "person", id: "u-joao" }, "Can we ship it today?", 30),
  );
  state.notifications = [
    notification({
      id: QUESTION_ID,
      kind: "agent_question",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { channelId: ENG_ID, threadId: "m-1", messageId: "m-2", questionId: "q-1" },
      latest: { title: "Ship the login fix today or wait for Monday?", text: "The fix is ready and reviewed." },
      createdAt: ago(4),
      updatedAt: ago(4),
    }),
    notification({
      id: "n-ap",
      kind: "approval",
      waiting: true,
      actors: [{ type: "agent", id: ATLAS_ID }],
      source: { approvalId: "ap-deploy", channelId: ENG_ID },
      latest: { title: "Run deploy workflow", text: "The 500 errors came back after release 2.14." },
      createdAt: ago(14),
      updatedAt: ago(14),
    }),
    notification({
      id: "n-thread",
      kind: "thread_reply",
      actors: [
        { type: "user", id: "u-joao" },
        { type: "agent", id: ADA_ID },
      ],
      count: 2,
      source: { channelId: ENG_ID, threadId: "m-1", label: "Login 401" },
      latest: { text: "Can we ship it today?" },
      createdAt: ago(30),
      updatedAt: ago(30),
    }),
  ];
  return state;
}

/** One of the fake's sample files: not the file from the DM with Ada that `drive` adds. */
const sample = (file: { channelId: string | null }) => file.channelId !== DM_ADA_ID;

/**
 * Two folders with fixed ids, the first holding the first two sample files. And a file from the DM with Ada, which only
 * the two of them see: its card says so. The newest, it is no sample the folders or the fixed id take.
 */
function drive(api: ApiClient) {
  const files = api.artifacts;
  const all = files.list.bind(files);
  const list = async (orgId: string) => (await all(orgId)).filter(sample);
  void files.create(ORG_ID, {
    title: "Logo ideas",
    channelId: DM_ADA_ID,
    content: { kind: "table", columns: ["Idea", "Colour"], rows: [["Wave", "Blue"]] },
  });
  const real = files.folders.bind(files);
  const made = (id: string, name: string): DriveFolder => ({
    id,
    name,
    parentId: null,
    createdBy: { type: "person", id: "u-walter" },
    createdAt: ago(600),
    updatedAt: ago(600),
  });
  let placed: Promise<unknown> | null = null;
  const place = () =>
    (placed ??= list(ORG_ID).then((samples) =>
      files.move(
        ORG_ID,
        samples.slice(0, 2).map((f) => f.id),
        REPORTS_FOLDER_ID,
      ),
    ));
  files.folders = async (orgId) => {
    await place();
    return [...(await real(orgId)), made(REPORTS_FOLDER_ID, "Reports"), made(EMPTY_FOLDER_ID, "Archive")];
  };
  files.list = async (orgId, filters) => {
    await place();
    return all(orgId, filters);
  };
}

/** The first sample file's id (`FIRST_FILE_ID`): the fake makes its files' ids up as it seeds them. */
const firstFile = async (api: ApiClient) => ({
  [FIRST_FILE_ID]: (await api.artifacts.list(ORG_ID)).find(sample)?.id,
});

/**
 * A page of messages read with `onCards` hands over the approvals its messages' cards ask for, each as its own read
 * gives it, before the page returns: what the server answers to `include=cards`. Without them an approval card mounts
 * empty and grows after the conversation has placed itself at its end, which then rests short of it.
 */
export function pageCards(api: ApiClient) {
  const chat = api.chat;
  const messages = chat.messages.bind(chat);
  chat.messages = async (orgId, channelId, options = {}) => {
    const page = await messages(orgId, channelId, options);
    if (options.onCards) {
      const ids = new Set(page.flatMap((m) => (typeof m.meta?.approvalId === "string" ? [m.meta.approvalId] : [])));
      const read = await Promise.all([...ids].map((id) => api.approvals.get(orgId, id).catch(() => null)));
      const approvals = read.filter((a): a is Approval => a !== null);
      options.onCards({ artifacts: [], polls: [], choices: [], blocks: [], approvals });
    }
    return page;
  };
}

/**
 * Lodi's offers to open a screen: the one with a reason in its DM, each other in a thread of #general it answered.
 * Walter is a member there who may not change roles, so the roles offer reads who can't.
 */
function offers(state: FakeState) {
  team(state);
  lodiOffers(state, { page: "vault", why: OPEN_PAGE_WHY.vault });
  meWithRole(state, []);
  state.channelMembers[GENERAL_ID]?.push({ type: "agent", id: LODI_ID });
  const thread = (root: string, ask: string, params: Record<string, string>) => [
    lineOf(root, GENERAL_ID, { type: "person", id: "u-walter" }, `@lodi ${ask}`, 2, { mentionedAgentIds: [LODI_ID] }),
    openPageOffer(`${root}-offer`, GENERAL_ID, params, undefined, { threadId: root }),
  ];
  state.messages.push(
    ...thread(OFFER_THREADS.none, "where are the saved passwords?", { page: "vault" }),
    ...thread(OFFER_THREADS.roles, "can Reviewers merge now?", { page: "roles", why: OPEN_PAGE_WHY.roles }),
    ...thread(OFFER_THREADS.long, "can Ada and Atlas use Linear?", { page: "connectors", why: OPEN_PAGE_WHY.long }),
    ...thread(OFFER_THREADS.agent, "which repositories may Ada change?", {
      page: "agent",
      agentId: ADA_ID,
      why: OPEN_PAGE_WHY.agent,
    }),
    ...thread(OFFER_THREADS.channel, "can Ada answer here?", {
      page: "channel",
      channelId: GENERAL_ID,
      why: OPEN_PAGE_WHY.channel,
    }),
  );
  return state;
}

/** The team's api: the Drive's folders, and #eng's thread kept as the server keeps one a reply opened. */
function teamApi(api: ApiClient) {
  drive(api);
  void (
    api.threads as ApiClient["threads"] & { openByReply(o: string, t: string, at: string): Promise<void> }
  ).openByReply(ORG_ID, "m-1", ago(50));
}

/** Lodi's reply that sent the board, a task titled `title` and Ada's screen on the outside chat, in its DM. */
const views = (title: string): World => ({
  signedIn: true,
  state: (state) => lodiViews(team(state)),
  prepare: (api) => {
    teamApi(api);
    viewTask(api, title);
  },
});

/** Ids the work world fixes (`World.made`) for what the fake names as it seeds, by what each one is. */
export const FIXED = {
  skill: "skill-review",
  skillChange: "skill-review-change",
  routine: "routine-weekly",
  scriptRoutine: "routine-script",
  event: "event-standup",
  mission: "mission-app",
  wikiPage: "wiki-onboarding",
  mcp: "mcp-helpdesk",
  block: "block-budget",
} as const;
/** The work world's own: a group of agents, a board and its widget, a computer, an audit line, a join request. */
export const SECTOR_ID = "sector-eng";
export const BOARD_ID = "board-team";
export const EMPTY_BOARD_ID = "board-empty";
export const WIDGET_ID = "widget-revenue";
export const MACHINE_ID = "00000000-0000-4000-8000-000000000951";
export const OFFICE_PC_ID = "00000000-0000-4000-8000-000000000952";
export const AUDIT_ID = "audit-merge";
export const EMAIL_APPROVAL_ID = "ap-email";
export const INVITATION_ID = "invitation-caio";
export const INVITE_LINK_ID = "link-1";
export const CONSULTATION_ID = "consult-deploy";
export const TEMPLATE_ID = "template-software";
export const PHONE_ID = "phone-pixel";
export const SESSION_ID = "session-refresh";
/** A folder of the Studio Mac's that Ada may use. */
export const SHOP_FOLDER = "/Users/walter/code/shop";
export const VAULT_ITEM_ID = "vault-login";
export const PLUGIN_INSTALL_ID = "plugin-telegram-ada";
export const BROWSER_PROFILE_ID = "profile-shop";
export const VAULT_CONNECTION_ID = "vault-1password";
export const ISSUE_NUMBER = 128;
export const WIKI_SLUG = "onboarding";
export const WIKI_FOLDER = "Processos";
/** An invitation of Walter's to Bento, signed out; any other token is one that no longer works. */
export const INVITED_BENTO = "invite-acme-bento-0001";
/** The invitations whose steps past the first screen are open (`forms.ts`): by email, and a link's ask. */
export const INVITE_FLOWS = {
  email: INVITED_BENTO,
  link: "join-acme-link",
  proven: "join-acme-proven",
} as const;
/** The live world's files (`World.made`), by kind. */
export const LIVE = {
  document: "live-brief",
  spreadsheet: "live-budget",
  slides: "live-board-update",
  canvas: "live-sketch",
} as const;
/** The sign-in's flows past the email (`forms.ts`), by what the server answered for the address. */
export const SIGN_IN_FLOWS = {
  account: "sign-in-account",
  social: "sign-in-social",
  closed: "sign-in-closed",
} as const;
/** A link to no screen of the app, whose "not found" screen is pictured (host.tsx lets it settle). */
export const NOT_FOUND_PATH = "/not-a-screen";

/**
 * The team, and the parts of the workspace that only some screens read: Atlas still being set up, a group of agents
 * (Engineering, João leads),
 * an archived channel, a request to join, an invite link, an audit line, Walter's computer with two AI accounts, a
 * board with a widget and an empty one, and Ada's mission in #eng.
 */
function work(state: FakeState) {
  team(state);
  withRightHand(state);
  const person = usageMonth(true);
  state.personUsage = { [person.userId]: person };
  state.peopleUsage = {
    month: person.since.slice(0, 7),
    since: person.since,
    until: person.until,
    totalUsd: person.total,
    plansOnly: true,
    limitsOn: true,
    live: [],
    people: [
      {
        userId: person.userId,
        name: person.name,
        image: null,
        owner: false,
        roleIds: [],
        runs: 24,
        costUsd: person.total,
        monthUsd: person.total,
        estimated: true,
        agents: person.agents.map((a) => ({ agentId: a.agentId, share: (a.amount / person.total) * 100 })),
        limitUsd: 50,
        limitFrom: "default",
        limitRoleId: null,
        raiseToUsd: null,
        ...person.limit,
        caresFor: [],
        created: 0,
        lastActiveAt: ago(12),
        now: null,
      },
    ],
  };
  // Atlas is new: its setup checklist waits, the apps step done.
  const atlas = state.agents.find((a) => a.id === ATLAS_ID);
  if (atlas) atlas.setup = { role: null, done: ["apps"], apps: { github: "read" } };
  state.agentGroups = [
    {
      id: SECTOR_ID,
      name: "Engineering",
      agentIds: [ADA_ID, ATLAS_ID],
      color: "indigo",
      icon: "code",
      leadUserId: "u-joao",
      backupUserId: "u-walter",
    },
  ];
  state.archivedChannels = [
    {
      id: "00000000-0000-4000-8000-0000000000c9",
      name: "launch-2025",
      topic: "Last year's launch",
      visibility: "public",
      archivedAt: ago(60 * 24 * 40),
    },
  ];
  state.joinRequests = [
    {
      id: "join-bento",
      name: "Bento",
      email: "bento@example.com",
      note: "I run support at Acme.",
      verified: true,
      createdAt: ago(90),
    } as NonNullable<FakeState["joinRequests"]>[number],
  ];
  state.invitations = [
    {
      id: INVITATION_ID,
      email: "caio@example.com",
      role: "member",
      roleIds: [],
      status: "pending",
      expiresAt: ago(-60 * 24 * 5),
      createdAt: ago(60 * 24 * 2),
      invitedBy: "Walter",
    },
  ];
  state.inviteLinks = [
    {
      id: INVITE_LINK_ID,
      url: "https://app.agentes.chat/join/acme-link",
      expiresAt: new Date(NOW.getTime() + 6 * 24 * 3_600_000).toISOString(),
      createdAt: ago(60 * 24),
      createdBy: "Walter",
      createdByUserId: "u-walter",
      waiting: 1,
      plain: true,
    },
  ];
  const consultation = {
    id: CONSULTATION_ID,
    kind: "question" as const,
    runId: "run-1",
    agentId: ADA_ID,
    consultedAgentId: ATLAS_ID,
    consultedRunId: "run-atlas-1",
    status: "answered" as const,
    waiting: null,
    question: "Did the 9 o'clock deploy change how tokens expire?",
    answer: "Yes: the deploy moved token expiry from milliseconds to seconds.",
    createdAt: ago(58),
    answeredAt: ago(55),
    expiresAt: ago(-60 * 24),
  };
  state.consultations = { [ENG_ID]: [consultation] };
  // Ada asks to send the weekly report by email: what the request's whole text shows.
  const deploy = state.approvals.find((a) => a.id === "ap-deploy");
  if (deploy)
    state.approvals.push({
      ...deploy,
      id: EMAIL_APPROVAL_ID,
      agentId: ADA_ID,
      tool: "send_email",
      scope: "mail:send",
      title: "Send the weekly report to Bento",
      detail: "mail.send · walter@example.com",
      email: {
        verb: "send",
        mailbox: "walter@example.com",
        provider: "Gmail",
        from: "walter@example.com",
        to: ["bento@example.com"],
        cc: [],
        bcc: [],
        subject: "Weekly report",
        body: "Hi Bento,\n\nThe login fix shipped on Tuesday and the 500 errors are gone. Two orders are still late; Atlas is on them.\n\nWalter",
        original: null,
      },
    });
  state.teamTemplates = teamTemplates();
  const dm = `dm-${ADA_ID}-${ATLAS_ID}`;
  const said = (id: string, agentId: string, body: string, minutes: number) => ({
    id,
    channelId: dm,
    threadId: null,
    author: { type: "agent" as const, id: agentId },
    body,
    mentionedAgentIds: [],
    agentRunId: agentId === ADA_ID ? "run-1" : "run-atlas-1",
    createdAt: ago(minutes),
  });
  state.consultationConversations = {
    [CONSULTATION_ID]: {
      consultation,
      messages: [
        said("cm-1", ADA_ID, consultation.question, 58),
        said("cm-2", ATLAS_ID, "Checking the release notes of 2.14.", 57),
        said("cm-3", ATLAS_ID, consultation.answer, 55),
      ],
    },
  };
  state.audit = [
    {
      id: AUDIT_ID,
      at: ago(40),
      actor: { type: "agent", id: ADA_ID, name: "Ada" },
      action: "tool.call",
      target: { type: "connection", id: "conn-gh" },
      details: { kind: "tool", connector: "github", title: "Merge PR #42 into main", behind: "person" },
      runId: "run-1",
      channelId: ENG_ID,
      channel: { id: ENG_ID, name: "eng", kind: "channel" },
      onBehalfOf: { id: "u-joao", name: "João" },
      outcome: "done",
      approval: { id: "ap-merge", status: "approved", decidedBy: { id: "u-walter", name: "Walter" } },
      secret: null,
    } as NonNullable<FakeState["audit"]>[number],
  ];
  state.taskManager = TASKS();
  state.taskSteps = {
    [RUNNING_TASK_ID]: {
      run: { createdAt: ago(6), finishedAt: null },
      steps: [
        {
          seq: 1,
          kind: "tool_call",
          data: { name: "github_get_issue", toolUseId: "u1", detail: "#128" },
          createdAt: ago(5),
        },
        {
          seq: 2,
          kind: "tool_result",
          data: { toolUseId: "u1", content: "Login 401 after the token refresh." },
          createdAt: ago(5),
        },
        {
          seq: 3,
          kind: "tool_call",
          data: { name: "run_code", toolUseId: "u2", detail: "bun test auth" },
          createdAt: ago(2),
        },
      ],
    },
  };
  // The installation's owner sees its usage report (a server of the team's own).
  state.telemetry = {
    enabled: true,
    envOff: false,
    report: {
      report: 1,
      instance: "00000000-0000-4000-8000-00000000a001",
      version: "2026.12.9",
      edition: "selfhost",
      install: "docker",
      os: "linux",
      arch: "x64",
      organizations: 1,
      people: { total: 3, active1d: 2, active7d: 3, active30d: 3 },
      agents: 2,
      lastDay: { runs: 42, toolCalls: 318, desktopMinutes: 12, terminalMinutes: 30 },
    },
  };
  return state;
}

export const RUNNING_TASK_ID = "r-login";

/** The task manager: Ada on the login fix, Atlas waiting for an approval, a routine's task done this morning. */
const TASKS = () => {
  const task = (over: Partial<ManagedTask> & Pick<ManagedTask, "runId" | "agentId" | "label">): ManagedTask => ({
    channelId: ENG_ID,
    channelKind: "channel",
    channelName: "eng",
    threadId: "m-1",
    status: "running",
    startedAt: ago(6),
    createdAt: ago(6),
    background: false,
    routine: null,
    plan: null,
    requester: { userId: "u-walter", name: "Walter" },
    brain: "model",
    machine: null,
    now: null,
    steps: 3,
    pendingMessageIds: [],
    canStop: true,
    ...over,
  });
  const now = (tool: string, detail: string) => ({
    tool,
    detail,
    connector: null,
    service: null,
    serviceIcon: null,
    at: ago(1),
  });
  const ended: EndedTask = {
    runId: "r-report",
    agentId: ATLAS_ID,
    channelId: ENG_ID,
    channelKind: "channel",
    channelName: "eng",
    threadId: null,
    status: "done",
    label: "Weekly report",
    background: true,
    routine: { id: "routine-weekly", name: "Weekly report" },
    startedAt: ago(300),
    finishedAt: ago(294),
    stoppedBy: null,
  };
  const line = (peak: number) => Array.from({ length: 60 }, (_, i) => (i % 7 === 0 ? peak : 1));
  return {
    tasks: [
      task({
        runId: RUNNING_TASK_ID,
        agentId: ADA_ID,
        label: "Fix the login 401",
        now: now("run_code", "bun test auth"),
      }),
      task({
        runId: "r-deploy",
        agentId: ATLAS_ID,
        label: "Deploy release 2.15",
        status: "waiting_approval",
        requester: { userId: "u-joao", name: "João" },
        now: now("github_run_workflow", "deploy.yml"),
        startedAt: ago(18),
        createdAt: ago(18),
      }),
    ],
    ended: [ended],
    activity: { [ADA_ID]: line(4), [ATLAS_ID]: line(2) },
  };
};

/** A team template: two agents for Acme's support. */
function teamTemplates(): NonNullable<FakeState["teamTemplates"]> {
  const draft = (name: string, role: string, line: string) => ({
    name,
    handle: name.toLowerCase(),
    role,
    line,
    instructions: line,
    appearance: null,
    channel: "support",
    routines: [],
    firstTask: null,
  });
  return [
    {
      id: TEMPLATE_ID,
      name: "Software and apps",
      sub: "Support, billing and code",
      description: "For a company that sells software.",
      team: {
        lead: "Two agents for Acme, both in #support.",
        agents: [
          draft("Bia", "Support", "Answers customers by email and chat."),
          draft("Caio", "Billing", "Sends invoices and chases late payments."),
        ],
        newChannels: ["support"],
        skills: [],
        weekly: null,
        approvals: "Bia's answers wait for your approval.",
        invite: [],
      },
    },
  ];
}

/** Agents only in their own conversations: what a workspace with no agent yet keeps of its channels. */
function noAgents(state: FakeState) {
  state.agents = [];
  for (const id of Object.keys(state.channelMembers))
    state.channelMembers[id] = (state.channelMembers[id] ?? []).filter((m) => m.type === "person");
}

/** Walter's Studio Mac, offline for 25 minutes with Ada's and Atlas's work waiting for it; the Office PC can take it. */
const OUTAGES: MachineOutages = {
  outages: [
    {
      machineId: MACHINE_ID,
      name: "Studio Mac",
      platform: "darwin",
      offlineSince: ago(25),
      agents: [
        { agentId: ADA_ID, name: "Ada", brain: "claude_code", waiting: { routines: 1, conversations: 2 } },
        { agentId: ATLAS_ID, name: "Atlas", brain: "codex", waiting: { routines: 0, conversations: 1 } },
      ],
      waitingRuns: 4,
    },
  ],
  targets: [
    {
      kind: "machine",
      machineId: OFFICE_PC_ID,
      name: "Office PC",
      platform: "windows",
      online: true,
      brains: ["claude_code", "codex"],
      reasonOff: null,
    },
  ],
};

type AiAccount = AiAccounts["accounts"][number];

const MAC_ACCOUNT = (id: string, over: Partial<AiAccount>): AiAccount => ({
  id,
  kind: "claude_code",
  label: `Claude ${id}`,
  named: true,
  email: "walter@example.com",
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: MACHINE_ID,
  computer: "Studio Mac",
  ...over,
});

/** The work world's api: the team's, Walter's computer (a Pixel plugged in when `phone`) and its AI accounts, and the boards. */
function workApi(api: ApiClient, phone = true) {
  teamApi(api);
  const machines = fakeMachinesOf.get(api);
  machines?.pair({
    id: MACHINE_ID,
    name: "Studio Mac",
    hostname: "studio",
    os: "darwin",
    arch: "arm64",
    agents: [],
    access: {
      folders: [
        { path: SHOP_FOLDER, agents: [ADA_ID] },
        { path: "/Users/walter/notes", agents: [] },
      ],
      tools: { claude: true, codex: true, commands: true, browser: true, desktop: false, terminal: true },
    },
  });
  machines?.setAiAccounts({
    accounts: [
      MAC_ACCOUNT("work", {
        label: "Work",
        plan: "team",
        usedBy: ["Ada"],
        usage: {
          windows: [
            { kind: "five_hour", usedPercent: 84, resetsAt: ago(-120) },
            { kind: "seven_day", usedPercent: 31, resetsAt: ago(-60 * 24 * 4) },
          ],
          source: "probe",
          at: ago(4),
        },
      }),
      MAC_ACCOUNT("chatgpt", { kind: "codex", label: "ChatGPT", plan: "pro", usedBy: ["Atlas"] }),
    ],
    computers: [
      {
        machineId: MACHINE_ID,
        name: "Studio Mac",
        online: true,
        mine: true,
        canAdd: true,
        keys: true,
        brains: { claude_code: true, codex: true },
        shares: { claude_code: true, codex: true, key: true },
      },
    ],
  });
  // A Pixel on the Studio Mac, Ada at work on it.
  const devices = api.devices.list.bind(api.devices);
  if (phone)
    api.devices.list = async (orgId) => {
      const list = await devices(orgId);
      return {
        ...list,
        devices: list.devices.map((d) =>
          d.id === MACHINE_ID
            ? {
                ...d,
                phones: [
                  {
                    id: PHONE_ID,
                    platform: "android" as const,
                    phoneKind: "device" as const,
                    name: "Pixel 9",
                    model: "Pixel 9",
                    osVersion: "16",
                    hostMachineId: MACHINE_ID,
                    ownerUserId: "u-walter",
                    audience: { mode: "everyone" as const, userIds: [], roleIds: [] },
                    status: {
                      kind: "in_use" as const,
                      agentId: ADA_ID,
                      agentName: "Ada",
                      userId: null,
                      userName: null,
                      since: ago(12),
                    },
                    transport: "usb" as const,
                    lastSeenAt: ago(1),
                    mayUse: true,
                    mayManage: true,
                  },
                ],
              }
            : d,
        ),
      };
    };
  code(api);
  api.vault = vault();
  plugins(api);
  api.browserProfiles = {
    list: async (): Promise<BrowserProfile[]> => [
      {
        id: BROWSER_PROFILE_ID,
        machineId: MACHINE_ID,
        name: "Shop admin",
        createdAt: ago(60 * 24 * 3),
        agentIds: [ADA_ID],
        holder: { type: "person", userId: "u-walter", since: ago(2) },
        lastUsedAt: ago(2),
      },
    ],
  } as unknown as NonNullable<ApiClient["browserProfiles"]>;
  const boards = fakeDashboardsOf.get(api);
  if (boards) boards.defaultDashboardId = BOARD_ID;
  boards?.addBoard({
    id: BOARD_ID,
    title: "Acme today",
    audience: "workspace",
    owner: { kind: "person", id: "u-walter", name: "Walter" },
  });
  boards?.addBoard({ id: EMPTY_BOARD_ID, title: "Quarter plan", audience: "private" });
  boards?.addWidget(BOARD_ID, {
    id: WIDGET_ID,
    agentId: ADA_ID,
    title: "Revenue today",
    layout: { position: 0, w: 4, h: 2 },
    spec: exampleWidgetSpec("kpi", WIDGET_WORDS),
  });
  boards?.addWidget(BOARD_ID, {
    agentId: ATLAS_ID,
    title: "Orders by day",
    layout: { position: 1, w: 4, h: 3 },
    spec: exampleWidgetSpec("bars", WIDGET_WORDS),
  });
}

const PATCH = `@@ -12,7 +12,9 @@ export async function refresh(token: Token) {
-  if (token.expiresAt < Date.now()) {
+  // expires_at comes in seconds.
+  const expires = token.expiresAt * 1000;
+  if (expires < Date.now()) {
     return renew(token);
   }`;

/** Ada's code session in #eng, on the Studio Mac: two files changed and one commit, a file and the tree to read. */
function code(api: ApiClient) {
  const session = codeSession({
    id: SESSION_ID,
    channelId: ENG_ID,
    rootId: "m-1",
    title: "Fix the token refresh",
    repo: "acme/shop",
    branch: "agentes/ada/token-refresh",
    machineId: MACHINE_ID,
    stat: { files: 2, added: 14, removed: 3, at: ago(5) },
    createdAt: ago(50),
    lastAt: ago(5),
  });
  const changes = [
    { path: "src/auth/refresh.ts", status: "modified" as const, added: 9, removed: 2 },
    { path: "src/auth/refresh.test.ts", status: "added" as const, added: 5, removed: 1 },
  ];
  api.code.list = async () => [session];
  api.code.get = async () => session;
  api.code.gitLog = async () => ({
    branch: session.branch,
    base: { branch: "main", sha: "4f2a9c1e7b3d" },
    changes,
    changesMore: false,
    commits: [
      {
        sha: "9b1e44d2c0a7f3e5",
        short: "9b1e44d",
        subject: "Compare token expiry in seconds",
        author: "Ada",
        at: ago(20),
        files: 1,
        added: 4,
        removed: 1,
      },
    ],
    more: false,
  });
  api.code.diff = async (_orgId, _id, scope) => ({
    scope,
    base: { branch: "main", sha: "4f2a9c1e7b3d" },
    files: [
      { path: "src/auth/refresh.ts", patch: PATCH, added: 9, removed: 2 },
      { path: "src/auth/refresh.test.ts", patch: '@@ -0,0 +1,5 @@\n+test("seconds", () => {});', added: 5, removed: 1 },
    ],
    added: 14,
    removed: 3,
    truncated: false,
  });
  api.code.files = async () => ({
    paths: ["README.md", "package.json", "src/auth/refresh.ts", "src/auth/refresh.test.ts", "src/index.ts"],
    truncated: false,
    changes: changes.map(({ path, status }) => ({ path, status })),
  });
  api.code.file = async (_orgId, _id, path) => ({
    path,
    state: "ok",
    content: "export async function refresh(token: Token) {\n  const expires = token.expiresAt * 1000;\n}\n",
    size: 96,
    truncated: false,
    rev: "e3b0c442",
  });
  api.code.terminals = async () => codeTerminals();
  api.code.start = async () => ({ agents: [{ agentId: ADA_ID, repos: ["acme/shop", "acme/app"], any: true }] });
}

/** The connector store's Telegram plugin (the server's recipe, its public fields), on Ada since yesterday. */
function plugins(api: ApiClient) {
  const telegram: PluginRecipe = {
    id: "telegram",
    category: "messaging",
    brand: "telegram",
    brandColor: "#26A5E4",
    program: null,
    steps: ["token", "check"],
    fields: [{ id: "token", kind: "secret" }],
    notice: null,
    keyOnServer: false,
  };
  const install: PluginInstall = {
    id: PLUGIN_INSTALL_ID,
    plugin: "telegram",
    agentId: ADA_ID,
    status: "ready",
    step: null,
    account: "Acme support",
    error: null,
    version: null,
    machine: { id: MACHINE_ID, name: "Studio Mac" },
    detail: {},
    installedByUserId: "u-walter",
    readyAt: ago(60 * 24),
    checkedAt: ago(30),
    createdAt: ago(60 * 25),
    updatedAt: ago(30),
  };
  api.plugins = {
    catalog: async () => ({ plugins: [telegram], xCallbackUrl: "" }),
    list: async () => [install],
    get: async () => install,
  } as unknown as NonNullable<ApiClient["plugins"]>;
}

/**
 * The Vault, read only (the web tests' fake has none): Walter's team login for the shop's admin, a key, his own billing
 * contact, and a 1Password connection.
 */
function vault(): NonNullable<ApiClient["vault"]> {
  const access = (patch: Partial<VaultItem["access"]> = {}): VaultItem["access"] => ({
    everyone: true,
    roleIds: [],
    userIds: [],
    allAgents: false,
    agentIds: [],
    ...patch,
  });
  const item = (patch: Partial<VaultItem> & Pick<VaultItem, "id" | "kind" | "title">): VaultItem => ({
    scope: "team",
    ownerUserId: null,
    description: "",
    website: null,
    match: "exact",
    username: null,
    keyName: null,
    keyHint: null,
    hasSecret: patch.kind !== "contact",
    contact: null,
    connectionId: null,
    sourceName: null,
    accessFromConnection: false,
    access: access(),
    missing: false,
    createdByUserId: "u-walter",
    createdByAgentId: null,
    lastUsedAt: ago(60 * 3),
    createdAt: ago(60 * 24 * 12),
    updatedAt: ago(60 * 24 * 2),
    can: { edit: true, delete: true },
    ...patch,
  });
  const overview: VaultOverview = {
    items: [
      item({
        id: VAULT_ITEM_ID,
        kind: "login",
        title: "Shop admin",
        website: "https://shop.example.com/admin",
        username: "walter@example.com",
        access: access({ agentIds: [ADA_ID] }),
      }),
      item({ id: "vault-key", kind: "key", title: "Payments", keyName: "ACME_API_KEY", keyHint: "a1b2" }),
      item({
        id: "vault-contact",
        kind: "contact",
        scope: "personal",
        ownerUserId: "u-walter",
        title: "Billing details",
        description: "Invoices for the main office",
        access: access({ everyone: false, allAgents: true }),
      }),
    ],
    connections: [
      {
        id: VAULT_CONNECTION_ID,
        kind: "onepassword",
        name: "1Password",
        scope: "team",
        ownerUserId: null,
        label: "Agents",
        config: { vaultName: "Agents" },
        access: access(),
        status: "ready",
        errorCode: null,
        itemCount: 3,
        syncedAt: ago(30),
        can: { edit: true },
      } as VaultOverview["connections"][number],
    ],
    sources: [
      {
        kind: "onepassword",
        name: "1Password",
        kinds: ["login", "key"],
        steps: ["Create a vault", "Create a service account", "Paste the token"],
        fields: [{ id: "token", kind: "secret", label: "Service account token", required: true }],
      },
    ],
    canManageTeam: true,
  };
  const read = {
    overview: async () => structuredClone(overview),
    item: async (_orgId: string, itemId: string): Promise<VaultItemDetail> => {
      const found = overview.items.find((i) => i.id === itemId);
      if (!found) throw new ApiError(404, "not_found", "Not found");
      return { ...structuredClone(found), uses: [], unreadable: false };
    },
  };
  return read as unknown as NonNullable<ApiClient["vault"]>;
}

const WIDGET_WORDS: ExampleWords = {
  days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  vsYesterday: "vs. yesterday",
  goalLine: "248 of 400",
  goalNote: "On track for the month",
  lineNote: "Last 7 days",
  rows: ["Order 4371", "Order 4402", "Order 4410"],
  rowMeta: ["3 days", "2 days", "1 day"],
  items: ["Sales are up this week.", "Two orders are late."],
  stats: ["Orders", "Refunds", "Tickets"],
  rank: ["Ada", "Atlas", "Walter", "João", "Bento"],
};

/** The fixed ids of the work world (`FIXED`), found by what each item is, and Ada's mission in #eng, made. */
async function workMade(api: ApiClient): Promise<Record<string, string | undefined>> {
  const [skills, routines, pages, files, range] = await Promise.all([
    api.skills.list(ORG_ID),
    api.routines.list(ORG_ID),
    api.wiki.tree(ORG_ID),
    api.artifacts.list(ORG_ID),
    // The fake seeds its week around its clock (the app's is fixed to NOW).
    api.calendar.range(
      ORG_ID,
      new Date(Date.now() - 40 * DAY).toISOString(),
      new Date(Date.now() + 40 * DAY).toISOString(),
    ),
  ]);
  const listed = skills.find((s) => s.source === "url");
  const review = listed ? await api.skills.get(ORG_ID, listed.id) : null;
  // Ada works on the Studio Mac; Atlas thinks with Walter's Claude plan there (where the fake lets it).
  await api.sandbox.setTarget(ORG_ID, ADA_ID, MACHINE_ID);
  await api.agents.setBrain(ORG_ID, ATLAS_ID, { brain: "claude_code", account: "work" }).catch(() => null);
  const helpdesk = await api.customConnectors.connect(ORG_ID, {
    serverUrl: "https://helpdesk.example.com/mcp/oauth/rules",
    label: "Helpdesk",
    returnTo: "/connectors",
  });
  const mission = await api.missions.create(ORG_ID, {
    agentId: ADA_ID,
    goal: "An app for iPhone and Android with sign-in, a home screen and photo upload",
    title: "Mobile app",
    channelId: ENG_ID,
    threadId: "m-1",
  });
  const block = await api.artifacts.create(ORG_ID, {
    title: "Launch budget",
    channelId: ENG_ID,
    content: {
      kind: "block",
      subtitle: "Pick where it goes",
      spec: {
        parts: [
          { type: "choice", name: "channel", label: "Channel", options: ["Email", "Search ads", "Social"] },
          {
            type: "stats",
            items: [
              { type: "stat", label: "Budget", value: 4800, format: "int", unit: "USD" },
              { type: "stat", label: "Spent", value: 1250, format: "int", unit: "USD" },
              { type: "stat", label: "Weeks left", value: 3, format: "int" },
            ],
          },
        ],
        send: { label: "Send the pick", text: "Go with {channel}", needs: ["channel"] },
      },
    },
  });
  return {
    [FIXED.skill]: review?.id,
    [FIXED.skillChange]: review?.changes?.[0]?.id,
    [FIXED.routine]: routines.find((r) => r.trigger.type === "schedule" && r.active)?.id,
    [FIXED.scriptRoutine]: routines.find((r) => r.name === SCRIPTED)?.id,
    [FIXED.event]: range.events.find((e) => e.recurrence === "none" && e.participants.length > 2)?.id,
    [FIXED.mission]: mission.id,
    [FIXED.wikiPage]: pages.find((p) => p.slug === WIKI_SLUG)?.id,
    [FIRST_FILE_ID]: files.find(sample)?.id,
    [FIXED.mcp]: helpdesk.status === "connected" ? helpdesk.server.id : undefined,
    [FIXED.block]: block.id,
  };
}

const workWorld: World = {
  signedIn: true,
  state: work,
  prepare: (api) => {
    workApi(api);
    // Today's Sentry errors runs as a script (ADR 0317): its screen says so, and its runs what the script did on each.
    scripted({}, SCRIPT_RUNS)(api);
  },
  made: workMade,
};

/** A live file of each kind in the team's Drive (the fake's live server answers their sockets), as Ada wrote them. */
async function liveMade(api: ApiClient): Promise<Record<string, string | undefined>> {
  const live = fakeLiveOf.get(api);
  if (!live) return {};
  const doc = await live.addFile(ORG_ID, {
    kind: "document",
    title: "Summer campaign brief",
    init: (y) =>
      void writeDocument(
        y,
        [
          { type: "heading", id: "h1aaaaaaaa", level: 1, runs: [{ text: "Summer campaign" }] },
          { type: "paragraph", id: "p1aaaaaaaa", runs: [{ text: "People aged 25 to 40, on their phones." }] },
          { type: "paragraph", id: "p2aaaaaaaa", list: "bullet", runs: [{ text: "Main banner" }] },
          { type: "paragraph", id: "p3aaaaaaaa", list: "bullet", runs: [{ text: "Three short videos" }] },
        ],
        SYSTEM,
      ),
  });
  const sheet = await live.addFile(ORG_ID, {
    kind: "spreadsheet",
    title: "Budget 2027",
    init: (y) => {
      const first = sheetIds(y)[0] as string;
      renameSheet(y, first, "Sheet 1", SYSTEM);
      setValues(
        y,
        { sheet: first, row: 0, col: 0 },
        [
          ["Item", "Q1", "Q2", "Q3", "Q4"],
          ["Ads", "12000", "15000", "9000", "18000"],
          ["Events", "4000", "0", "6500", "3000"],
          ["Tools", "2500", "2500", "2600", "2600"],
        ],
        sheetLocale("en-US"),
        SYSTEM,
      );
    },
  });
  const slides = await live.addFile(ORG_ID, { kind: "slides", title: "Board update" });
  const canvas = await live.addFile(ORG_ID, { kind: "canvas", title: "Onboarding flow sketch" });
  return { [LIVE.document]: doc.id, [LIVE.spreadsheet]: sheet.id, [LIVE.slides]: slides.id, [LIVE.canvas]: canvas.id };
}

/** The same sparse month against a $50 limit, as dollars for a viewer and percentages for a member. */
function usageMonth(money: boolean): PersonUsage {
  const month = NOW.toISOString().slice(0, 7);
  const amount = (usd: number) => (money ? usd : usd * 2);
  const days = [
    [1, 3, 1],
    [2, 2, 0],
    [5, 1, 1],
    [6, 4, 2],
    [8, 2, 1],
    [9, 1, 0],
    [12, 2, 1],
    [14, 1, 2],
  ] as const;
  return {
    userId: money ? "u-joao" : "u-walter",
    name: money ? "João" : "Walter",
    image: null,
    roleIds: [],
    owner: false,
    money,
    estimated: true,
    since: `${month}-01T00:00:00.000Z`,
    until: NOW.toISOString(),
    renewsAt: new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + 1, 1)).toISOString(),
    limit: { percent: 48, state: "ok", requested: false, reachedAt: null },
    total: amount(24),
    days: days.map(([day, ada, atlas]) => ({
      date: `${month}-${String(day).padStart(2, "0")}`,
      agents: { [ADA_ID]: amount(ada), [ATLAS_ID]: amount(atlas) },
    })),
    agents: [
      { agentId: ADA_ID, runs: 16, amount: amount(16) },
      { agentId: ATLAS_ID, runs: 8, amount: amount(8) },
    ],
    recent: [],
    created: [],
  };
}

/** Walter as a member of the work world: no role that administers, so the admins' screens say what he may do. */
function member(state: FakeState) {
  work(state);
  meWithRole(state, []);
  const mine = usageMonth(false);
  state.personUsage = { [mine.userId]: mine };
  delete state.peopleUsage;
  return state;
}

/**
 * What the server sends Walter as a member: the team's board is João's and Ada's routine is João's agent's, for him to
 * read only (an owner keeps their rights whatever their role, so Walter's own board would look the same).
 */
function memberApi(api: ApiClient) {
  workApi(api);
  const board = fakeDashboardsOf.get(api)?.boards.find((b) => b.id === BOARD_ID);
  if (board)
    Object.assign(board, {
      owner: { kind: "person", id: "u-joao", name: "João" },
      ownerUserId: "u-joao",
      mine: false,
      canEdit: false,
      canManage: false,
    });
  const list = api.routines.list.bind(api.routines);
  api.routines.list = async (orgId) => (await list(orgId)).map((r) => ({ ...r, canManage: false }));
}

/** The work world's, the onboarding page locked: only who configures the workspace edits it. */
async function memberMade(api: ApiClient) {
  const ids = await workMade(api);
  await api.wiki.lock(ORG_ID, WIKI_SLUG, true);
  return ids;
}

/**
 * The work world at its longest: names, a channel and a topic that a narrow phone must wrap or cut, an email that
 * does not break.
 */
function worst(state: FakeState) {
  work(state);
  return longNames(state);
}

/** The longest names and an unbreakable email in whatever world `state` holds. */
function longNames(state: FakeState) {
  const long = {
    ada: "Ada Lovelace, research and quarterly planning assistant",
    atlas: "Atlas Operations and Infrastructure on-call",
    joao: "João Pedro de Albuquerque Cavalcanti Ferreira",
    eng: "engineering-platform-reliability-and-incidents",
  };
  for (const agent of state.agents) agent.name = agent.id === ADA_ID ? long.ada : long.atlas;
  const joao = state.members.find((m) => m.userId === "u-joao");
  if (state.personUsage?.["u-joao"]) state.personUsage["u-joao"].name = long.joao;
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    if (view.models[0]) view.models[0].label = "Claude Opus 5.5 (extended context and thinking)";
    if (view.agents[0]) view.agents[0].name = long.ada;
    if (view.outlook) {
      view.outlook.short = true;
      view.outlook.used = 82;
      view.outlook.ends = 144;
      view.outlook.full = ago(-24 * 60);
      for (const point of view.outlook.points) point.percent *= 2;
    }
    return view;
  };
  if (joao) {
    joao.name = long.joao;
    joao.email = "joao.pedro.de.albuquerque.cavalcanti.ferreira@example.com";
  }
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) {
    eng.name = long.eng;
    eng.topic = "Code, bugs, deploys, incidents, on-call handovers and everything the platform team keeps running";
  }
  const sector = state.agentGroups?.[0];
  if (sector) sector.name = "Engineering, platform reliability and incident response";
  return state;
}

/** The Claude accounts on the MacBook and Atlas's ChatGPT one, at its limit. */
const WORK = planAccount("acct_work", "Work", 40);
const PERSONAL = planAccount("acct_personal", "Personal", 10);
const CHATGPT = planAccount("acct_chatgpt", "Work", 100, "codex");

/**
 * Ada and Atlas on plans on Walter's MacBook, for what their "Thinks with" says of a limit: Ada on Claude's Work with
 * Personal after it, Atlas alone on ChatGPT at its limit, its wait in #eng. `ownFirst`: Ada alone on Work instead,
 * beside the MacBook's own Claude sign-in.
 */
const limits = (ownFirst: boolean): World => {
  const claude = ownFirst ? [WORK] : [WORK, PERSONAL];
  return {
    signedIn: true,
    state: (state) => {
      team(state);
      for (const a of state.agents) {
        if (a.id === ADA_ID)
          a.brain = { kind: "claude_code", model: "Sonnet 5.5", computer: "MacBook", account: "Work" };
        if (a.id === ATLAS_ID) a.brain = { kind: "codex", model: "GPT-6 Sol", computer: "MacBook", account: "Work" };
      }
      state.messages.push({
        id: "w-line",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ATLAS_ID },
        body: "The ChatGPT plan hit its limit",
        mentionedAgentIds: [],
        agentRunId: "r-w-line",
        createdAt: ago(5),
        meta: {
          bodyCode: "plan_limit_wait_unknown",
          bodyParams: { plan: "ChatGPT" },
          usageWait: { code: "plan_limit", runId: "r-w-line", forUserId: "u-joao" },
        },
      });
      return state;
    },
    prepare: (api) => {
      teamApi(api);
      macWith(api, [...claude, CHATGPT], ownFirst ? { claude_code: { plan: "max", usage: used(30) } } : undefined);
      for (const id of [ADA_ID, ATLAS_ID]) void api.sandbox.setTarget(ORG_ID, id, "machine_1");
      api.agents.brain = async (_orgId, agentId) =>
        agentId === ATLAS_ID
          ? fakeAgentBrain(ATLAS_ID, {
              brain: "codex",
              effectiveModel: "gpt-6-sol",
              account: CHATGPT.id,
              accounts: [CHATGPT],
            })
          : fakeAgentBrain(ADA_ID, {
              brain: "claude_code",
              effectiveModel: "sonnet",
              account: WORK.id,
              accounts: claude,
              ...(ownFirst ? { ownUsage: { claude_code: used(30) } } : {}),
            });
    },
  };
};

/**
 * What a call-stage picture changes: each member's marks (hands, cameras), the agents' office groups, faces (walks)
 * and rooms.
 */
interface StageTweaks {
  marks?: Record<string, Partial<CallMarks>>;
  offices?: Record<string, string>;
  faces?: (now: number) => Record<string, unknown>;
  rooms?: Record<string, string>;
  speaking?: string;
}

/** On the stage, connected: the clock reads six minutes from the start, drawn once for the picture. */
const callStageWorld = (tweaks: StageTweaks = {}): World => ({
  ...callsWorld,
  state: (state) => {
    const s = callsWorld.state?.(state) ?? state;
    if (!s.agents.some((a) => a.id === LODI_ID)) withRightHand(s);
    for (const a of s.agents) if (tweaks.rooms?.[a.id]) a.cameraScene = tweaks.rooms[a.id];
    return s;
  },
  prepare: (api) => {
    callsWorld.prepare?.(api);
    const participants = [
      { kind: "person", id: "u-walter", state: "in", voice: null },
      { kind: "agent", id: ADA_ID, state: "in", voice: "on" },
      { kind: "agent", id: ATLAS_ID, state: "in", voice: "on" },
      { kind: "agent", id: LODI_ID, state: "in", voice: "on" },
      { kind: "person", id: "u-joao", state: "in", voice: null },
    ] as const;
    const stage = {
      id: CALL_STAGE_ID,
      channelId: ENG_ID,
      kind: "channel" as const,
      state: "live" as const,
      startedAt: ago(6),
      endedAt: null,
      endReason: null,
      participants: participants.map((p) => ({ ...p, office: tweaks.offices?.[p.id] ?? null })),
    };
    api.calls.get = async () => stage;
    const marks = (identity: string) => ({ ...NO_MARKS, ...tweaks.marks?.[identity] });
    const agent = (id: string, state: string, speaking = false) => ({
      identity: `a:${id}`,
      speaking: tweaks.speaking ? tweaks.speaking === `a:${id}` : speaking,
      mic: true,
      camera: false,
      attributes: {
        state: tweaks.speaking ? (tweaks.speaking === `a:${id}` ? "speaking" : "listening") : state,
        voice: "on",
      },
      marks: marks(`a:${id}`),
    });
    const now = Date.now();
    // Required here, in the app: the catalog's scripts read these worlds outside React Native.
    const { showCallForPictures } =
      require("../src/features/calls/session") as typeof import("../src/features/calls/session");
    showCallForPictures({
      orgId: ORG_ID,
      callId: CALL_STAGE_ID,
      channelId: ENG_ID,
      me: "u:u-walter",
      startedAt: now - 6 * 60_000,
      status: "connected",
      droppedAt: null,
      end: null,
      members: [
        {
          identity: "u:u-walter",
          speaking: false,
          mic: true,
          camera: false,
          attributes: {},
          marks: marks("u:u-walter"),
        },
        agent(ADA_ID, "speaking", true),
        agent(ATLAS_ID, "thinking"),
        agent(LODI_ID, "listening"),
        { identity: "u:u-joao", speaking: false, mic: false, camera: false, attributes: {}, marks: marks("u:u-joao") },
      ],
      mic: true,
      camera: false,
      facing: "user",
      speaker: true,
      captions: false,
      captionLines: [],
      faces: (tweaks.faces?.(now) ?? {}) as never,
      lastActiveAt: now,
      idle: "awake",
      micBlocked: false,
      silenced: [],
      deafened: false,
      mySpeech: MY_SPEECH_IDLE,
    });
  },
});

/** The live sheet Ada works in on the call's stage (`call-work`), her selection on next month's number: its id. */
async function forecastInCall(api: ApiClient): Promise<string | null> {
  const live = fakeLiveOf.get(api);
  if (!live) return null;
  const file = await live.addFile(ORG_ID, {
    kind: "spreadsheet",
    title: "Q4 forecast",
    init: (y) => {
      const first = sheetIds(y)[0] as string;
      renameSheet(y, first, "Forecast", SYSTEM);
      setValues(
        y,
        { sheet: first, row: 0, col: 0 },
        [
          ["Plan", "Seats", "Price", "MRR"],
          ["Starter", "412", "12", "4944"],
          ["Team", "238", "29", "6902"],
          ["Business", "61", "79", "4819"],
          ["Enterprise", "9", "420", "3780"],
          ["Total", "720", "", "20445"],
          ["", "", "", ""],
          ["Next month", "", "", "22101"],
        ],
        sheetLocale("en-US"),
        SYSTEM,
      );
    },
  });
  const doc = live.server.file(file.id).doc;
  const sheet = sheetIds(doc)[0] as string;
  const row = rowIds(doc, sheet)[7] as string;
  const col = colIds(doc, sheet)[3] as string;
  live.server.setPeer(file.id, agentClientId("run-1", ADA_ID), {
    user: { kind: "agent", id: ADA_ID },
    mode: "editing",
    sel: { sheet: { sheet, r1: row, c1: col, r2: row, c2: col } },
  });
  return file.id;
}

/** The calls' made-up ids: one ringing for Walter (Atlas calls), one on in Ada's DM that Walter hasn't joined. */
export const CALL_RINGING_ID = "call-ringing";
export const CALL_LIVE_ID = "call-live";
/** A call Walter is in, in #eng: Ada speaking, Atlas thinking, Lodi listening, João beside him. */
export const CALL_STAGE_ID = "call-stage";

/**
 * Calls on (ADR 0297): Atlas calling Walter, a call on in Ada's DM with João in it, the voice time used up and a recap
 * in #eng after a long-named standup with its action items (both posted with no sender), and the voices an agent may
 * take. The made-up workspace's server has no calls, so
 * the world hands the app the calls' answers itself.
 */
const callsWorld: World = {
  signedIn: true,
  state: (state) => {
    team(state);
    state.messages.push({
      id: "m-capped",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: LODI_ID },
      body: "Voice time for this month is used up.",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: ago(9),
      meta: { bodyCode: "call_voice_capped", bodyParams: { date: "2027-01-01" } },
    });
    state.messages.push({
      id: "m-recap",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: LODI_ID },
      body: "Standup is over. Here's the recap.",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: ago(3),
      meta: {
        bodyCode: "call_recap",
        bodyParams: { name: "Standup" },
        callRecap: {
          v: 1,
          callId: "call-standup",
          title: "Standup with the infrastructure and mobile teams",
          startedAt: ago(17),
          endedAt: ago(3),
          durationMs: 14 * 60_000,
          participants: [
            { kind: "person", id: "u-walter", name: "Walter" },
            { kind: "agent", id: ADA_ID, name: "Ada" },
            { kind: "agent", id: ATLAS_ID, name: "Atlas" },
            { kind: "person", id: "u-joao", name: "João" },
          ],
          actionItems: [
            {
              id: "i1",
              text: "Watch login errors for an hour",
              owner: { kind: "agent", id: ADA_ID },
              due: null,
              taskNumber: null,
            },
            {
              id: "i2",
              text: "Retry the deploy after the fix and post what the migration step logged",
              owner: { kind: "agent", id: ATLAS_ID },
              due: "Friday",
              taskNumber: 129,
            },
            {
              id: "i3",
              text: "Pair on the empty cart bug",
              owner: { kind: "person", id: "u-walter" },
              due: null,
              taskNumber: null,
            },
            { id: "i4", text: "Write the release note", owner: null, due: null, taskNumber: null },
          ],
          decisions: ["Release on Friday"],
          sections: [
            { title: "Deploy", text: "Build 2291 failed at step 3. Atlas retries after the login fix.", atMs: 60_000 },
          ],
          words: 820,
          state: "posted",
        },
      },
    });
    return state;
  },
  prepare: (api) => {
    teamApi(api);
    const view = (id: string, channelId: string, participants: unknown[]) => ({
      id,
      channelId,
      kind: "dm",
      state: "live",
      startedAt: ago(2),
      endedAt: null,
      endReason: null,
      participants,
    });
    const ringing = view(CALL_RINGING_ID, `dm-${ATLAS_ID}`, [
      { kind: "agent", id: ATLAS_ID, state: "in", voice: "on" },
      { kind: "person", id: "u-walter", state: "ringing", voice: null },
    ]);
    // João's device told the server his microphone is off and he shares his screen: the strip's faces show it.
    const live = view(CALL_LIVE_ID, DM_ADA_ID, [
      { kind: "person", id: "u-joao", state: "in", voice: null, micOn: false, cameraOn: false, screenOn: true },
      { kind: "agent", id: ADA_ID, state: "in", voice: "on" },
    ]);
    const voices = [
      { id: "v1", word: "warm" },
      { id: "v2", word: "clear" },
      { id: "v3", word: "calm" },
      { id: "v4", word: "warm" },
      { id: "v5", word: "lively" },
    ];
    const nothing = async () => undefined;
    Object.assign(api, {
      calls: {
        available: async () => ({ available: true }),
        live: async () => [live],
        // Ada and João in her DM's call: a DM is never named, so their lines say "In a call".
        presence: async () => [
          { kind: "person", id: "u-joao", channelId: null },
          { kind: "agent", id: ADA_ID, channelId: null },
        ],
        get: async (_orgId: string, callId: string) => (callId === CALL_RINGING_ID ? ringing : live),
        start: async () => ({ call: live, join: { url: "", token: "", expiresAt: ago(-10) } }),
        token: async () => ({ url: "", token: "", expiresAt: ago(-10) }),
        leave: nothing,
        decline: nothing,
        activity: nothing,
        media: nothing,
        addAgent: async () => live,
        removeAgent: nothing,
        transcript: async () => ({ items: [] }),
        makeTasks: nothing,
        voices: async () => voices,
        previewUrl: () => "",
        setAgentVoice: nothing,
      },
    });
  },
};

/**
 * The calls' world with its recap card in another state, the items not written yet. A card writing ends now (the
 * clock's): one writing long after its call reads as failed.
 */
const recapAs = (state: "writing" | "failed"): World => ({
  ...callsWorld,
  state: (st) => {
    const s = callsWorld.state?.(st) ?? st;
    const card = s.messages.find((m) => m.id === "m-recap")?.meta?.callRecap as Record<string, unknown> | undefined;
    const endedAt = state === "writing" ? new Date().toISOString() : ago(3);
    if (card) Object.assign(card, { state, endedAt, actionItems: [], decisions: [], sections: [] });
    return s;
  },
});

/**
 * A call's recording card in #eng after the standup's recap (R6-1): saving, saved and playable (the made-up workspace
 * has no video bytes, so the video shows as its file), or failed with its cause.
 */
const recordingAs = (state: "processing" | "ready" | "failed"): World => ({
  ...callsWorld,
  state: (st) => {
    const s = callsWorld.state?.(st) ?? st;
    s.messages.push({
      id: `m-recording-${state}`,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: LODI_ID },
      body: "Call recording",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: ago(2),
      meta: {
        bodyCode: "call_recording",
        bodyParams: { name: "Walter" },
        callRecording: {
          v: 1,
          recordingId: "rec-standup",
          callId: "call-standup",
          title: "Standup with the infrastructure and mobile teams",
          by: { kind: "person", id: "u-walter", name: "Walter" },
          startedAt: ago(16),
          endedAt: ago(3),
          durationMs: 13 * 60_000,
          state,
          artifactId: state === "ready" ? "a-recording" : null,
          size: state === "ready" ? 96 * 1024 * 1024 : null,
          width: state === "ready" ? 1920 : null,
          height: state === "ready" ? 1080 : null,
          reason: state === "failed" ? "upload" : null,
        },
      },
    });
    return s;
  },
});

/** Ada's DM call, recording for two minutes: the strip over the composer shows the red dot. */
const recordingLive: World = {
  ...callsWorld,
  prepare: (api) => {
    callsWorld.prepare?.(api);
    const recording = {
      id: "rec-live",
      startedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
      state: "recording" as const,
    };
    const live = api.calls.live;
    api.calls.live = async (orgId) => (await live(orgId)).map((c) => ({ ...c, recording }));
    const get = api.calls.get;
    api.calls.get = async (orgId, callId) => ({ ...(await get(orgId, callId)), recording });
  },
};

const publishedFile = (expiresAt: string | null): World => ({
  signedIn: true,
  state: team,
  prepare: (api) => {
    teamApi(api);
    api.artifacts.inspectLink = async () => ({
      title: "Meeting notes",
      count: 1,
      snapshot: "reviewed",
      link: {
        id: "review",
        url: "https://example.com/s/JDPd72S0FEKc24oiE9Rf4w",
        viewUrl: "https://example.com/api/public-drive/JDPd72S0FEKc24oiE9Rf4w/view",
        expiresAt,
      },
    });
  },
  made: firstFile,
});

/**
 * Agents at work with a line each (ADR 0084, addendum of 2026-12-13): Ada's own words with the icon she picked, the
 * rest a line picked for their run. Every line leads with our icon, never an emoji: DM pill, members and profile.
 */
const statusWorld: World = {
  signedIn: true,
  state: (state) => {
    team(state);
    const until = new Date(NOW.getTime() + 60 * 60_000).toISOString();
    const lines: Record<string, AgentStatusLine> = {
      [ADA_ID]: {
        by: "self",
        text: "Revisando o PR #12",
        kind: null,
        subject: null,
        emoji: null,
        icon: "gitPull",
        until,
      },
      [ATLAS_ID]: { by: "auto", text: null, kind: "coding", subject: null, emoji: null, until },
      [LODI_ID]: { by: "auto", text: null, kind: "mail", subject: null, emoji: null, until },
    };
    state.agentStatuses = state.agents.map((a) => ({
      agentId: a.id,
      presence: "online" as const,
      working: Boolean(lines[a.id]),
      status: lines[a.id] ?? { by: "auto", text: null, kind: "browsing", subject: null, emoji: null, until },
      activeAt: ago(2),
    }));
  },
  prepare: teamApi,
  made: firstFile,
};

/**
 * Walter's first channel of a new day (`ChannelWelcome` on the composer): his last visit was yesterday morning, and Ada
 * and Atlas wrote in #eng overnight, as the web's day greeting stories have it.
 */
const dayGreetingWorld: World = {
  signedIn: true,
  lastVisit: VISITED_YESTERDAY,
  state: (state) => {
    state.messages.unshift(...OVERNIGHT);
    return state;
  },
};

const approvalThread: World = {
  signedIn: true,
  state: threadApproval,
  made: async (api) => {
    await nameApprovalThread(api);
    return {};
  },
};

export const WORLDS: Record<string, World> = {
  "thread-approval": approvalThread,
  "thread-approvals-in-channel": { ...approvalThread, state: threadApprovalsInChannel },
  "bubble-requests": bubbleRequests,
  "bubble-work": bubbleWork,
  "bubble-files": bubbleFiles,
  "bubble-album": bubbleAlbum,
  "bubble-tall-photo": bubbleTallPhoto,
  notice: {
    signedIn: true,
    notice: notification({
      id: "n-mention",
      kind: "mention",
      actors: [{ type: "agent", id: ADA_ID }],
      source: { channelId: GENERAL_ID, messageId: "m-1" },
      latest: { text: "The report is ready. Can you check the numbers before I share it with the team?" },
      updatedAt: ago(1),
    }),
  },
  "notice-question": {
    signedIn: true,
    locale: "pt-BR",
    notice: notification({
      id: QUESTION_ID,
      kind: "agent_question",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { channelId: GENERAL_ID, messageId: "m-report", questionId: "q-report" },
      latest: {
        text: "Quando devo enviar o relatório?",
        suggestions: ["Enviar agora", "Esperar a equipe conferir os números amanhã de manhã"],
      },
      updatedAt: ago(1),
    }),
  },
  "day-greeting": dayGreetingWorld,
  calls: callsWorld,
  "call-stage": callStageWorld(),
  // Raised hands, the pixel hand: Ada on camera first in line, Atlas with its camera off second, João third.
  "call-hands": callStageWorld({
    speaking: "u:u-walter",
    marks: {
      [`a:${ADA_ID}`]: { hand: 1 },
      [`a:${ATLAS_ID}`]: { hand: 2, camera: false },
      "u:u-joao": { hand: 3 },
    },
  }),
  // The shared office: Ada and Atlas share the channel and work from office rooms; Ada walked over to Atlas's desk.
  "call-office": callStageWorld({
    rooms: { [ADA_ID]: "open", [ATLAS_ID]: "tidy" },
    offices: { [ADA_ID]: ADA_ID, [ATLAS_ID]: ADA_ID },
    speaking: `a:${ATLAS_ID}`,
    faces: (now) => ({
      [`a:${ADA_ID}`]: {
        gaze: null,
        nodAt: 0,
        happyUntil: 0,
        walk: { to: `a:${ATLAS_ID}`, at: now - 6000, back: null },
      },
    }),
  }),
  // Live work (B10): Ada edits the forecast in the call; it takes the stage, following her, the people in a strip.
  "call-work": {
    ...callStageWorld(),
    prepare: (api) => {
      callStageWorld().prepare?.(api);
      // The call's answer waits for the file the fake makes: its id is the fake's own, never shown.
      const file = forecastInCall(api);
      const get = api.calls.get;
      api.calls.get = async (...args) => {
        const made = await file;
        return { ...(await get(...args)), work: made ? { agentId: ADA_ID, fileId: made, kind: "spreadsheet" } : null };
      };
    },
  },
  // Ada with nothing asked of me: her row on the Agents tab says her call, not her request under "Waiting on you".
  "calls-free": {
    ...callsWorld,
    state: (state) => {
      const s = callsWorld.state?.(state) ?? state;
      s.approvals = s.approvals.filter((a) => a.agentId !== ADA_ID);
      return s;
    },
  },
  // The recap's card the moment its call ended (writing), and one its job gave up on: the transcript a tap away.
  "calls-recap-writing": recapAs("writing"),
  "calls-recap-failed": recapAs("failed"),
  // The stage above while the call records for two minutes: the mark beside the call's clock.
  "call-stage-recording": {
    signedIn: true,
    state: (state) => WORLDS["call-stage"]?.state?.(state),
    prepare: (api) => {
      WORLDS["call-stage"]?.prepare?.(api);
      const recording = {
        id: "rec-live",
        startedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
        state: "recording" as const,
      };
      const get = api.calls.get;
      api.calls.get = async (orgId, callId) => ({ ...(await get(orgId, callId)), recording });
    },
  },
  // A recording's card saving, saved and failed; a call recording now (the strip's dot).
  "calls-recording-saving": recordingAs("processing"),
  "calls-recording-ready": recordingAs("ready"),
  "calls-recording-failed": recordingAs("failed"),
  "calls-recording-live": recordingLive,
  "agent-status": statusWorld,
  "group-faces": { signedIn: true, state: (state) => groupFaces(state) },
  grouped: { signedIn: true, state: groupedMessages },
  events: { signedIn: true, state: channelEvents },
  gallery: {
    signedIn: true,
    state: galleryConversation,
    locale: "pt-BR",
    gallery: { pictures: GALLERY, channelId: DM_ADA_ID },
  },
  stopped: { signedIn: true, state: stoppedReplies },
  team: { signedIn: true, state: team, prepare: teamApi, made: firstFile },
  "daily-summary": { signedIn: true, state: dailySummary },
  "package-review": { signedIn: true, ...packageStory(bundle) },
  "package-large": { signedIn: true, ...packageStory(largerStudio) },
  "package-apps": { signedIn: true, ...packageStory(studioApps) },
  "package-installed": { signedIn: true, ...packageStory(installedStudio) },
  "package-plugin": { signedIn: true, ...packageStory(studioVideo) },
  "package-plugin-installed": { signedIn: true, ...packageStory(installedVideo) },
  "published-file": publishedFile("2027-04-05T15:00:00.000Z"),
  "published-until-revoked": publishedFile(null),
  /** Ada reads and writes the Drive: her What she can use says what that gives, behind each area's ⓘ. */
  "drive-access": {
    signedIn: true,
    state: team,
    prepare: (api) => {
      teamApi(api);
      void api.access.set(ORG_ID, ADA_ID, {
        all: false,
        connectors: {},
        scopes: ["context:read", "memory:write", "skills:read", "drive:write"].map((scope) => ({
          connectionId: null,
          scope,
        })),
        tools: { allow: [], deny: [] },
      });
    },
  },
  /** Ada, who always asks, moving two files and a folder to the Drive's trash: the request names them, one tap. */
  "drive-trash": {
    signedIn: true,
    state: (state) => {
      const merge = team(state).approvals.find((a) => a.id === "ap-merge");
      if (merge) {
        state.approvals.push({
          ...merge,
          id: "ap-trash",
          tool: "delete_files",
          scope: "drive:write",
          connector: null,
          connectorAccount: null,
          title: "Move 2 files and the folder Old drafts to the Drive's trash",
          detail: "Q3 draft, Kickoff notes",
          params: {
            artifact_ids: ["0c7d9f4e-1111-4a5b-9c3d-000000000001", "0c7d9f4e-1111-4a5b-9c3d-000000000002"],
            folders: ["Old drafts"],
          },
          why: "João asked to clear out the old drafts.",
        });
      }
      return state;
    },
    prepare: teamApi,
  },
  work: workWorld,
  "wiki-git-setup": {
    ...workWorld,
    locale: "pt-BR",
    state: (state) => {
      const s = work(state);
      s.githubRepos = {
        connected: true,
        truncated: false,
        accounts: [
          {
            host: "github",
            hostLabel: "GitHub",
            login: "acme",
            prefix: "acme",
            type: "Organization",
            repositories: ["handbook", "engineering", "design-system", "product-notes"].map((name) => ({
              name,
              owner: "acme",
              fullName: `acme/${name}`,
              private: true,
              updatedAt: ago(25),
            })),
          },
        ],
        elsewhere: [],
      };
      return s;
    },
  },
  "wiki-git": {
    ...workWorld,
    locale: "pt-BR",
    state: (state) => {
      const s = work(state);
      s.gitSync = {
        id: "f1320e55-d166-4d1e-ae01-7e0ea0bf0862",
        connectionId: "conn-gh",
        host: "github",
        repoPath: "acme/handbook",
        branch: "main",
        directory: "docs/wiki",
        enabled: true,
        intervalMinutes: 5,
        lastSyncedAt: ago(2),
        lastCommit: "c20df235a01f34645",
        lastError: null,
        running: false,
        pendingCount: 0,
        pending: [],
        conflicts: [],
      };
      return s;
    },
  },
  /**
   * #eng with three requests waiting for Walter (Ada's merge, Atlas's deploy, Ada's email): the dock above the composer
   * stacks them, each message keeping a stub that brings its request forward.
   */
  dock: {
    ...workWorld,
    state: (state) => {
      const s = work(state);
      const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
      const post = (id: string, approvalId: string, title: string, agentId: string, minutes: number) => {
        const a = s.approvals.find((x) => x.id === approvalId);
        if (!a) return;
        Object.assign(a, { messageId: id, threadId: null, status: "pending", canDecide: true, createdAt: at(minutes) });
        s.messages.push({
          id,
          channelId: ENG_ID,
          threadId: null,
          author: { type: "agent", id: agentId },
          body: `Approval request: ${title}`,
          mentionedAgentIds: [],
          agentRunId: a.runId,
          meta: { approvalId, bodyCode: "approval_request", bodyParams: { title } },
          createdAt: at(minutes),
        } as (typeof s.messages)[number]);
      };
      post("msg-deploy", "ap-deploy", "Run deploy workflow", ATLAS_ID, 40);
      post("msg-email", EMAIL_APPROVAL_ID, "Send the weekly report to Bento", ADA_ID, 30);
      // On a running clock (a build to film it in), #eng and its requests are as recent as on the frozen one: an
      // approval over a day old no longer waits. Frozen, the shift is nothing.
      const shift = Date.now() - NOW.getTime();
      const moved = (t: string) => new Date(Date.parse(t) + shift).toISOString();
      for (const m of s.messages) if (m.channelId === ENG_ID) m.createdAt = moved(m.createdAt);
      for (const a of s.approvals)
        if (a.channelId === ENG_ID) Object.assign(a, { createdAt: moved(a.createdAt), expiresAt: moved(a.expiresAt) });
      return s;
    },
  },
  member: { ...workWorld, state: member, prepare: memberApi, made: memberMade },
  worst: { ...workWorld, state: worst },
  "worst-de": { ...workWorld, state: worst, locale: "de" },
  forms: { ...workWorld, forms: true },
  "signed-out-steps": { signedIn: false, forms: true },
  live: { signedIn: true, state: team, prepare: teamApi, made: liveMade },
  "live-worst": { signedIn: true, state: (s) => longNames(team(s)), prepare: teamApi, made: liveMade },
  "live-worst-de": {
    signedIn: true,
    state: (s) => longNames(team(s)),
    prepare: teamApi,
    made: liveMade,
    locale: "de",
  },
  /** The team's, its own computer being prepared: installing, about three minutes left. */
  preparing: {
    signedIn: true,
    state: team,
    prepare: (api) => {
      teamApi(api);
      fakeMachinesOf.get(api)?.setSetup({
        mode: "external",
        state: "preparing",
        step: "installing",
        requestedAt: ago(4),
        expectedReadyAt: ago(-3),
        secondsLeft: 180,
        secondsWaited: 240,
        specs: { cpus: 4, memoryGb: 8, diskGb: 80 },
      });
    },
  },
  /** Walter signed in with no workspace yet: the app opens its first run. */
  "no-workspace": {
    signedIn: true,
    samples: false,
    state: (state) => {
      if (state.me) state.me.organizations = [];
      return state;
    },
  },
  /** The team's, where the server answers these lists with an error: each screen says it couldn't load them. */
  failing: {
    signedIn: true,
    state: team,
    prepare: (api) => {
      teamApi(api);
      const refused = async (): Promise<never> => {
        throw new ApiError(500, "internal", "Something went wrong on the server.");
      };
      api.issues.list = refused;
      api.routines.list = refused;
      api.dashboards.list = refused;
      api.wiki.tree = refused;
      api.skills.list = refused;
      api.calendar.range = refused;
      api.memory.listAll = refused;
      api.proposals.list = refused;
      api.orgs.audit = refused;
      api.joinRequests.list = refused;
      api.orgs.planUsage = refused;
      // Usage's Summary reads the overview: without it the "Could not load" shot was the loaded Summary.
      api.orgs.usageOverview = refused;
      api.orgs.personUsage = refused;
      api.notifications.list = refused;
      api.artifacts.page = refused;
      api.code.list = refused;
      api.chat.archived = refused;
      api.agents.team = refused;
      api.agents.teamTemplates = refused;
      api.machines.aiAccounts = refused;
      api.orgs.people = refused;
      api.connectors.catalog = refused;
      api.devices.list = refused;
      api.storage.get = refused;
    },
  },
  offers: { signedIn: true, state: offers, prepare: teamApi },
  views: views(VIEW_TASK_TITLE.long),
  "views-worst": views(VIEW_TASK_TITLE.worst),
  "first-day": {
    signedIn: true,
    samples: false,
    state: (state) => {
      noAgents(state);
      state.usageOverview = (money, period) => ({
        ...fakeUsageOverview(money, period),
        outlook: null,
        tokens: 0,
        kinds: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        ...(money ? { usd: 0, billedUsd: 0 } : {}),
        responses: 0,
        days: [],
        agents: [],
        models: [],
        // No account yet, so nothing to pick or list by account.
        sources: [],
      });
      state.messages = [];
      state.approvals = [];
      state.runs = [];
      state.notifications = [];
      state.proposals = [];
      state.memories = [];
      state.taskManager = { tasks: [], ended: [], activity: {} };
      return state;
    },
  },
  /** Walter's workspace still being set up: named, what it does still to say, no agent yet. */
  "setting-up": {
    signedIn: true,
    samples: false,
    state: (state) => {
      const org = state.me?.organizations[0];
      if (org) {
        org.role = "owner";
        org.onboarding = { step: "context", generalChannelId: GENERAL_ID };
      }
      noAgents(state);
      state.context = "";
      state.teamTemplates = teamTemplates();
      return state;
    },
  },
  /** The work world's, the Studio Mac with no phone plugged in. */
  "no-phone": { ...workWorld, prepare: (api) => workApi(api, false) },
  /**
   * The team's, Walter's Studio Mac offline with work waiting for it (`OUTAGES`). Nothing waits on Walter, so the
   * agents' rows say which computer they wait for (a request to him would take its place).
   */
  outage: {
    signedIn: true,
    state: (state) => {
      team(state);
      state.approvals = [];
      return state;
    },
    prepare: teamApi,
    outages: OUTAGES,
  },
  working: {
    signedIn: true,
    state: (state) => {
      team(state);
      state.activeRuns = {
        [ENG_ID]: [
          {
            runId: "r-live",
            agentId: ADA_ID,
            channelId: ENG_ID,
            threadId: "m-1",
            status: "running",
            triggerMessageId: "m-1",
            startedAt: ago(1),
            createdAt: ago(1),
          },
        ],
      };
      return state;
    },
    prepare: (api) => {
      teamApi(api);
      // The fake has "working now" only beside a task manager; the phone's lists read just this.
      api.working = {
        list: async () => [
          {
            runId: "r-live",
            agentId: ADA_ID,
            channelId: ENG_ID,
            channelKind: "channel",
            channelName: "eng",
            threadId: "m-1",
            status: "running",
            startedAt: ago(1),
            createdAt: ago(1),
            label: "Login 401",
          },
        ],
      };
    },
  },
  /**
   * The notices, seen by Walter as a member: the workspace with no AI yet (Connect), Ada with none in her DM (João's
   * agent, so no way out of his), and a code session whose worktree couldn't be prepared (Try again).
   */
  failures: {
    signedIn: true,
    state: (state) => {
      team(state);
      state.aiStatus = {
        any: false,
        agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const, reason: "no_key" as const })),
      };
      const org = state.me?.organizations[0];
      if (org) org.role = "member";
      const walter = state.members.find((m) => m.userId === "u-walter");
      if (walter) walter.role = "member";
      return state;
    },
    prepare: (api) => {
      teamApi(api);
      const failed: CodeSession = {
        id: FAILED_SESSION_ID,
        channelId: ENG_ID,
        rootId: "m-1",
        title: "Migrate the invoice job",
        repo: "acme/shop",
        branch: `agent/${FAILED_SESSION_ID}`,
        baseBranch: "main",
        baseFrom: null,
        agentId: ADA_ID,
        machineId: null,
        worktree: { state: "failed", error: "The repository could not be cloned.", errorCode: "github_access" },
        local: false,
        pr: null,
        stat: { files: 0, added: 0, removed: 0, at: null },
        plan: null,
        work: "failed",
        createdBy: "u-walter",
        createdAt: ago(120),
        lastAt: ago(5),
      };
      api.code.get = async () => failed;
    },
  },
  limits: limits(false),
  "limits-own": limits(true),
  "signed-out": {
    signedIn: false,
    state: (state) => {
      state.previews = {
        [INVITED_BENTO]: {
          orgName: "Acme",
          email: "bento@example.com",
          role: "member",
          kind: "email",
          invitedBy: "Walter",
        },
      };
      return state;
    },
  },
  /** Signed out, where the server answers any address as an account that signs in with a password. */
  "signed-out-account": {
    signedIn: false,
    state: (state) => {
      state.signInOptions = { account: true, password: true, providers: ["github"], canSignUp: false };
      return state;
    },
  },
};
