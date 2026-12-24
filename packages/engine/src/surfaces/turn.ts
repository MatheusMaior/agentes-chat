import { and, desc, type Executor, eq, schema } from "@agenteschat/db";
import { SHOW_BLOCK_TOOL } from "../blocks";
import { MAX_HANDOFF_LINKS } from "../stretch";
import type { ToolContext, ToolDefinition } from "../tools/types";
import { surfaceOn } from "./config";
import { surfaceOfRun } from "./deliveries";

/**
 * What a surface turn (ADR 0187) may not do. Only what the surface can't carry: a card, whose buttons and fields are
 * the app's. Everything else follows the rules of a turn typed in the app (ADR 0226): what runs at once there runs at
 * once here, and what asks a person there asks them here. A question with a few options, a vote and an event to confirm
 * go out with options to tap (`surfaces/questions.ts`), so `ask_choices`, `start_poll` and `propose_event` run here.
 */

const CARD_TOOLS = new Set([
  SHOW_BLOCK_TOOL,
  "offer_connect_ai",
  "propose_agent",
  "propose_remove_agents",
  "offer_connect_app",
  "offer_invites",
  "offer_approvals",
  "propose_member_changes",
  "offer_open_page",
  "offer_voice_setup",
  "offer_proxy",
  "offer_answers",
  "offer_feedback",
  "offer_contact_us",
  "offer_install_skill",
  "propose_team",
]);

/** Whether the tool shows a card, which a surface can't. */
export const surfaceRefuses = (tool: Pick<ToolDefinition, "name">) => CARD_TOOLS.has(tool.name);

/** Card tools that, on the surface turn itself, send a page of ours with the reply instead (`surfaceConnectView`). */
const PAGE_TOOLS = new Set(["offer_connect_ai", "offer_connect_app"]);

/**
 * Card tools that, on the surface's own turn, make what the person asked for in their own words at once instead, with
 * Undo (`surfaces/setup-words.ts`). An agent the turn asked or told still can't: it answers in words.
 */
export const SET_UP_BY_WORDS = new Set([
  "propose_agent",
  "propose_team",
  "offer_invites",
  "offer_install_skill",
  "propose_member_changes",
]);

/**
 * The surface turn behind a run: its own, or the one of the run that asked or told it, up the chain of questions and
 * notes between agents. An agent handed work from a surface turn answers in words too: the right hand passes on what it
 * says, and a card of its own would stay where the person isn't reading.
 */
async function surfaceTurnBehind(db: Executor, orgId: string, runId: string) {
  let current = runId;
  for (let depth = 0; depth <= MAX_HANDOFF_LINKS; depth++) {
    const turn = await surfaceOfRun(db, orgId, current);
    if (turn) return turn;
    const [asker] = await db
      .select({ runId: schema.agentConsultations.askerRunId })
      .from(schema.agentConsultations)
      .where(and(eq(schema.agentConsultations.orgId, orgId), eq(schema.agentConsultations.targetRunId, current)))
      .orderBy(desc(schema.agentConsultations.createdAt))
      .limit(1);
    if (!asker || asker.runId === current) return null;
    current = asker.runId;
  }
  return null;
}

/**
 * The line the model reads instead of the result when a surface turn, or an agent it asked or told, calls a tool the
 * surface can't carry. Null when nothing applies.
 */
export async function surfaceRefusal(ctx: ToolContext, tool: Pick<ToolDefinition, "name">): Promise<string | null> {
  const surface = surfaceOn();
  if (!surface || !surfaceRefuses(tool)) return null;
  const own = await surfaceOfRun(ctx.db, ctx.orgId, ctx.runId);
  if (own && (PAGE_TOOLS.has(tool.name) || SET_UP_BY_WORDS.has(tool.name))) return null;
  const turn = own ?? (await surfaceTurnBehind(ctx.db, ctx.orgId, ctx.runId));
  if (!turn) return null;
  return `${surface.name} can't show this card. Say it in words instead, or tell them in one line that it is done in the agentes.chat app. Don't try another way.`;
}
