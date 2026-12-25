import { and, eq, schema } from "@agenteschat/db";
import { publishDelivery } from "../delivery";
import { ForbiddenError, NotFoundError } from "../errors";
import { getMessage } from "../messages";
import { enqueue } from "../outbox";
import { ownerApprovers } from "../personal-use";
import { askedInOwnWords, personBehindCall } from "../requester";
import { deliverNoticeToRun } from "../run-resume";
import type { CallCheck, ToolContext, ToolDefinition } from "../tools/types";
import type { CodingDeps } from "./access";
import { controlCodingLink, findCodingLink, refreshCodingLink } from "./links";
import { codingRefsOf } from "./refs";
import { mentionedCodingSession, sessionHere } from "./sessions";
import { sessionAppOf } from "./steps";
import { readFor, sendToCodingTask } from "./tasks";

/** The turn an agent's words started in a mentioned session, followed until it ends (ADR 0320). */
export const CODING_REPORT = "coding.report";
const DAY = 86_400_000;
const FOLLOWED = 3 * DAY;
const everyMs = (state: string, since: number) =>
  state === "disconnected" ? 300_000 : Date.now() - since < 3_600_000 ? 12_000 : 60_000;

const NOT_THEIRS =
  "Not sent: a session takes only what its own person asks here, in their own message. Say in your reply what you would send, and let them ask for it.";

/** Whether this call may write to the session: its own person asked, in words of their own, and its app takes them. */
async function mayWrite(deps: CodingDeps, id: string, ctx: ToolContext): Promise<CallCheck> {
  const no = (message: string) => ({ ok: false as const, message });
  if (ctx.confidential || ctx.background) return no(NOT_THEIRS);
  const watched = (await sessionHere(deps, ctx.orgId, ctx.channelId, id))?.watched;
  if (!watched) return no("No coding session with this id was named in this conversation.");
  const { kind, row } = watched;
  const owner = kind === "link" ? row.sharedBy : row.createdBy;
  const [person, own] = await Promise.all([personBehindCall(ctx), askedInOwnWords(ctx)]);
  if (!person || person !== owner || !own) return no(NOT_THEIRS);
  const takes =
    kind === "link" ? row.app.can.includes("send") : (await readFor(deps.db, person, ctx.orgId, id)).canControl;
  const app = sessionAppOf(row).name;
  if (!takes) return no(`${app} takes no messages for this session from here. The person writes to it there.`);
  if (row.state === "waiting" && !row.session?.text)
    return no(`This session waits on something only ${app} can show. The person answers it there.`);
  return { ok: true };
}

/** Takes a person's request into a session of theirs. What comes of it reaches the agent by itself. */
export function writeSessionTool(deps: CodingDeps, ctx: ToolContext): ToolDefinition {
  const idOf = (input: Record<string, unknown>) => String(input.session_id ?? "");
  return {
    name: "write_to_coding_session",
    description:
      "Send a coding session what the person it belongs to asked of it here, or their answer to its question. Write it as they would, with only what it needs: it can change code on their computer. What comes of it reaches you here by itself: never poll. Say in one short line that you passed it on.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          minLength: 1,
          maxLength: 36,
          description: "The session id given under the message that names it.",
        },
        prompt: {
          type: "string",
          minLength: 1,
          maxLength: 16_000,
          description: "The request in the person's language. No credentials or private conversation history.",
        },
      },
      required: ["session_id", "prompt"],
      additionalProperties: false,
    },
    scope: "",
    sensitive: true,
    // They named this very session in the message that asks: that is their yes. Any other time they read it first.
    async asksNobody(input) {
      const trigger = await getMessage(deps.db, ctx.orgId, ctx.triggerMessageId);
      return Object.values(codingRefsOf(trigger?.meta)).some((ref) => ref.id === idOf(input));
    },
    describe: (input) => ({ title: "Write to a coding session", detail: String(input.prompt ?? "") }),
    async cardDetail(input, call) {
      const row = (await sessionHere(deps, call.orgId, call.channelId, idOf(input)))?.watched.row;
      return [row && `${sessionAppOf(row).name} · ${row.title}`, String(input.prompt ?? "")]
        .filter(Boolean)
        .join("\n\n");
    },
    async approvers(input, call, requestedBy) {
      const watched = (await sessionHere(deps, call.orgId, call.channelId, idOf(input)))?.watched;
      const owner = watched?.kind === "link" ? watched.row.sharedBy : watched?.row.createdBy;
      return owner ? ownerApprovers(call.db, call.orgId, owner, requestedBy) : { ok: false, message: NOT_THEIRS };
    },
    checkCall: (input, call) => mayWrite(deps, idOf(input), call),
    async execute(input, call) {
      const id = idOf(input);
      const prompt = String(input.prompt ?? "").trim();
      const link = await findCodingLink(deps.db, call.orgId, id);
      try {
        if (!link) {
          const person = await personBehindCall(call);
          if (!person) throw new ForbiddenError();
          await sendToCodingTask(deps, person, call, id, prompt);
          return { content: "Sent. Its updates are posted in the thread of the agent that started it." };
        }
        const { state } = await controlCodingLink(deps, link.sharedBy, link, { action: "send", prompt });
        await follow(deps, call.orgId, { id, runId: call.runId, since: Date.now(), n: 0 }, state);
        return { content: "Sent. When its turn ends, or it asks something, you are told here." };
      } catch (error) {
        const refused = error instanceof ForbiddenError || error instanceof NotFoundError;
        return {
          content: refused
            ? NOT_THEIRS
            : `${link?.app.name ?? "The coding app"} didn't confirm it. Look with read_coding_session before you send it again.`,
          isError: true,
        };
      }
    },
  };
}

interface Followed {
  id: string;
  /** The run that wrote: what comes back goes on from it, for the person behind it. */
  runId: string;
  since: number;
  n: number;
}

const follow = (deps: CodingDeps, orgId: string, to: Followed, state: string) =>
  enqueue(deps.db, {
    orgId,
    kind: CODING_REPORT,
    payload: { ...to },
    dedupeKey: `${CODING_REPORT}:${to.id}:${to.runId}:${to.n}`,
    runAt: new Date(Date.now() + everyMs(state, to.since)),
  });

/** Looks at the session until its turn ends or it asks something, then tells the agent that wrote to it. */
export async function reportCodingTurn(deps: CodingDeps, orgId: string, to: Followed) {
  const { agentRuns } = schema;
  const [link, [run]] = await Promise.all([
    findCodingLink(deps.db, orgId, to.id),
    deps.db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, to.runId))),
  ]);
  if (!link || !run || Date.now() - to.since > FOLLOWED) return;
  const { state } = await refreshCodingLink(deps, link, true);
  if (state === "working" || state === "disconnected") {
    await follow(deps, orgId, { ...to, n: to.n + 1 }, state);
    return;
  }
  const session = await mentionedCodingSession(deps, orgId, link.channelId, to.id);
  if (!session) return;
  const delivered = await deps.db.transaction((tx) =>
    deliverNoticeToRun(
      tx,
      run,
      {
        kind: "coding_session",
        from: link.app.name,
        text: JSON.stringify(session),
        refs: { runId: run.id, sessionId: to.id, state },
      },
      { readOutside: true },
    ),
  );
  await publishDelivery(deps.pubsub, delivered);
}
