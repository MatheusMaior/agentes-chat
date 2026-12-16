import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(import.meta.dir, "..", "..", "src", path), "utf8");

test("Aprovações on the agent's profile: one row with the level, a sheet only for who manages it, off while saving", () => {
  const row = read("features/agents/ApprovalsLevelRow.tsx");
  // The row says the level, or that it follows the workspace; the three choices and their lines are the web's.
  expect(row).toContain("value={approvalsLevelLine(t, agent, update)}");
  expect(row).toContain("APPROVALS_LEVELS.map(");
  expect(row).toContain("sub: t(`approvalsLevel.${value}.text`)");
  // Each line is read whole, "Never"'s exception included: never cut by a long language or large text.
  expect(row).toContain("subLines: 0");
  expect(read("features/shared/PickerSheet.tsx")).toContain("o.subLines !== undefined ? { subLines: o.subLines }");
  // The level changes in its row through the picker: the value's up-down mark, never a chevron to a screen. Only who
  // manages the agent (the server's `canManage`): the "Edit agents" key alone doesn't reach every agent.
  expect(row).toMatch(/managesAgent\(agent\)\s*\? \{ menu: true, disabled: busy, onPress:/);
  // Its toast says the new choice, with Undo (the web overview's), off while either is on its way.
  expect(row).toContain("const busy = change.isPending || undo.isPending;");
  expect(row).toContain('label: t("approvalsLevel.undo")');
  expect(row).not.toContain('can(org, "manage_agents")');
  expect(row).not.toContain("chevron");
  // A failed save says so.
  expect(row).toContain("{ onError: failed }");
  expect(read("features/agents/AgentProfileScreen.tsx")).toContain("<ApprovalsLevelRow agent={agent} />");
});

test("Settings → Aprovações: the workspace's level for owners and administrators, with its ⓘ and how many keep their own", () => {
  const row = read("features/agents/ApprovalsLevelRow.tsx");
  expect(row).toContain(
    'hint={{ name: t("common.about", { label: title }), text: t("approvalsLevel.workspaceHelp") }}',
  );
  expect(row).toContain('t("approvalsLevel.ownAgents", { count: own })');
  expect(row).toContain("set.mutate({ level: next }, { onError: failed })");
  expect(row).toContain("disabled={set.isPending || !settings.data}");
  // It reaches private agents too, so the "Edit agents" key isn't enough (ADR 0085 addendum of 2026-11-17).
  const general = read("features/settings/GeneralScreen.tsx");
  expect(general).toMatch(/can\(org, "administrator"\) \? \(\s*<>\s*<WorkspaceApprovalsRow \/>/);
});

test("when an agent asks for approval: a row of the request's Next time, with the choice now; in the card's ⋯", () => {
  const when = read("features/approvals/when-asks.tsx");
  // Only for who decides it and manages its agent (who may set its level); the switch for every agent only for owners
  // and administrators, as the workspace's level.
  expect(when).toContain("changesWhenAsks(agent, approval)");
  expect(when).toMatch(/can\(org, "administrator"\)\s*\? \{ toggle: \{ label: t\("approvalsLevel\.everyAgent"\)/);
  // A choice approves nothing: it saves the level, then a toast with Undo.
  expect(when).not.toContain("useDecideApproval");
  expect(when).toContain("{ agentId: agent.id, level: next, everyAgent }");
  expect(when).toContain('label: t("approvalsLevel.undo")');
  expect(when).toContain("undo.mutate({ before, everyAgent }");
  // In the request's details, for who manages its agent while it waits: the choice ("Only what is risky") and what it
  // does, changed in its row through the picker (the up-down mark), as the agent's own Approvals row; "like the
  // workspace" in the line under it while the agent follows it.
  const details = read("features/approvals/RequestScreens.tsx");
  expect(details).toContain("{pending && when.shown ? (");
  expect(details).toMatch(
    /label=\{when\.title\}\s*sub=\{when\.text\}\s*subLines=\{0\}\s*menu\s*disabled=\{when\.pending\}\s*onPress=\{when\.open\}/,
  );
  expect(details).not.toContain('t("approvalsLevel.change")');
  expect(read("features/approvals/ApprovalSheet.tsx")).not.toContain("useWhenAsks");
  // Nor under the right hand's digest: the same words there ("Ask before acting: Only what is risky").
  expect(when).not.toContain("approvalsLevel.change");
  expect(when).toContain('t("approvalsLevel.whenAsksLine", {');
  // The inbox decides nothing on its rows (ADR 0218 §6): a request opens on its sheet, the row above in its details.
  const inbox = read("features/activity/ActivityScreen.tsx");
  expect(inbox).not.toContain("WhenAsksLink");
  expect(inbox).not.toContain("useDecideApproval");
  // The conversation's cards, one request or several, hold it in their ⋯ (`useApprovalEntries`), as the web's card:
  // never a link of its own on the card.
  const cards = read("features/chat/cards.tsx");
  expect(cards).not.toContain("WhenAsksLink");
  expect(read("features/approvals/ApprovalDecision.tsx")).toContain("const when = useWhenAsks(a);");
  // The right hand's routine group, when one agent asked them all.
  expect(read("features/ai/OfferApprovals.tsx")).toContain("{oneAgent ? <WhenAsksLink approval={oneAgent} /> : null}");
  // The picker's switch starts off on every ask and tells the caller each change.
  const picker = read("features/shared/PickerSheet.tsx");
  expect(picker).toContain("setToggled(false);");
  expect(picker).toContain("ask.toggle?.onChange(on);");
});
