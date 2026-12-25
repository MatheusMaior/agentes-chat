import { expect, test } from "bun:test";
import type { PackageCard } from "../src/api/types";
import {
  ALL_IN,
  agentsAs,
  chosenPackage,
  type PackageChoice,
  packageChoices,
  packageRenames,
  renameMentions,
} from "../src/lib/package-choices";

const look = { color: "violet", eyes: "happy", accessory: "none" } as const;
const card: PackageCard = {
  kind: "agent_package",
  state: "pending",
  forUserId: "u-sender",
  sourceMessageId: "message",
  fileId: "studio",
  version: 1,
  digest: "f".repeat(64),
  name: "Studio",
  description: "",
  agents: [
    { name: "Luma", handle: "luma", role: "Director", appearance: look, skills: ["pacing"] },
    { name: "Cadu", handle: "cadu", role: "Editor", appearance: look, skills: [] },
  ],
  mcps: [{ connector: "notion", url: "https://mcp.notion.com/mcp", label: "Notion", why: "Read.", agents: ["luma"] }],
  plugins: [{ plugin: "heygen", agent: "cadu", why: "Record." }],
  schedules: [],
  totals: { skills: 1, pages: 0, columns: 0, tasks: 0, routines: 0, scripts: 0 },
};
const choosing = (patch: Partial<PackageChoice>): PackageChoice => ({ ...ALL_IN, ...patch });

test("nothing chosen sends nothing, and the card is the package as it came", () => {
  expect(packageChoices(card, ALL_IN, new Set())).toEqual({});
  expect(chosenPackage(card, ALL_IN, new Set())).toEqual(card);
});

test("a renamed agent's @ follows its name and an @ taken here, or by one before it, gets the first free one", () => {
  const choice = choosing({ edits: { luma: { name: "Cadu", role: "  " } } });
  const as = agentsAs(card.agents, choice, new Set());
  // Luma takes cadu first, so the package's Cadu moves on, as the server does.
  expect([...as.values()]).toEqual([
    { name: "Cadu", role: "Director", handle: "cadu" },
    { name: "Cadu", role: "Editor", handle: "cadu-2" },
  ]);
  expect(packageChoices(card, choice, new Set())).toEqual({
    edits: { luma: { name: "Cadu", handle: "cadu" }, cadu: { handle: "cadu-2" } },
  });
  expect(agentsAs(card.agents, ALL_IN, new Set(["luma"])).get("luma")?.handle).toBe("luma-2");
});

test("an agent left out takes no @, sends no edit, and its requests leave the card", () => {
  const choice = choosing({ skip: ["cadu"], edits: { luma: { name: "Cadu" }, cadu: { name: "Ana" } } });
  expect(agentsAs(card.agents, choice, new Set()).get("luma")?.handle).toBe("cadu");
  expect(packageChoices(card, choice, new Set())).toEqual({
    skip: ["cadu"],
    edits: { luma: { name: "Cadu", handle: "cadu" } },
  });
  const chosen = chosenPackage(card, choice, new Set());
  expect(chosen.agents.map((a) => a.handle)).toEqual(["cadu", "ana"]);
  expect(chosen.mcps?.[0]?.agents).toEqual(["cadu"]);
  expect(chosen.plugins).toEqual([]);
});

test("instructions go as written, an emptied one as the package's, and the items left out by their place", () => {
  const choice = choosing({
    edits: { cadu: { instructions: "  Cut it short.  " }, luma: { instructions: " " } },
    skills: [0],
    noBoard: true,
    routines: [1],
  });
  expect(packageChoices(card, choice, new Set())).toEqual({
    edits: { cadu: { instructions: "Cut it short." } },
    skills: [0],
    noBoard: true,
    routines: [1],
  });
});

test("a renamed agent's @ moves in the package's texts, in one pass, never in an email, a link or code", () => {
  const as = agentsAs(card.agents, choosing({ edits: { luma: { name: "Cadu" } } }), new Set());
  const renames = packageRenames(as, ALL_IN);
  expect([...renames]).toEqual([
    ["luma", "cadu"],
    ["cadu", "cadu-2"],
  ]);
  expect(renameMentions("@Luma hands off to @cadu.", renames)).toBe("@cadu hands off to @cadu-2.");
  expect(renameMentions("luma@example.com, https://example.com/@luma, `@luma` and @lumax stay", renames)).toBe(
    "luma@example.com, https://example.com/@luma, `@luma` and @lumax stay",
  );
  expect(renameMentions("@lumaé stays", renames)).toBe("@lumaé stays");
});
