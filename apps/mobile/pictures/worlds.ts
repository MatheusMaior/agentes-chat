import type { ApiClient, Approval, DriveFolder } from "@agenteschat/client";
import { ADA_ID, ATLAS_ID, ENG_ID, type FakeState, NOW, ORG_ID, seedDm } from "../../web/test/fake-api";
import { notification } from "../../web/test/fakes/notifications";

/**
 * The made-up workspace the timing build opens in, on the web tests' fake server seeded in English, as the web's screen
 * stories have it (`apps/web/stories/app.tsx`). Names only from that seed (Acme, Walter, João, Ada, Atlas) and addresses
 * at example.com.
 */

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
export const NORTH_ID = "00000000-0000-4000-8000-000000000002";
/** Northwind's one channel, which Acme doesn't have. */
export const LAUNCH_ID = "00000000-0000-4000-8000-0000000000c9";
const QUESTION_ID = "n-question";
const REPORTS_FOLDER_ID = "folder-reports";
const EMPTY_FOLDER_ID = "folder-empty";
/** Stands for the first sample file, whose id the fake makes up as it seeds. */
const FIRST_FILE_ID = "file-first";

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** The timing walk's other destination. A recent DM has a last message to prefetch, a live agent in the
 * header and a full viewport of text to lay out. The channel walk keeps its fixtures. */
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

/** A file whose bytes are local, so holding, exporting and cancelling work with no real server or account. */
export async function demoAttachment(api: ApiClient) {
  const doc = await api.artifacts.create(ORG_ID, {
    title: "Meeting notes",
    channelId: ENG_ID,
    content: { kind: "document", markdown: "# Meeting notes\n\nReview the weekly report and update the cover." },
  });
  await api.chat.post(ORG_ID, ENG_ID, { body: "Notes from our last meeting.", attachments: [doc.id] });
}

export function team(state: FakeState) {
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
export const firstFile = async (api: ApiClient) => ({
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

/** A second workspace, with a channel of its own and the first one's people: what is only in one is told apart. */
export function northwind(state: FakeState, api: ApiClient) {
  const [acme] = state.me?.organizations ?? [];
  if (acme) state.me?.organizations.push({ ...acme, id: NORTH_ID, name: "Northwind" });
  const { chat, dms } = api;
  const channelsOf = chat.channels.bind(chat);
  const dmsOf = dms.list.bind(dms);
  chat.channels = async (orgId, ...rest) => {
    const all = await channelsOf(orgId, ...rest);
    const [first] = all;
    return orgId === NORTH_ID && first ? [{ ...first, id: LAUNCH_ID, name: "launch", topic: "" }] : all;
  };
  dms.list = async (orgId, ...rest) => (orgId === NORTH_ID ? [] : dmsOf(orgId, ...rest));
}

/** The team's api: the Drive's folders, and #eng's thread kept as the server keeps one a reply opened. */
export function teamApi(api: ApiClient) {
  drive(api);
  void (
    api.threads as ApiClient["threads"] & { openByReply(o: string, t: string, at: string): Promise<void> }
  ).openByReply(ORG_ID, "m-1", ago(50));
}
