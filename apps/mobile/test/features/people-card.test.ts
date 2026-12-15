import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { askTitleOf } from "../../src/features/chat/logic";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src/features", file), "utf8");

test("the people card applies each row as the web does: the shared words and keys, the members' own calls", () => {
  const card = src("ai/OfferPeople.tsx");
  // What a row says, who may apply it and whether it is done come from the helpers the web's card uses.
  for (const helper of ["memberRowText(", "memberRowNeeds(", "memberRowsBlocked(", "memberRowDone(", "rolesAfter("])
    expect(card).toContain(helper);
  expect(card).toContain("change.mutate({ userId: r.userId, role: r.role }, { onError: failed })");
  expect(card).toContain("setRoles.mutate({ userId: r.userId, roleIds: rolesAfter(r, now) }, { onError: failed })");
  // Removal goes through the members screen's confirmation, never straight to the call.
  expect(card).toContain('if ("remove" in r) return void remove({ userId: r.userId, name: r.name });');
  expect(card).not.toContain("useRemoveMember");
  expect(src("members/MembersPage.tsx")).toContain("export function useRemoveFlow()");
  // With its message, each change is audited as made from the card.
  expect(card).toContain("<CardVia messageId={message.id}>");
  // Without it, the card's id is still its own: two cards about one person never share one.
  expect(card).toContain("const own = useId();");
  expect(card).not.toContain("card.rows[0]?.userId");
  // Nothing takes a second press while a change is on its way, and nothing shows before the members list.
  expect(card).toContain("disabled={busy}");
  // A row never offers Aplicar before it can name the roles it gives or takes.
  expect(card).toContain("if (!people || !known.isSuccess) return null;");
});

test("a settings row is the agent's review's: Reviewing… until it ends, then how it did and Undo", () => {
  // Nobody is asked to apply it, so nobody is sent it with "Ask an admin" (ADR 0219).
  const card = src("right-hand/SettingsCard.tsx");
  expect(card).toContain("const outcome = proposalOutcome(t, p, meId);");
  expect(card).toContain("waitsFor={outcome.reviewing ? outcome.words : null}");
  expect(card).toContain("p.undoable && !back ? (\n        <UndoProposal id={p.id} />");
  // Left out by the review, whoever may make it applies it themselves, as on the web.
  expect(card).toContain(") : p.applicable ? (\n        <ApplyProposal id={p.id} />");
  expect(card).not.toContain("decidersOf(");
  expect(card).not.toContain("useAskProposal");
  expect(card).not.toContain("useDecideProposal");
});

test("a change the review left out offers to make it to whoever may make it, on every card, as the web does", () => {
  const card = src("agents/InstructionProposalCard.tsx");
  expect(card).toContain(
    "{p.undoable ? <UndoProposal id={p.id} row /> : p.applicable ? <ApplyProposal id={p.id} row /> : null}",
  );
  expect(card).toContain(") : only.applicable ? (\n            <ApplyProposal id={only.id} />");
  expect(card).toContain("const apply = useApplyProposal(orgId);");
  expect(card).toContain('label={t("proposals.makeChange")}');
  expect(src("right-hand/TeamWeekCard.tsx")).toContain("<ApplyProposal id={proposal.id} row />");
});

test("a workspace change's card says who asked, and its tap says which action this app showed", () => {
  const card = src("right-hand/SettingsCard.tsx");
  expect(card).toContain("useDecideActionCard(orgId, { ...where, action: card.params.action })");
  expect(card).toContain('kindNote={asker ? t("audit.behind.person", { name: asker }) : undefined}');
  expect(card).toContain("const asker = mine ? undefined : dir.memberById.get(card.forUserId)?.name;");
  // What only whoever applied it reads (an address that already held an invitation) comes from their tap's answer.
  expect(card).toContain('actionCardDetail(own?.state === "applied" ? own : card, t, i18n.language)');
  // As on the web: a card that deletes says so on its button, and one whose sentence says what happened has no kind
  // line over it.
  expect(card).toContain("label={t(actionCardApplyKey(card))}");
  expect(card).toContain("headless={actionCardSaysDone(card)}");
  // Headless, a card that offers a change has no title at all: its sentence leads it (`askTitleOf`).
  expect(askTitleOf({ kind: "proposal", heading: false, lead: "Convites enviados", headless: true })).toBeNull();
  expect(askTitleOf({ kind: "proposal", heading: false, lead: "Convidar Ana", headless: false })).toBe("kind");
});
