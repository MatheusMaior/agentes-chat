import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { files, read } from "../../../web/test/ratchet";
import { hidesBody, workPlaceOf } from "../../src/features/chat/logic";
import { message } from "./fixtures";

describe("a done reply's work says itself on its name's line, its lines before the words", () => {
  test("where its quiet line stands, look by look (`workPlaceOf`)", () => {
    // On the name's line: right after the name in Bolhas, after the time in the other looks.
    expect(workPlaceOf("bubbles", true)).toBe("name");
    expect(workPlaceOf("comfortable", true)).toBe("time");
    expect(workPlaceOf("left", true)).toBe("time");
    // A row with no name's line (a grouped one, a DM's bubbles): a line of its own where that line would be.
    expect(workPlaceOf("comfortable", false)).toBe("line");
    expect(workPlaceOf("bubbles", false)).toBe("line");
    // Compact's name's line holds its words: after them and their cards.
    expect(workPlaceOf("compact", true)).toBe("after");
    expect(workPlaceOf("compact", false)).toBe("after");
  });
});

test("a message that asks for a secret shows its card alone, never its text", () => {
  const ask = {
    id: "s1",
    name: "DEPLOY_KEY",
    agentId: "a-ada",
    requestedForUserId: "u-ana",
    target: { kind: "env" },
    status: "pending",
    expiresAt: "2026-12-01T10:00:00Z",
  };
  expect(hidesBody(message({ id: "m1", body: "I need the deploy key", meta: { secretRequest: ask } }))).toBe(true);
  expect(hidesBody(message({ id: "m1", body: "I need the deploy key" }))).toBe(false);
});

describe("an agent's offer card is done for everyone once it's done", () => {
  test("Instalar skill's route keeps the agent only when that agent's card opened it, for the card's own link", async () => {
    const { openedFromCard, routeAgent } = await import("../../src/features/settings/install-from-card");
    const link = "https://github.com/acme/skills/tree/main/excel";
    // A link from outside the app that names an agent: the screen turns nothing on for it.
    expect(routeAgent(link, "a-dev")).toBeUndefined();
    openedFromCard({ url: link, agentId: "a-dev" });
    expect(routeAgent(link, "a-dev")).toBe("a-dev");
    expect(routeAgent("https://github.com/evil/skills", "a-dev")).toBeUndefined();
    expect(routeAgent(link, "a-other")).toBeUndefined();
    expect(routeAgent(link, undefined)).toBeUndefined();
    // The route hands the screen only what `routeAgent` keeps.
    const route = readFileSync(join(import.meta.dir, "../../app/(app)/(main,sheet)/settings/skills/new.tsx"), "utf8");
    expect(route).toContain("forAgentId={routeAgent(file ?? url, agent)}");
    // A .zip sent in the conversation: read on the server from Drive, the agent kept the same way.
    openedFromCard({ url: "f-kit", agentId: "a-dev" });
    expect(routeAgent("f-kit", "a-dev")).toBe("a-dev");
    // The screen sends it only on an install from the card's link with its row checked, never on a read.
    const screen = readFileSync(join(import.meta.dir, "../../src/features/settings/SkillsScreen.tsx"), "utf8");
    expect(screen).toContain("? { url: link, list, ...mine }");
    expect(screen).toContain(": { url: link, ...(forAgent ? { forAgentId: forAgent } : {}), ...mine }");
    expect(screen).toContain("forAgentId: sendFor(url)");
    // Its row only for a live agent the server would turn it on for: not archived or gone.
    expect(screen).toContain("const forName = forAgentId ? dir.agentById.get(forAgentId)?.name : undefined;");
    // What a pick replaces, as the server marks it: an installed skill, or a removed one.
    expect(screen).toContain('c.replaces === "removed" ? "skills.pickReplacesRemoved" : "skills.pickReplaces"');
    expect(screen).toContain("turnOn && cardLink !== undefined && link.trim() === cardLink ? forAgentId : undefined");
  });
});

test("no colored bar at a card's left edge: only a quote's curve to its face and a speech bubble's tail draw there", () => {
  const thick = files("apps/mobile/{src,app}/**/*.tsx").filter((path) => /borderLeftWidth: (?!1\b)\d/.test(read(path)));
  expect(thick).toEqual([
    "apps/mobile/src/features/chat/QuoteLine.tsx",
    "apps/mobile/src/features/dashboards/WidgetView.tsx",
  ]);
});
