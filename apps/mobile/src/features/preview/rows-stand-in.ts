import {
  type Agent,
  type AppNotification,
  keys,
  type ManagedTask,
  type Me,
  type Member,
  type PlanUsage,
  type RecentPlace,
} from "@agenteschat/client";
import type { TeamWeekRow } from "@agenteschat/client/lib/team-week";
import { QueryClient } from "@tanstack/react-query";
import { PREVIEW_ORG_ID } from "@/providers/org";
import type { ConversationRow } from "../chats/logic";
import type { RowFacts } from "../chats/rowFacts";

/**
 * Measuring builds only (`app/preview/kit/rows`): the rows the app draws beside a face, with one to four lines of
 * words: the places I was (the search's empty state), Chats' rows and the Inbox's, a task's screen, on stand-in agents,
 * people and conversations. Stand-in names and words only.
 */

const ME = "preview-me";
const BIA = "preview-person";
/** Someone from outside the workspace, on the members' list. */
export const PREVIEW_GUEST = "preview-person-guest";
const LEO = "preview-agent-leo";
const ATLAS = "preview-agent-atlas";
const NINA = "preview-agent-nina";
const JOINED = "2026-01-05T12:00:00.000Z";

/** So many minutes before the walk began. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const ME_ROW: Me = {
  user: { id: ME, name: "Ana", email: "ana@example.com", image: null },
  organizations: [],
};

const member = (userId: string, name: string): Member => ({
  userId,
  name,
  email: `${name.toLowerCase()}@example.com`,
  image: null,
  role: userId === ME ? "owner" : "member",
  joinedAt: JOINED,
  handle: name.toLowerCase(),
  timezone: "America/Sao_Paulo",
});

const agent = (id: string, name: string, role: string, color: string): Agent => ({
  id,
  name,
  handle: name.toLowerCase(),
  role,
  instructions: "",
  model: "m",
  ownerUserId: ME,
  hasCredential: true,
  createdAt: JOINED,
  owns: true,
  canManage: true,
  canEdit: true,
  appearance: { color, eyes: "round" },
});

const AGENTS: Agent[] = [
  agent(LEO, "Leo", "Finanças da casa", "green"),
  agent(ATLAS, "Atlas", "Analista de vendas", "violet"),
  agent(NINA, "Nina", "Conteúdo", "sky"),
];

/** A place's fields that most places leave empty. */
const PLACE = {
  threadId: null,
  title: null,
  channelName: null,
  with: null,
  issueNumber: null,
  artifactId: null,
  codeSessionId: null,
  lastMessage: null,
  unread: false,
} as const;

/**
 * "Where you were": a DM whose last line is the agent's (three lines: its name, where and what I did, the line), a
 * thread someone wrote in after me (three, bold), a channel with no line (two) and a task whose last line is mine.
 */
export const PREVIEW_PLACES: RecentPlace[] = [
  {
    ...PLACE,
    kind: "dm",
    channelId: "preview-dm-leo",
    with: { type: "agent", id: LEO, name: "Leo" },
    at: ago(34),
    did: "wrote",
    lastMessage: {
      author: { type: "agent", id: LEO },
      excerpt: "Seis pacotes pra três pessoas dá 2 pra cada um, sem sobrar nenhum.",
      meta: null,
      mediaKind: null,
      createdAt: ago(33),
      mine: false,
    },
  },
  {
    ...PLACE,
    kind: "thread",
    channelId: "preview-sales",
    threadId: "preview-thread",
    title: "Relatório de vendas de novembro",
    channelName: "vendas",
    at: ago(140),
    did: "read",
    lastMessage: {
      author: { type: "person", id: BIA },
      excerpt: "Fechei a planilha com os números da semana.",
      meta: null,
      mediaKind: null,
      createdAt: ago(90),
      mine: false,
    },
    unread: true,
  },
  { ...PLACE, kind: "channel", channelId: "preview-product", title: "produto", at: ago(26 * 60), did: "read" },
  {
    ...PLACE,
    kind: "task",
    channelId: "preview-task",
    title: "Revisar o contrato do fornecedor",
    issueNumber: 42,
    at: ago(50 * 60),
    did: "wrote",
    lastMessage: {
      author: { type: "person", id: ME },
      excerpt: "Mandei os comentários na cláusula de multa.",
      meta: null,
      mediaKind: null,
      createdAt: ago(50 * 60),
      mine: true,
    },
  },
];

/** A conversation's row and what it says, as Chats works them out. */
export interface PreviewChat {
  row: ConversationRow;
  facts: RowFacts;
  /** Not opened yet on this phone: the dot. */
  fresh?: boolean;
}

/** What a row says that most rows leave out. */
const FACTS = {
  face: "idle",
  working: [],
  place: null,
  role: null,
  presence: null,
  status: null,
  badge: 0,
  mention: false,
} as const;

const last = (lead: string, text: string) => ({ kind: "last", lead, text }) as const;

/**
 * Chats: two DMs (an agent's, a person's with two unread), a channel not opened yet (the dot), one with words left in
 * its field and one whose last message waits for the connection (a group's picture of two, three and four, one of them
 * at work), a thread and a mission that waits on me, each with where it lives over its line (three lines).
 */
export const PREVIEW_CHATS: PreviewChat[] = [
  {
    row: {
      kind: "dm",
      key: "dm:leo",
      channelId: "preview-dm-leo",
      with: { type: "agent", id: LEO, name: "Leo", handle: "leo" },
      last: null,
      at: ago(34),
      unread: 0,
      working: false,
    },
    facts: {
      ...FACTS,
      role: "Finanças da casa",
      line: last("", "Seis pacotes pra três pessoas dá 2 pra cada um."),
      label: "Seis pacotes pra três pessoas dá 2 pra cada um.",
      time: "9:41",
    },
  },
  {
    row: {
      kind: "dm",
      key: "dm:bia",
      channelId: "preview-dm-bia",
      with: { type: "person", id: BIA, name: "Bia", handle: "bia" },
      last: null,
      at: ago(60),
      unread: 2,
      working: false,
    },
    facts: {
      ...FACTS,
      line: last("", "Pode ser amanhã às 10h? Aí eu levo os números."),
      label: "Pode ser amanhã às 10h? Aí eu levo os números.",
      badge: 2,
      time: "9:12",
    },
  },
  {
    row: {
      kind: "channel",
      key: "channel:sales",
      channelId: "preview-sales",
      name: "vendas",
      topic: "",
      groupId: null,
      last: null,
      at: ago(26 * 60),
      unread: 0,
      mentions: 0,
      face: { agentIds: [ATLAS], personIds: [BIA], count: 4 },
    },
    facts: {
      ...FACTS,
      line: last("Atlas", "Subi o relatório da semana no Drive."),
      label: "Atlas: Subi o relatório da semana no Drive.",
      time: "Ontem",
    },
    fresh: true,
  },
  {
    row: {
      kind: "channel",
      key: "channel:support",
      channelId: "preview-support",
      name: "atendimento",
      topic: "",
      groupId: null,
      last: null,
      at: ago(40),
      unread: 0,
      mentions: 0,
      face: { agentIds: [NINA, LEO], personIds: [BIA], count: 3 },
    },
    facts: {
      ...FACTS,
      working: [NINA],
      line: { kind: "draft", lead: "Rascunho:", text: "Amanhã eu respondo quem ficou sem resposta" },
      label: "Rascunho: Amanhã eu respondo quem ficou sem resposta",
      time: "9:20",
    },
  },
  {
    row: {
      kind: "channel",
      key: "channel:launch",
      channelId: "preview-launch",
      name: "lançamento",
      topic: "",
      groupId: null,
      last: null,
      at: ago(44),
      unread: 3,
      mentions: 1,
      face: { agentIds: [LEO, ATLAS, NINA], personIds: [BIA], count: 6 },
    },
    facts: {
      ...FACTS,
      line: { kind: "unsent", text: "Fechado, publico às 14h" },
      label: "Fechado, publico às 14h. Sai quando a conexão voltar",
      badge: 1,
      mention: true,
      time: "9:16",
    },
  },
  {
    row: {
      kind: "thread",
      key: "thread:report",
      channelId: "preview-sales",
      threadId: "preview-thread",
      title: "Relatório de vendas de novembro",
      channelName: "vendas",
      channelKind: "channel",
      dmWith: null,
      closed: false,
      working: false,
      needsYou: false,
      wait: null,
      since: null,
      worker: null,
      laterAt: null,
      face: { type: "person", id: BIA },
      last: null,
      at: ago(90),
      unread: 0,
      mission: null,
    },
    facts: {
      ...FACTS,
      place: "Thread · #vendas",
      line: last("Bia", "Fechei a planilha com os números da semana."),
      label: "Bia: Fechei a planilha com os números da semana.",
      time: "8:30",
    },
  },
  {
    row: {
      kind: "mission",
      key: "mission:launch",
      channelId: "preview-product",
      threadId: "preview-mission",
      title: "Lançar a página de preços",
      channelName: "produto",
      channelKind: "channel",
      dmWith: null,
      closed: false,
      working: false,
      needsYou: true,
      wait: null,
      since: null,
      worker: null,
      laterAt: null,
      face: { type: "agent", id: ATLAS },
      last: null,
      at: ago(20),
      unread: 0,
      mission: { id: "preview-mission", agentId: ATLAS, status: "active", planDone: 4, planTotal: 9, waitingYou: 1 },
    },
    facts: {
      ...FACTS,
      place: "Missão · #produto",
      line: { kind: "wait", lead: "Espera seu ok:", text: "Publicar a página de preços" },
      label: "Espera seu ok: Publicar a página de preços",
      badge: 1,
      time: "9:50",
    },
  },
];

/** What an inbox item leaves out most of the time. */
const ITEM = {
  waiting: false,
  count: 1,
  readAt: null,
  doneAt: null,
  snoozedUntil: null,
} as const;

/**
 * The inbox: what the right hand found (one line), a DM (two), a mention whose words take two lines (three), a reply by
 * two (their faces stacked) and the workspace's restriction, its whole line under it (four and more).
 */
export const PREVIEW_INBOX: AppNotification[] = [
  {
    ...ITEM,
    id: "preview-n-watch",
    kind: "team_watch",
    actors: [{ type: "agent", id: NINA }],
    source: {},
    latest: { reason: "budget_low", names: ["Atlas"], text: "O orçamento de Atlas está quase no fim." },
    createdAt: ago(5),
    updatedAt: ago(5),
  },
  {
    ...ITEM,
    id: "preview-n-dm",
    kind: "dm",
    actors: [{ type: "agent", id: LEO }],
    source: { channelId: "preview-dm-leo" },
    latest: { text: "Pronto, já mandei a lista pra você." },
    createdAt: ago(12),
    updatedAt: ago(12),
  },
  {
    ...ITEM,
    id: "preview-n-mention",
    kind: "mention",
    actors: [{ type: "user", id: BIA }],
    source: { channelId: "preview-sales", label: "vendas" },
    latest: {
      text: "Você consegue revisar os números de novembro antes da reunião de amanhã? Falta só a parte das devoluções.",
    },
    createdAt: ago(40),
    updatedAt: ago(40),
  },
  {
    ...ITEM,
    id: "preview-n-reply",
    kind: "thread_reply",
    count: 2,
    actors: [
      { type: "agent", id: ATLAS },
      { type: "user", id: BIA },
    ],
    source: { channelId: "preview-sales", threadId: "preview-thread", label: "Relatório de vendas de novembro" },
    latest: { text: "Fechei a planilha com os números da semana e deixei os comentários na aba de resumo." },
    readAt: ago(30),
    createdAt: ago(80),
    updatedAt: ago(80),
  },
  {
    ...ITEM,
    id: "preview-n-standing",
    kind: "org_standing",
    actors: [],
    source: {},
    latest: { statusTo: "hold", cloud: true, text: "review" },
    createdAt: ago(100),
    updatedAt: ago(100),
  },
];

/** What a task's row leaves out most of the time. */
const TASK: Omit<ManagedTask, "runId" | "agentId" | "status" | "startedAt" | "createdAt"> = {
  channelId: "preview-sales",
  channelKind: "channel",
  channelName: "vendas",
  threadId: null,
  label: null,
  background: false,
  routine: null,
  plan: null,
  requester: null,
  brain: "model",
  machine: null,
  now: null,
  steps: 6,
  pendingMessageIds: [],
  canStop: true,
  line: null,
  work: null,
};

/** A wait's fields that most waits leave empty. */
const WAIT: Omit<NonNullable<ManagedTask["wait"]>, "code"> = {
  key: null,
  plan: null,
  model: null,
  scope: null,
  percent: null,
  window: null,
  resetsAt: null,
  canContinue: false,
};

/**
 * A task's screen, its agent's row (`WhoRow`): at work (its name over how it stands: two lines), waiting on its
 * computer (what comes next under it: three) and paused near its plan's limit (the state wrapping: four).
 */
export const PREVIEW_TASKS: ManagedTask[] = [
  { ...TASK, runId: "preview-run-working", agentId: LEO, status: "running", startedAt: ago(6), createdAt: ago(6) },
  {
    ...TASK,
    runId: "preview-run-computer",
    agentId: NINA,
    status: "waiting_input",
    startedAt: ago(20),
    createdAt: ago(20),
    held: "computer_offline",
    wait: { ...WAIT, code: "machine_signed_out", since: ago(12) },
  },
  {
    ...TASK,
    runId: "preview-run-paused",
    agentId: ATLAS,
    status: "waiting_input",
    startedAt: ago(45),
    createdAt: ago(45),
    held: "plan",
    wait: {
      ...WAIT,
      code: "usage_pause",
      key: "preview-plan",
      percent: 95,
      window: "seven_day",
      resetsAt: ago(-26 * 60),
      since: ago(30),
    },
  },
];

/** A task's steps (`StepRow`): one line, a long one that wraps, one waiting on you, the one it runs now. */
export const PREVIEW_STEPS = [
  { key: "read", state: "done", held: false, label: "Leu as mensagens de #vendas", time: "9:12" },
  {
    key: "search",
    state: "done",
    held: false,
    label: "Buscou os preços da concorrência para o relatório de novembro e salvou a tabela nos arquivos do canal",
    time: "9:14",
  },
  {
    key: "mail",
    state: "stop",
    held: true,
    label: "Quer mandar um e-mail para o time de vendas com o resumo da semana",
    time: "9:20",
  },
  { key: "chart", state: "run", held: false, label: "Montando o gráfico", time: "agora" },
] as const;

/**
 * An order of AI accounts (`ReorderList`, as the AI accounts' order draws it): one with only its name (one line), one
 * with its plan and owner (two), one with what holds it under them (three).
 */
export const PREVIEW_ACCOUNTS = [
  { id: "work", place: 1, label: "Trabalho", sub: "", state: "" },
  { id: "home", place: 2, label: "Pessoal", sub: "Plano Max · da Bia", state: "" },
  { id: "team", place: 3, label: "Time", sub: "Plano Pro · do Leo", state: "Semana em 88%" },
] as const;

/** How much of its plan an account used, under its row's button (`AccountsTab`). */
export const PREVIEW_USAGE: PlanUsage = {
  windows: [
    { kind: "five_hour", usedPercent: 24, resetsAt: ago(-95) },
    { kind: "seven_day", usedPercent: 62, resetsAt: ago(-60 * 24 * 3) },
  ],
  source: "turn",
  at: ago(2),
};

/**
 * The week card's places (`PlaceRow`): an agent's approvals, its title over a line that wraps (three lines beside the
 * face), and questions nobody answered, led by the kind's icon, whose title wraps (three lines too).
 */
export const PREVIEW_PLACE_ROWS: { row: TeamWeekRow; title: string; line: string }[] = [
  {
    row: { id: "preview-week-approvals", kind: "approvals", agentId: ATLAS, approvalIds: ["a"], since: ago(60 * 26) },
    title: "Atlas espera 3 aprovações",
    line: "A mais antiga é de ontem às 9:40: publicar o relatório de vendas no canal da diretoria",
  },
  {
    row: { id: "preview-week-unanswered", kind: "unanswered", channelId: "preview-sales", count: 4 },
    title: "4 perguntas sem resposta em #vendas desde segunda-feira de manhã",
    line: "Ninguém respondeu ainda",
  },
];

/** A setup card's asks (`SetupAsks`): one long enough to wrap, one short. */
export const PREVIEW_ASKS = [
  "Monte o resumo das vendas da semana com os números de cada vendedor e mande no canal",
  "Revise o contrato do fornecedor",
];

/** A cache of the screen's own, holding the person, the workspace's people, agents and places, never read again. */
export function rowsStandInCache(): QueryClient {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false } },
  });
  cache.setQueryData(keys.me, ME_ROW);
  cache.setQueryData(keys.members(PREVIEW_ORG_ID), [
    member(ME, "Ana"),
    member(BIA, "Bia"),
    member(PREVIEW_GUEST, "Caio"),
  ]);
  cache.setQueryData(keys.agents(PREVIEW_ORG_ID), AGENTS);
  cache.setQueryData(keys.formerAgents(PREVIEW_ORG_ID), []);
  cache.setQueryData(keys.recents(PREVIEW_ORG_ID), PREVIEW_PLACES);
  return cache;
}
