import type { Agent, Message, WorkView } from "@agenteschat/client";
import { PREVIEW_AGENT_ROW, PREVIEW_CHANNEL, PREVIEW_ME } from "./approval-states";

/**
 * Measuring builds only (`app/preview/kit/thread`): a thread of a channel where an agent answers at length and hands
 * part of the work to another agent, on stand-in agents, words and addresses. Its bar has the thread's long first words
 * as its title. A completed background job sits between the request and the report. The report ends with a live
 * hand-off to another agent.
 */

/** The agent that handed the work over. */
export const PREVIEW_HELPER = "preview-agent-helper";
const ROOT = "preview-thread-root";

export const PREVIEW_HELPER_ROW: Agent = {
  ...PREVIEW_AGENT_ROW,
  id: PREVIEW_HELPER,
  name: "Teo",
  handle: "teo",
  role: "Rotinas",
  appearance: { color: "blue", eyes: "round" },
};

/** So many minutes before the screen opened. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The thread's title: its first message's words, long enough to reach the bar's buttons on any phone. */
export const PREVIEW_THREAD_TITLE =
  "Fechei o relatório de vendas da semana com os gráficos novos e os números por região";

/** The channel the thread is in, under its title. */
export const PREVIEW_THREAD_CHANNEL = "geral";

const ANSWER = [
  "Fechei o relatório de vendas da semana, Ana. Os números por região batem com a planilha do financeiro, e os três " +
    "gráficos novos estão na pasta do time, em exemplo.com/relatorios/semana-49/, com a versão em PDF ao lado. Abri " +
    "cada um agora há pouco para conferir as legendas.",
  "A comparação com o mês passado ainda usa a meta antiga, de antes da revisão de novembro. O painel que o Teo montou " +
    "lê essa meta direto da planilha velha, então pedi para ele trocar a fonte do painel e refazer o gráfico do topo.",
].join("\n\n");

/** The person's question, the thread's root. */
export const PREVIEW_THREAD_QUESTION: Message = {
  id: ROOT,
  channelId: PREVIEW_CHANNEL,
  threadId: null,
  author: { type: "person", id: PREVIEW_ME },
  body: "@ada fecha o relatório de vendas da semana com os gráficos novos",
  mentionedAgentIds: [PREVIEW_AGENT_ROW.id],
  agentRunId: null,
  createdAt: ago(52),
};

/** The agent's answer in the thread: two paragraphs, an address among the words. */
export const PREVIEW_THREAD_ANSWER: Message = {
  id: "preview-thread-answer",
  channelId: PREVIEW_CHANNEL,
  threadId: ROOT,
  author: { type: "agent", id: PREVIEW_AGENT_ROW.id },
  body: ANSWER,
  mentionedAgentIds: [],
  agentRunId: "preview-run",
  createdAt: ago(50),
};

/** Both jobs belong to this thread. The first finished one minute after the agent started it. */
const threadJob = {
  channelId: PREVIEW_CHANNEL,
  threadId: null,
  homeThreadId: ROOT,
  nextUpdateAt: null,
  lastUpdate: null,
  plan: [],
  issue: null,
  queuePosition: null,
  pausedUntil: null,
  canceledByUserId: null,
  errorCode: null,
};

export const PREVIEW_THREAD_BACKGROUND: Message = {
  ...PREVIEW_THREAD_ANSWER,
  id: "preview-thread-background",
  body: "Vou conferir os números e te aviso aqui.",
  createdAt: ago(51),
  longWork: {
    ...threadJob,
    id: "preview-background",
    agentId: PREVIEW_AGENT_ROW.id,
    title: "Conferir os números da semana",
    status: "done",
    state: null,
    how: "agent",
    anchorMessageId: "preview-thread-background",
    runId: "preview-run",
    requestedByUserId: PREVIEW_ME,
    startedAt: ago(51),
    finishedAt: PREVIEW_THREAD_ANSWER.createdAt,
    resultMessageId: PREVIEW_THREAD_ANSWER.id,
  },
};

/** What the agent handed over in that answer: the other agent at it now. */
export const PREVIEW_THREAD_HANDED: WorkView = {
  ...threadJob,
  id: "preview-work",
  agentId: PREVIEW_HELPER,
  title: "O painel de vendas ainda lê a meta da planilha antiga: troque a fonte e refaça o gráfico do topo",
  status: "live",
  state: "working",
  how: "handed",
  anchorMessageId: PREVIEW_THREAD_ANSWER.id,
  runId: "preview-helper-run",
  requestedByUserId: null,
  startedAt: ago(49),
  finishedAt: null,
  resultMessageId: null,
  handedBy: { agentId: PREVIEW_AGENT_ROW.id, consultationId: "preview-talk" },
  askerRunId: "preview-run",
};
