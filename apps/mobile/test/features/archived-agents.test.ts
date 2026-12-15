import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "..", "src");
const src = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("an archived agent, on the phone too", () => {
  test("an archived agent comes back from Agentes, as on the web's Equipe", () => {
    const screen = src("features/agents/AgentsScreen.tsx");
    expect(screen).toContain("useUnarchiveAgent");
    expect(screen).toContain('t("team.restore")');
    expect(screen).toContain("chooseAction(");
  });
});

describe("archiving an agent on the phone, as the web's dialog", () => {
  test("the long press asks first in a sheet: nothing is archived from the menu itself", () => {
    const menus = src("features/channel-sectors/menus.tsx");
    expect(menus).toContain("sheet.open(<ArchiveAgentSheet agent={agent} onDone={() => sheet.close()} />)");
    expect(menus).not.toContain("useArchiveAgent");
  });

  test("each group that would stop has who takes over on a row of its own, under the group's row", () => {
    const sheet = src("features/agents/ArchiveAgentSheet.tsx");
    // The group's row (its title, the count at its end, names under it), then the choice's own row in the same list.
    const list = sheet.slice(sheet.indexOf("<GroupedList key={key}>"), sheet.indexOf("</GroupedList>"));
    expect(list.indexOf("label={title}")).toBeLessThan(list.indexOf('{"choice" in after ? after.choice : null}'));
    expect(list).toContain("figure: true");
    // What happens to a group nobody chooses for goes under its words, never beside the title.
    expect(list).toContain("belowText: outcome");
    expect(sheet).toContain("pickOne({");
    expect(sheet).toContain("archiveChoices(choice)");
    expect(sheet).toContain('t("agentPage.undo")');
  });
});
