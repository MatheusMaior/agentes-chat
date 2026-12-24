import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupStepsInSight } from "../../src/features/agents/setup/steps";

// A new agent's setup checklist on the phone (ADR 0155 §2): the web's words and rules, its own screens.

const src = (f: string) => readFileSync(new URL(`../../src/features/${f}`, import.meta.url), "utf8");

test("alone in a personal workspace, nothing asks who else talks to an agent (ADR 0159)", () => {
  const steps = ["ai", "apps", "where", "who", "how"] as const;
  // Alone: everyone and only its owner are both just the person, so "who" leaves the card.
  expect(setupStepsInSight(steps, { mode: "everyone" }, true)).toEqual(["ai", "apps", "where", "how"]);
  expect(setupStepsInSight(steps, { mode: "owner" }, true)).toEqual(["ai", "apps", "where", "how"]);
  // People someone picked keep it in sight; a team's workspace, a family or a list still loading (not solo) keep it.
  expect(setupStepsInSight(steps, { mode: "people" }, true)).toEqual([...steps]);
  expect(setupStepsInSight(steps, { mode: "everyone" }, false)).toEqual([...steps]);
  const card = src("agents/setup/SetupCard.tsx");
  // One who holds the role that answers for it reads its steps as its owner (ADR 0085, addendum of 2026-11-21).
  expect(card).toContain("const asOwner = owns(agent) ? { ...agent, ownerUserId: meId } : agent;");
  expect(card).toContain(
    "const steps = setupSteps(asOwner, { meId, admin: managesAgent(agent), edits: editsAgent(agent) });",
  );
  expect(card).toContain("return setupStepsInSight(steps, audienceOf(agent), solo);");
  expect(card).toContain("personal: isPersonal(org),");
});
