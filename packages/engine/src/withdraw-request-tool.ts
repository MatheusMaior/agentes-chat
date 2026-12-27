import type { PubSub } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { withdrawApproval } from "./approvals";
import { mailFed, runAuthorityById, samePrincipal } from "./authority";
import { withdrawHandoff } from "./browser/handoff";
import { withdrawProposal } from "./context/proposals";
import { hasOpenRequest, isAsk, openRequestHere, WITHDRAW_REQUEST_TOOL, WITHDRAW_RULE } from "./open-requests";
import { quietEnd, withdrawMoot } from "./parked-asks";
import { withdrawQuestion } from "./questions";
import { withdrawSecretRequest } from "./secrets";
import { confidentialRefusal } from "./tools/confidential-lock";
import type { ToolDefinition, ToolSource } from "./tools/types";

const { agentRuns } = schema;

/**
 * `withdraw_request`: the agent takes back one of its own open requests (asked help on its screens, a secret, a
 * question, an approval) once it no longer needs it. Its card says so and the people asked stop waiting. Offered only while
 * the agent has one open in this conversation; only its own there (another agent's, or another conversation's, id is not found).
 */
export function createWithdrawRequestToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  const tool: ToolDefinition = {
    name: WITHDRAW_REQUEST_TOOL,
    description: `Withdraw one of your own open requests (help in your browser or desktop, a secret, a question, a change you proposed, an approval asked here) by its id from "# Your open requests". ${WITHDRAW_RULE} A change you proposed that is wrong or no longer wanted: withdraw it too, never leave it waiting on a click.`,
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 64 },
        reason: { type: "string", maxLength: 300, description: "Why it isn't needed anymore, short." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Withdraw a request" }),
    async execute(input, ctx) {
      const id = String(input.id ?? "").trim();
      const open = await openRequestHere(ctx.db, ctx, id);
      if (!open && ctx.confidential) return confidentialRefusal();
      if (!open)
        return {
          content:
            "No open request of yours has that id: it was answered, ended, isn't yours or is in another conversation.",
        };
      // From a confidential thread (ADR 0190) no reason goes with it: the run that waits reads it, and so do the
      // people at the card.
      const reason =
        !ctx.confidential && typeof input.reason === "string" && input.reason.trim()
          ? input.reason.trim().slice(0, 300)
          : null;
      const d = { db: ctx.db, pubsub: deps.pubsub };
      // Another of its runs still waits on it: nobody answered, so that run owes nobody for it and may stay quiet.
      const [waiting] =
        open.runId && open.runId !== ctx.runId
          ? await ctx.db
              .select()
              .from(agentRuns)
              .where(and(eq(agentRuns.orgId, ctx.orgId), eq(agentRuns.id, open.runId)))
          : [];
      // And only a request of that same thread is taken back: withdrawing one elsewhere moves a run the lock does
      // not hold, at a word from this one.
      if (ctx.confidential && open.runId !== ctx.runId && waiting?.threadRootId !== ctx.threadRootId) {
        return confidentialRefusal();
      }
      // Only an explicit reply from the asker can change a work. Don't relay a confidential message to
      // another run or let someone act with the asker's access by quoting their card.
      if (
        waiting?.workId &&
        (ctx.confidential || !(await samePrincipal(ctx.db, ctx.orgId, ctx.triggerMessageId, waiting.id)))
      ) {
        return ctx.confidential
          ? confidentialRefusal()
          : { content: "Only the person who asked for this work can change it." };
      }
      if (open.kind === "approval")
        return (await withdrawApproval(d, ctx, id, reason))
          ? { content: "Withdrawn: it will not be done, and nobody waits on it." }
          : { content: "It was just decided or expired: nothing to withdraw." };
      // An email's question sits in a person's DM: the turn there answered them, not whoever wrote the email. Its run
      // goes on to answer them, and hears no reason said in private (as `withdrawApproval`).
      const byEmail = waiting && mailFed(await runAuthorityById(ctx.db, ctx.orgId, waiting.id));
      const moot =
        waiting &&
        !byEmail &&
        isAsk(open) &&
        (await withdrawMoot(
          d,
          waiting,
          open,
          waiting.workId
            ? "The person changed the plan and no longer needs this request. Read their message and finish the work. Your report is the answer."
            : `You withdrew this ${open.kind === "question" ? "question" : "request"} yourself${reason ? ` (${reason})` : ""}, in your newer turn here, which answers the person: nobody will answer it, and nobody waits on it. Go on without it only with work left to do; otherwise ${quietEnd(waiting)}.`,
          reason,
          waiting.workId ? { messageId: ctx.triggerMessageId, workId: waiting.workId } : true,
        ));
      if (waiting?.workId)
        return moot
          ? {
              content:
                "Withdrawn. The work received the person's message and will answer them. End without repeating it.",
              data: { returnedToWork: waiting.workId },
            }
          : { content: "It just ended or a person took it over: nothing to withdraw." };
      const done =
        moot ||
        (open.kind === "change"
          ? await withdrawProposal(d, ctx.agentId, id)
          : open.kind === "secret"
            ? await withdrawSecretRequest(d, ctx.agentId, id)
            : open.kind === "question"
              ? await withdrawQuestion(d, ctx.agentId, id)
              : await withdrawHandoff(d, id, ctx.runId, reason));
      if (!done) return { content: "It just ended or a person took it over: nothing to withdraw." };
      return { content: "Withdrawn: its card says you no longer need it, and nobody waits on it." };
    },
  };
  return {
    name: "withdraw-request",
    async tools(ctx, listed) {
      // A routine's background run keeps to its task, as in its context.
      if (ctx.background) return [];
      return listed?.calling || (await hasOpenRequest(ctx.db, ctx)) ? [tool] : [];
    },
  };
}
