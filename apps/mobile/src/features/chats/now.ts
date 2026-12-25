import type { WorkItem } from "../agents/logic";
import type { ConversationRow } from "./logic";
import type { WaitingItem, WaitingKind } from "./waiting";

/**
 * What a conversation's row says in place of its last message, from what the app already loads (who is working, what
 * waits on you, which computers are offline). Pure.
 */

/** Something there waits on you, or its agent is at work or waits for its offline computer. */
export type RowState =
  | { kind: "waiting"; wait: WaitingKind; title: string; agentId: string | null }
  | { kind: "working"; work: WorkItem }
  | { kind: "computer"; computer: string }
  | null;

type Waits = Pick<WaitingItem, "agentId" | "kind" | "title" | "channelId" | "threadId">;
type WaitState = Extract<RowState, { kind: "waiting" }>;

/**
 * Reads what each row says. What waits on you is said on the row of the conversation it is in (a channel's, a DM's, a
 * thread's), once: an agent's DM says it only for a request made there, or for one whose conversation has no row here
 * (`listed`: a task's, a file's, a channel you left), so the same request never shows on two rows. Waiting on you wins,
 * then an agent waiting for its offline computer, then what it is on: the item in this conversation first, else its
 * first anywhere (missions come first in `workingNow`).
 *
 * Built once when any of it changes, so reading a row never scans the workspace, and a row's state is the same object
 * while nothing in it changed.
 */
export function indexRowStates({
  work,
  waiting,
  offline,
  listed,
}: {
  work: readonly WorkItem[];
  waiting: readonly Waits[];
  /** Agents waiting for an offline computer (`waitingComputerByAgent`): "Esperando o MacBook Air", never working. */
  offline?: ReadonlyMap<string, { name: string }> | undefined;
  /** The conversations with a row of their own in the list. */
  listed: ReadonlySet<string>;
}) {
  const inChannel = new Map<string, WaitState>();
  const inThread = new Map<string, WaitState>();
  const ofAgent = new Map<string, { channelId: string | null; state: WaitState }[]>();
  for (const { agentId, channelId, threadId, kind, title } of waiting) {
    const state: WaitState = { kind: "waiting", wait: kind, title, agentId };
    if (channelId && !inChannel.has(channelId)) inChannel.set(channelId, state);
    // A mission's thread is the mission's own row: it says how far the mission is, not its name again.
    if (threadId && kind !== "mission" && !inThread.has(threadId)) inThread.set(threadId, state);
    if (agentId === null) continue;
    const own = ofAgent.get(agentId);
    if (own) own.push({ channelId, state });
    else ofAgent.set(agentId, [{ channelId, state }]);
  }

  const first = new Map<string, RowState>();
  const channels = new Map<string, Map<string, RowState>>();
  if (offline)
    for (const [agentId, computer] of offline) first.set(agentId, { kind: "computer", computer: computer.name });
  for (const item of work) {
    const { agentId, channelId } = item;
    const fallback = first.get(agentId);
    // The first item already answers for its own channel and every channel without work.
    // Only agents active in several conversations need a second index.
    if (!fallback) {
      first.set(agentId, { kind: "working", work: item });
      continue;
    }
    if (fallback.kind !== "working" || fallback.work.channelId === channelId) continue;
    let here = channels.get(agentId);
    if (!here) {
      here = new Map();
      channels.set(agentId, here);
    }
    if (!here.has(channelId)) here.set(channelId, { kind: "working", work: item });
  }

  const ofDm = (agentId: string, channelId: string): RowState => {
    const wait = ofAgent
      .get(agentId)
      ?.find((w) => w.channelId === null || w.channelId === channelId || !listed.has(w.channelId));
    return wait?.state ?? channels.get(agentId)?.get(channelId) ?? first.get(agentId) ?? null;
  };
  return (row: Readable): RowState | undefined => {
    if (row.kind === "channel") return inChannel.get(row.channelId);
    if (row.kind === "dm")
      return row.with.type === "agent" ? ofDm(row.with.id, row.channelId) : inChannel.get(row.channelId);
    return inThread.get(row.threadId);
  };
}

/** What of a row says whose state it reads. */
type Readable =
  | { kind: "channel"; channelId: string }
  | { kind: "dm"; channelId: string; with: { type: "agent" | "person"; id: string } }
  | { kind: "thread" | "mission"; threadId: string };

/** The conversations the list has a row for: its channels and its DMs. */
export const listedIn = (rows: readonly ConversationRow[]) =>
  rows.flatMap((r) => (r.kind === "channel" || r.kind === "dm" ? [r.channelId] : []));
