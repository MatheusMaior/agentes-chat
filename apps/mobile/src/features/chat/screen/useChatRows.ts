import {
  codeSessionOf,
  codingAcknowledged,
  codingProgressText,
  fileConversationOf,
  keys,
  type Message,
  type ReceiptsState,
  type RunConsultation,
  sessionApp,
  useApi,
  useConsultations,
  useSteerState,
} from "@agenteschat/client";
import { conversationWaits } from "@agenteschat/client/lib/computer-queue";
import {
  consultBlocksNearEnd,
  consultsForLine,
  groupsByRun,
  placeConsults,
} from "@agenteschat/client/lib/consult-group";
import { consultationsOf } from "@agenteschat/client/lib/consultations";
import { handedTasksOf, linedTasksOf, taskConversationOf } from "@agenteschat/client/lib/issues";
import { handedReportsShown, receiptBesideWork, workFailuresShown } from "@agenteschat/client/lib/long-work";
import { supersededBrainNotices } from "@agenteschat/client/lib/machine-outages";
import { talkFolds } from "@agenteschat/client/lib/talk-line";
import { stopsMovedOn } from "@agenteschat/client/lib/work";
import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { useTranslation } from "react-i18next";
import { codingRequest } from "../../coding/logic";
import { markRowId, receiptMessageId } from "../agent-receipts";
import { buildRows, inTimeOrder, isPage, keepSameRows, pausesSaid, sameItems } from "../logic";
import type { Unseen } from "../scroll";
import { movedOnKey, stoppedRunsKey, stoppedRunsOf } from "../stopped-runs";
import { DIVIDER_KEY, type Row, stackReports, visibleTurn, wholeReports, withLiveRows } from "./rows";
import type { ChatData } from "./useChatData";

/** No questions to other agents here (yet): the same list each time, so the memos over it keep. */
const NO_CONSULTATIONS: RunConsultation[] = [];

/**
 * The conversation's rows: its messages' rows (a thread's head first) and the live ones after them, and what is worked
 * out from the messages for them (the questions' folds, the stops, the work handed off).
 */
export function useChatRows({
  channelId,
  threadId,
  orgId,
  t,
  data,
}: {
  channelId: string;
  threadId: string | null;
  orgId: string;
  t: ReturnType<typeof useTranslation>["t"];
  data: Pick<
    ChatData,
    | "atWork"
    | "browsing"
    | "channelThreads"
    | "coding"
    | "consults"
    | "held"
    | "captchas"
    | "isThread"
    | "list"
    | "live"
    | "making"
    | "readable"
    | "rowLook"
    | "runs"
    | "thread"
    | "threadMessages"
    | "top"
  >;
}) {
  const {
    atWork,
    browsing,
    channelThreads,
    coding,
    consults,
    held,
    captchas,
    isThread,
    list,
    live,
    making,
    readable,
    rowLook,
    runs,
    thread,
    threadMessages,
    top,
  } = data;
  // ── Rows ──
  // One waiting card per agent and computer: an older "my computer is away" gives way to the newer one. A helper's
  // report of a failed hand-off gives way to the line under the reply that handed it (`handedReportsShown`).
  const superseded = useMemo(() => new Set([...supersededBrainNotices(list), ...handedReportsShown(list)]), [list]);
  // Looked for again when the messages, the receipts or which runs there are change, not on every redraw (an agent's
  // step).
  const liveRunIds = live.runs.map((r) => r.runId).join(" ");
  const waitsNow = useMemo(() => {
    const ids = new Set(liveRunIds ? liveRunIds.split(" ") : []);
    return conversationWaits(isThread ? list : list.filter((m) => !m.threadId), live.receipts, (id) => ids.has(id));
  }, [isThread, list, live.receipts, liveRunIds]);
  const waitsKey = waitsNow.map((w) => `${w.agentId}:${w.runId}`).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: new only when the waits change, not on every receipt
  const waits = useMemo(() => waitsNow, [waitsKey]);
  // A thread's head: its root and how many replies, never where it started (the bar's line says it: "Thread in
  // #eng"). Its count, not the lists' objects: the DM and channel lists are read again with each message, and the rows
  // were all built again with them.
  const replyCount = thread.data?.replyCount;
  const requestId = coding?.requestId ?? null;
  // A new message in the parent chat should not rebuild the thread's rows.
  const cached = requestId ? top.data?.find((m) => m.id === requestId) : undefined;
  const request = useMemo(() => codingRequest(cached, channelId, requestId), [cached, channelId, requestId]);
  // Both the time dividers and which requests join the speaker's turn depend on the look.
  const style = rowLook.style;
  const pauses = pausesSaid(rowLook);
  // Questions agents asked other agents from here, and work they handed over: each is one card in the conversation
  // (`placeConsults`), and the consulted agents' words draw nothing of their own. An asker at work that posted nothing
  // yet shows none: the line says them, and its reply brings the card. Out of the rows themselves, so what groups
  // around them groups as if they weren't there; worked out again with the messages, the rows built again only when a
  // fold changes.
  const consultations = useConsultations(orgId, channelId);
  const consultData = consultations.data;
  const consultList = consultData ?? NO_CONSULTATIONS;
  const here = useMemo(
    () => inTimeOrder(list.filter((m) => !superseded.has(m.id) && (isThread || !m.threadId))),
    [list, superseded, isThread],
  );
  // By their ids: worked out again when a turn starts or posts, not on each of its steps.
  const liveTurnsKey = useMemo(
    () => atWork.flatMap((r) => (here.some((m) => m.agentRunId === r.runId) ? [] : [r.runId])).join(" "),
    [atWork, here],
  );
  const relaysNow = useMemo(
    () =>
      placeConsults(
        here,
        consultList,
        new Set(liveTurnsKey ? liveTurnsKey.split(" ") : []),
        "first",
        (isThread && threadId) || undefined,
      ),
    [here, consultList, liveTurnsKey, isThread, threadId],
  );
  const relaysKey = [
    ...relaysNow.relayed,
    ...[...relaysNow.standIns].map(([id, c]) => `${id}:${c.id}`),
    ...[...relaysNow.folds].map(([id, f]) => `${id}:${f.fold}`),
  ].join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `relaysKey` stands for the folds
  const relays = useMemo(() => relaysNow, [relaysKey]);
  // The messages' rows, built again only when the messages (or the thread's head) change: an agent's run events, many a
  // second while it works, touch only the live rows after them.
  const messageRows = useMemo<Row[]>(() => {
    // The asker's message that passes another agent's words on carries them, for its quote; words no message of
    // its asker quotes carry their question, for the pair row drawn in their place.
    const withRelays = (rows: Row[]): Row[] =>
      relays.standIns.size === 0
        ? rows
        : rows.map((row, i) => {
            if (row.kind !== "message") return row;
            const standIn = relays.standIns.get(row.message.id);
            if (standIn) return { ...row, standIn, grouped: false };
            // Under a pair row, a card of the same agent shows its face and name again, as on the web.
            const prev = rows[i - 1];
            return row.grouped && prev?.kind === "message" && relays.standIns.has(prev.message.id)
              ? { ...row, grouped: false, above: undefined }
              : row;
          });
    const folded = (m: Message) => relays.relayed.has(m.id) && !relays.standIns.has(m.id);
    // Agents asking one another, row after row with an agent in common: one line ("Theo and Iris ⇄ Atlas"), as on
    // the web. Any other row between two breaks the run; a notice that draws nothing doesn't.
    const withTalks = (rows: Row[]): Row[] => {
      const { groups, folded: gone } = talkFolds(
        rows.flatMap((r) =>
          r.kind !== "message"
            ? [{ id: r.key }]
            : relays.folds.get(r.message.id)?.fold === "hide"
              ? []
              : [{ id: r.message.id, meta: r.message.meta }],
        ),
      );
      if (groups.size === 0 && gone.size === 0) return rows;
      return rows.flatMap((r): Row[] => {
        if (r.kind !== "message") return [r];
        if (gone.has(r.message.id)) return [];
        const talk = groups.get(r.message.id);
        return [talk ? { ...r, talk } : r];
      });
    };
    if (isThread && threadId) {
      const root = list.find((m) => m.id === threadId);
      const replies = list.filter((m) => m.id !== threadId);
      // A task's conversation (ADR 0145): its root stands for the task, one screen back; only the replies show. A
      // live file's (ADR 0199) the same, under where the file was made, and a code session's (ADR 0215), whose root
      // is never shown: under where it was opened from, when a suggestion opened it (§11).
      const file = root ? fileConversationOf(root.meta) : null;
      const code = root ? codeSessionOf(root.meta) : null;
      // Keep the agent's own acknowledgement after the request. Older generated roots repeat the session header.
      const acknowledgement = coding && root && codingAcknowledged(root) ? root : null;
      const codingIntro = !!acknowledgement || !!(coding && replies.length);
      const showRoot = root && !taskConversationOf(root.meta) && !codeSessionOf(root.meta) && !codingIntro;
      const head: Row[] = request
        ? [{ kind: "codingRequest", key: "coding-request", message: request }]
        : file
          ? [{ kind: "origin", key: "origin", artifactId: file.artifactId, fileKind: file.kind }]
          : code?.fromChat
            ? [{ kind: "codeOrigin", key: "code-origin", sessionId: code.sessionId }]
            : showRoot
              ? [
                  // The root as it started the thread (its mission card is pinned above already).
                  {
                    kind: "message",
                    key: root.id,
                    message: { ...root, meta: { ...root.meta, missionStart: undefined, missionLink: undefined } },
                    grouped: false,
                  },
                  {
                    kind: "marker",
                    key: "replies",
                    text: t("mobile.chat.replies", { count: replyCount ?? replies.length }),
                  },
                ]
              : [];
      if (acknowledgement)
        head.push({ kind: "message", key: acknowledgement.id, message: acknowledgement, grouped: false });
      const hidden = (m: Message) => superseded.has(m.id) || folded(m);
      return withTalks(withRelays([...head, ...buildRows(replies, hidden, style, pauses)]));
    }
    // A thread's replies live in the thread; the channel shows its link.
    const hidden = (m: Message) => superseded.has(m.id) || Boolean(m.threadId) || folded(m);
    return withTalks(withRelays(buildRows(list, hidden, style, pauses)));
  }, [isThread, threadId, list, replyCount, superseded, style, pauses, relays, t, coding, request]);
  // The thread header refreshes this task. Observe that same cache only while the dedicated thread is open.
  const api = useApi();
  const [session] = useQueries({
    queries: (coding ? [coding] : []).map(({ id }) => ({
      queryKey: keys.codingTask(orgId, id),
      queryFn: () => api.code.task(orgId, id),
      enabled: false,
    })),
  });
  const task = session?.isError ? undefined : session?.data;
  const progress = useMemo(
    () =>
      coding && task?.id === coding.id && task.threadId === coding.threadId ? codingProgressText(task, list) : null,
    [coding, task, list],
  );
  // What agents do here now, after the messages (a browser card where it showed): browser cards, a picture on its way,
  // turns waiting for a computer.
  const liveRows = useMemo<Row[]>(
    () => [
      ...browsing.map((run) => ({ kind: "browser" as const, key: `browser-${run.agentId}`, run })),
      ...held.map((h) => ({ kind: "browser" as const, key: `browser-${h.agentId}`, run: null, handoff: h })),
      ...captchas.map((c) => ({ kind: "browser" as const, key: `browser-${c.agentId}`, run: null, captcha: c })),
      ...making.map((run) => ({ kind: "image" as const, key: `image-${run.runId}`, run })),
      ...waits.map((wait) => ({ kind: "wait" as const, key: `wait-${wait.runId ?? wait.agentId}`, wait })),
      ...(progress && task
        ? [{ kind: "codingProgress" as const, key: "coding-progress", app: sessionApp(task), text: progress }]
        : []),
    ],
    [browsing, held, captchas, making, waits, progress, task],
  );
  // The exchanges a hand-off card stands for, the same lists while they are the same: the rows aren't drawn again.
  const earlierNow = relaysNow.earlier;
  const earlierKey = [...earlierNow]
    .map(([id, items]) => `${id}:${items.map((c) => `${c.id}.${c.status}`).join(",")}`)
    .join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `earlierKey` stands for the lists
  const earlier = useMemo(() => earlierNow, [earlierKey]);
  // Each message with the works whose cards it draws and the questions its pair card leaves out.
  const placedRows = useMemo<Row[]>(() => {
    const { works, elsewhere } = relaysNow;
    if (works.size === 0 && elsewhere.size === 0) return messageRows;
    const asked = groupsByRun(consultList);
    const lined = linedTasksOf(works);
    return messageRows.map((row) => {
      // A thread's root carries every work handed into the thread, whoever wrote it.
      if (row.kind !== "message" || (!row.message.agentRunId && !works.has(row.message.id))) return row;
      const { id, agentRunId, meta, handedWorks } = row.message;
      const mine = works.get(id);
      const own = [
        ...((agentRunId && asked.get(agentRunId)) || []).map((c) => c.id),
        ...consultationsOf(meta).map((c) => c.consultationId),
      ].filter((c) => elsewhere.has(c));
      // A task it handed whose work has its card here: that card is the task, no chip says it again.
      const taken = handedTasksOf(meta).flatMap((task) => (lined.has(task.issueId) ? [task.issueId] : []));
      if (!mine && own.length === 0 && taken.length === 0) return row;
      const before = mine?.[0] ? earlier.get(mine[0].id) : undefined;
      return {
        ...row,
        // The message's own list while it is the same: the row isn't drawn again.
        ...(mine ? { works: sameItems(handedWorks ?? [], mine) } : {}),
        ...(before ? { before } : {}),
        ...(own.length > 0 ? { elsewhere: own.join(" ") } : {}),
        ...(taken.length > 0 ? { linedTasks: taken.join(" ") } : {}),
      };
    });
  }, [messageRows, relaysNow, consultList, earlier]);
  const rows = useMemo(() => withLiveRows(placedRows, liveRows), [placedRows, liveRows]);
  // From the messages' rows alone (the live rows hold none): what is built on them keeps through run events.
  const shownMessages = useMemo(
    () => messageRows.flatMap((r) => (r.kind === "message" ? [r.message] : [])),
    [messageRows],
  );
  // The threads' links under their roots and these questions load beside the messages and change rows: the list waits
  // for them before it shows (`revealOpened`), so no row grows under the person as the conversation appears, at most
  // `ROWS_WAIT_MS` once the messages are in (a row's tap loads all three at once, `prefetchConversation`). Only on a
  // first read: messages already on the phone (in memory, or the snapshot, which keeps both lists with them) show at
  // once, as they did, never held behind two reads from the network.
  const openedOnPhone = useRef(
    isThread ? threadMessages.data !== undefined && !threadMessages.isPlaceholderData : top.data !== undefined,
  ).current;
  const rowsComplete =
    openedOnPhone || ((isThread || !readable || channelThreads.isFetched) && consultations.isFetched);
  const rowsCompleteRef = useRef(rowsComplete);
  rowsCompleteRef.current = rowsComplete;
  const foldsNow = relaysNow.folds;
  // The rows redraw when a notice's fold changes, not on every message (the folds are rebuilt on each).
  const foldsKey = [...foldsNow].map(([id, f]) => `${id}:${f.fold === "line" ? f.messageId : f.fold}`).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `foldsKey` stands for the folds
  const consultFolds = useMemo(() => foldsNow, [foldsKey]);
  // One stop is one pill: the stopped reply's, with its notice's words (who, the reason), the notice itself drawing
  // nothing while that reply is here (`stoppedRunsOf`). Rebuilt with the messages, redrawn only when a stop changes.
  const stoppedNow = useMemo(() => stoppedRunsOf(shownMessages), [shownMessages]);
  const stoppedKey = stoppedRunsKey(stoppedNow);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stoppedKey` stands for the stops
  const stoppedRuns = useMemo(() => stoppedNow, [stoppedKey]);
  // A stop whose agent works here again, or wrote after it, is over: its pill offers no "Continue". At work for real,
  // not a guess at who will answer; by who, not by each step of their work.
  const atWorkAgents = runs.flatMap((r) => (r.provisional ? [] : [r.agentId])).join(" ");
  const movedNow = useMemo(
    () => stopsMovedOn(shownMessages, atWorkAgents ? atWorkAgents.split(" ") : []),
    [shownMessages, atWorkAgents],
  );
  const movedKey = movedOnKey(movedNow);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `movedKey` stands for the set
  const stopsMoved = useMemo(() => movedNow, [movedKey]);
  // Work handed off from here stays on the line for as long as it is out (ADR 0095 addendum), with the other agent's
  // state (`useLineConsults`, where the line and the header's pill are drawn: the workspace's presence changes often,
  // and the whole conversation was drawn again with each).
  const lineBase = useMemo(
    () => [
      ...consultsForLine(
        consults.filter((x) => x.kind !== "note"),
        consultBlocksNearEnd(shownMessages, consultList, undefined, "first"),
      ),
      ...consults.filter((x) => x.kind === "note"),
    ],
    [consults, shownMessages, consultList],
  );

  return {
    consultData,
    consultFolds,
    lineBase,
    rows,
    rowsComplete,
    rowsCompleteRef,
    shownMessages,
    stoppedRuns,
    stopsMoved,
  };
}

/**
 * The rows as the list shows them: the "Novas" line placed among them, a quiet line's and a turn's gaps, and each row
 * object kept as it was when nothing in it changed (`keepSameRows`).
 */
export function useShownRows({
  rows,
  unseen,
  focused,
  openingKey,
  reports,
}: {
  rows: Row[];
  unseen: Unseen;
  focused: boolean;
  openingKey: string | null;
  /** Where one routine's reports of a day read as one (`stackReports`): the messages it never folds. Null elsewhere. */
  reports: ((m: Message) => boolean) | null;
}) {
  // "Novas": before the first new row while the person reads above, in the same frame as that row (put a render later,
  // it pushed the row down under the person's eyes). It stays where it was put for as long as the conversation is on
  // screen, as a chat's own line does, and goes once the screen is left (out of sight): a line taken out while the
  // person scrolls moved every message under it.
  const [placedDivider, setPlacedDivider] = useState(openingKey);
  const dividerKey = placedDivider ?? unseen.firstKey;
  useEffect(() => {
    if (unseen.firstKey && !placedDivider) setPlacedDivider(unseen.firstKey);
  }, [unseen.firstKey, placedDivider]);
  // The reports shown whole while the person is here stay whole (`wholeReports`): the routine's next one never closes
  // the one they are reading. Out of sight they start over, as the line does.
  const [inFront, setInFront] = useState(() => new Set<string>());
  useEffect(() => {
    if (focused) return;
    setPlacedDivider(null);
    setInFront((ids) => (ids.size > 0 ? new Set() : ids));
  }, [focused]);
  // Each row object as it was when nothing in it changed (`keepSameRows`): the list redraws the rows that did.
  const shownRef = useRef<readonly Row[]>([]);
  const shownRows = useMemo(() => {
    const at = dividerKey ? rows.findIndex((r) => r.key === dividerKey) : -1;
    const all: Row[] = at >= 0 ? [...rows.slice(0, at), { kind: "unseen", key: DIVIDER_KEY }, ...rows.slice(at)] : rows;
    const turns = all.map(visibleTurn);
    const next = reports ? stackReports(turns, (m) => inFront.has(m.id) || reports(m)) : turns;
    if (reports) for (const id of wholeReports(next)) inFront.add(id);
    shownRef.current = keepSameRows(shownRef.current, next);
    return shownRef.current;
  }, [rows, dividerKey, reports, inFront]);
  return { shownRows, setPlacedDivider };
}

/** The agents' receipts the rows wear: the one on screen, its mark's row, and the fanned messages' own. */
export function useRowReceipts({
  orgId,
  channelId,
  meId,
  live,
  rowLook,
  rows,
  shownMessages,
}: {
  orgId: string;
  channelId: string;
  meId: string | null;
  live: ChatData["live"];
  rowLook: ChatData["rowLook"];
  rows: readonly Row[];
  shownMessages: Message[];
}) {
  // ── Agents' receipts ──
  // One receipt on screen (`receiptMessageId`): a mark beside my bubble, or at the end of the name line of someone
  // else's turn; a line under the message only for what asks something of you.
  const receiptId = useMemo(() => receiptMessageId(shownMessages, live.receipts), [shownMessages, live.receipts]);
  const receiptMine = Boolean(meId && shownMessages.find((m) => m.id === receiptId)?.author.id === meId);
  // Someone else's message sent into a task at work says nothing here (mine wears it: `ReceiptMark`).
  const receiptSteered = useSteerState(orgId, channelId, receiptId && !receiptMine ? receiptId : "") !== null;
  const markAt = useMemo(
    () =>
      !receiptId || receiptSteered
        ? null
        : receiptMine
          ? receiptId
          : markRowId(rows, receiptId, {
              // Compact's grouped rows keep a face's column for it. A page has none.
              faces: rowLook.faces && !isPage(rowLook.style),
              bubbles: rowLook.style === "bubbles",
            }),
    [receiptId, receiptSteered, receiptMine, rows, rowLook.faces, rowLook.style],
  );
  // The line redraws when what it shows changes, not on every event that touches the receipt (typing).
  const reported = useMemo(() => workFailuresShown(shownMessages), [shownMessages]);
  const receiptNow = receiptId ? receiptBesideWork(live.receipts[receiptId], reported) : undefined;
  const receiptKey = receiptNow
    ? JSON.stringify([
        receiptNow.agents,
        receiptNow.routed,
        receiptNow.noAi ?? null,
        receiptNow.blocked ?? null,
        receiptNow.referenced ?? null,
        receiptNow.mentioned ?? null,
        receiptNow.picking ?? null,
        receiptNow.mentionNeeded ?? null,
        receiptNow.decidedBy ?? null,
      ])
    : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `receiptKey` stands for the receipt
  const receipt = useMemo(() => receiptNow, [receiptKey]);
  // Agents' messages that called several agents (their strip, `FanStrip`) and a person's mention of everyone one agent
  // answered for all (`EveryoneLine`). Only their receipts redraw the list.
  const fanned = useMemo(
    () =>
      shownMessages.filter(
        (m) => (m.author.type === "agent" && m.mentionedAgentIds.length > 1) || m.meta?.everyoneShape,
      ),
    [shownMessages],
  );
  const fanNow = fanned.flatMap((m) => {
    const shown = receiptBesideWork(live.receipts[m.id], reported);
    return shown ? [[m.id, shown] as const] : [];
  });
  const fanKey = JSON.stringify(fanNow);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `fanKey` stands for the receipts
  const receipts: ReceiptsState = useMemo(() => Object.fromEntries(fanNow), [fanKey]);
  return { receiptId, receipt, markAt, receipts };
}

export type ChatRows = ReturnType<typeof useChatRows>;
