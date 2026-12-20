import type { AgentAction } from "../api/types";
import { actionCardOf } from "./action-cards";
import { artifactRefs } from "./artifacts";
import { handedTasksOf } from "./issues";
import { messageProposalCards } from "./proposals";

// Its own module, not actions.ts: the start bundle imports actions.ts, and action-cards is a page's weight.

/**
 * The change a receipt is the record of (`agent.settings_changed` with `params.proposalId`, ADR 0092 §5): the apps
 * draw it as that change, the agent's change bubble, never as a receipt's row of its own.
 */
export function receiptProposalId(a: Pick<AgentAction, "kind" | "params">): string | null {
  const id = a.kind === "agent.settings_changed" ? a.params.proposalId : null;
  return typeof id === "string" && id ? id : null;
}

/**
 * The changes the cards on a message show: its proposal cards (`meta.memoryUpdates`, an older `meta.proposalId`) and
 * the right hand's cards of rows (a settings card, a rule's choice). Each says its change once, in every state.
 */
export function cardProposalIdsOf(meta: Record<string, unknown> | null | undefined): Set<string> {
  const card = actionCardOf(meta);
  const listed = card && "proposalIds" in card ? card.proposalIds : [];
  return new Set([...messageProposalCards(meta).flat(), ...listed]);
}

/**
 * What an agent made at once through the card's own flow, a new agent or team (ADR 0187): its card, posted in the same
 * turn, says it was made. The receipt is the record an outside chat's Undo reads, and in the apps it would only say it
 * again, vaguer ("Made a change in the workspace").
 */
const MADE_WITH_ITS_CARD = new Set(["create_agent", "create_team"]);

/**
 * The changes a reply shows receipts for, the same on the web and the phone. Not what it learned or how it works
 * (memories, skill fixes and automatic learning). An explicit audience is a decision to show, with a link only the
 * people who can read the skill should see. Leave out a change a card on the reply
 * already shows (the server writes the receipt of a card's change on the card's own message, its Undo's record), nor
 * what a workspace card applied with its own Undo, nor an agent or team made with its card, nor a file it shared here
 * whose card is on the reply, nor a task it handed on, whose chip stands for it.
 */
export function shownReceipts(
  m: { actions?: readonly AgentAction[] | null; meta?: Record<string, unknown> | null },
  viewer?: string | null,
) {
  if (!m.actions?.length) return [];
  const card = actionCardOf(m.meta)?.kind;
  const onCards = cardProposalIdsOf(m.meta);
  const handed = new Set(handedTasksOf(m.meta).map((h) => h.issueId));
  const files = new Set(artifactRefs(m.meta ?? undefined).map((f) => f.id));
  return m.actions.filter((a) => {
    if (a.kind === "skill.created" || a.kind === "skill.scope_changed")
      return (
        a.params?.scope === "team" || (a.params?.scope === "personal" && !!viewer && viewer === a.requestedByUserId)
      );
    const change = receiptProposalId(a);
    const workspace = a.kind === "workspace.changed";
    const shared = workspace && a.params.action === "drive_file" && a.params.variant === "share";
    return (
      !a.kind.startsWith("memory.") &&
      !a.kind.startsWith("skill.") &&
      !(change && onCards.has(change)) &&
      !(workspace && (card === "workspace_action" || MADE_WITH_ITS_CARD.has(String(a.params.action)))) &&
      !(shared && files.has(a.target.id)) &&
      !(a.kind === "issue.created" && handed.has(a.target.id))
    );
  });
}
