import { type Executor, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import { UUID } from "./authority";
import type { Message } from "./messages";
import { readPrompts } from "./mission-commands";
import { OPEN_MISSION_STATUSES } from "./mission-limits";
import { CARD_WAITS_MS, cardAskGroup } from "./notification-producers";
import { ACTIVE_RUN_STATUSES } from "./run-inbox";

type Meta = Record<string, unknown>;
const at = (v: unknown, key: string) => (v && typeof v === "object" ? (v as Meta)[key] : undefined);
const idsIn = (...values: unknown[]) =>
  values.flat().filter((id): id is string => typeof id === "string" && UUID.test(id));
const uuids = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;
const words = (list: readonly string[]) => sql`${`{${list.join(",")}}`}::text[]`;

/** `meta.actionCard.state` of a card nobody has decided yet: each kind of card has its own word for it. */
const UNDECIDED = ["pending", "creating", "open", "limited"];

/** Whether an agent's card (`meta.actionCard`) still waits for a person, as the card itself says. */
function cardWaits(m: Pick<Message, "meta" | "createdAt">, now: number): boolean {
  const card = m.meta.actionCard as Meta | undefined;
  if (!card) return false;
  const until = typeof card.expiresAt === "string" ? Date.parse(card.expiresAt) : m.createdAt.getTime() + CARD_WAITS_MS;
  if (now >= until) return false;
  // Its agent goes on once the app is connected or the proxy saved. The other offers without a state (a screen to open,
  // people to invite, a plan to connect) are a button nothing is held by.
  if (card.kind === "connect_app") return !card.connectedAt;
  if (card.kind === "proxy_setup") return !card.savedAt;
  return UNDECIDED.includes(String(card.state));
}

/**
 * Whether an agent's or an app's message still waits: for a person (an approval, a question, a card to press) or for
 * what is at work on it (a run parked on its note, long work told on its line, a call being summed up). Such a message
 * isn't deleted (ADR 0336): whoever waits would never be answered, and Undo would bring back a card that has moved on
 * without it. A card with no end of its own waits as long as it stays in the inbox (`CARD_WAITS_MS`).
 */
export async function stillWaits(tx: Executor, m: Message, now = Date.now()): Promise<boolean> {
  const { meta, orgId, id } = m;
  if (
    cardWaits(m, now) ||
    at(meta.codeSuggestion, "status") === "pending" ||
    at(meta.callRecap, "state") === "writing" ||
    at(meta.callRecording, "state") === "processing" ||
    (meta.callMeeting && at(meta.callMeeting, "state") !== "ended") ||
    at(at(meta.notice, "refs"), "state") === "pending"
  )
    return true;

  const card = meta.actionCard as Meta | undefined;
  const wait = meta.usageWait as Meta | undefined;
  // What says that a run waits, and which: only while that run is there to be woken.
  const parked = idsIn(
    // Its own, and the later turns it took in.
    ...(wait && !wait.ended && !wait.canceled ? [wait.runId, wait.runIds] : []),
    card?.kind === "usage_paused" && card.state === "paused" ? card.runId : null,
    at(meta.deviceWait, "state") === "waiting" ? at(meta.deviceWait, "runId") : null,
    meta.brainUnavailable || (meta.noInternet && !at(meta.noInternet, "backAt")) ? m.agentRunId : null,
  );
  const folder = idsIn(at(meta.machineAccess, "requestId"));
  const sessions = idsIn(at(meta.codingTask, "id"));
  const recent = now < m.createdAt.getTime() + CARD_WAITS_MS;
  const files = idsIn(...(Array.isArray(meta.artifacts) ? meta.artifacts.map((a) => at(a, "id")) : []));
  const proposals = idsIn(
    meta.proposalId,
    card?.proposalIds,
    ...(Array.isArray(meta.memoryUpdates) ? meta.memoryUpdates : [])
      .filter((u) => at(u, "action") === "proposed")
      .flatMap((u) => [at(u, "itemId"), at(u, "proposalId"), at(u, "proposalIds")]),
  );
  const s = schema;
  const has = (ids: string[], from: SQL) => (ids.length > 0 ? [sql`exists (select 1 from ${from})`] : []);
  const mine = (alias: string, ids: string[]) =>
    sql`${sql.raw(alias)}.org_id = ${orgId}::uuid and ${sql.raw(alias)}.id = any(${uuids(ids)})`;
  const one = (ids: string[], table: SQL, ...waits: string[]) =>
    has(ids, sql`${table} x where ${mine("x", ids)} and x.status::text = any(${words(waits)})`);
  const missionCards = [
    "missionPlan",
    "missionDecision",
    "missionReview",
    "missionDelivery",
    "missionSetup",
    "missionCommand",
  ];
  const missionId = idsIn(...missionCards.map((key) => at(meta[key], "missionId")))[0];
  const active = words(ACTIVE_RUN_STATUSES);

  const checks = [
    // Several requests may share one card, and a card that offers others' names them.
    sql`exists (select 1 from ${s.approvals} x where x.org_id = ${orgId}::uuid and x.status = 'pending'
      and (x.message_id = ${id}::uuid or x.id = any(${uuids(idsIn(meta.approvalId, at(card?.params, "approvalIds")))})))`,
    ...one(idsIn(meta.questionId), sql`${s.agentQuestions}`, "open"),
    ...one(idsIn(meta.secretRequestId, at(meta.secretRequest, "id")), sql`${s.secretRequests}`, "pending"),
    ...one(idsIn(meta.calendarProposalId), sql`${s.calendarProposals}`, "pending"),
    ...one(proposals, sql`${s.contextProposals}`, "pending"),
    ...one(folder, sql`${s.machineAccessRequests}`, "pending"),
    ...one(meta.browserHandoff ? [id] : [], sql`${s.browserHandoffs}`, "pending", "active"),
    ...has(
      sessions,
      sql`${s.codingTasks} c where ${mine("c", sessions)} and c.state in ('starting', 'working', 'waiting')`,
    ),
    sql`exists (select 1 from ${s.agentWorks} w where w.anchor_message_id = ${id}::uuid and w.finished_at is null)`,
    ...has(parked, sql`${s.agentRuns} r where ${mine("r", parked)} and r.status::text = any(${active})`),
    // The note of an outage says it is back once the run gets through.
    ...has(
      idsIn(m.agentRunId),
      sql`${s.agentRuns} r where ${mine("r", idsIn(m.agentRunId))} and r.status::text = any(${active})
        and (r.reply_message_id = ${id}::uuid or r.transcript->'outage'->>'noteId' = ${id})`,
    ),
    // A pick or a vote reaches the agent that asked for it.
    ...(recent
      ? has(
          files,
          sql`${s.artifacts} a where ${mine("a", files)} and a.kind = 'choices' and a.deleted_at is null
          and not exists (select 1 from ${s.choiceAnswers} c where c.artifact_id = a.id)`,
        )
      : []),
    ...has(
      files,
      sql`${s.polls} p where p.org_id = ${orgId}::uuid and p.artifact_id = any(${uuids(files)}) and p.closed_at is null`,
    ),
    ...(card?.kind === "install_skill" && recent
      ? [
          sql`exists (select 1 from ${s.notifications} n where n.org_id = ${orgId}::uuid
          and n.group_key = ${cardAskGroup(id)} and n.done_at is null)`,
        ]
      : []),
    ...(missionId
      ? [
          sql`exists (select 1 from ${s.missions} mi where ${mine("mi", [missionId])}
          and mi.status::text = any(${words(OPEN_MISSION_STATUSES)}) and (
            ${Boolean(meta.missionPlan)} and mi.status = 'proposed' or ${Boolean(meta.missionSetup)} and mi.status = 'paused'
            or exists (select 1 from ${s.missionDecisions} d
              where d.mission_id = mi.id and d.message_id = ${id}::uuid and d.status = 'pending')
            or exists (select 1 from ${s.missionReviews} v
              where v.mission_id = mi.id and v.message_id = ${id}::uuid and v.status = 'pending')
            or exists (select 1 from ${s.missionDeliveries} e
              where e.mission_id = mi.id and e.message_id = ${id}::uuid and e.status = 'pending')))`,
        ]
      : []),
  ];
  const [row] = rowsOf<{ waits: boolean }>(await tx.execute(sql`select (${sql.join(checks, sql` or `)}) as waits`));
  if (row?.waits) return true;
  const prompt = idsIn(at(meta.missionCommand, "id"))[0];
  if (!prompt || !missionId) return false;
  return (await readPrompts(tx, missionId, prompt))[0]?.state === "pending";
}
