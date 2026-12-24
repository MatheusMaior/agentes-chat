import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * A list where only some rows open a menu: a row without the three dots kept its buttons at the row's end, where the
 * dots stand on the others, so the members' message buttons zigzagged down the list. A row now keeps the dots' room
 * (`moreRoom`) while any row of its list has them.
 */
const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

/*
 * Members on the phone: the message button and the three dots weren't buttons, a tap on a person opened a sheet the app
 * drew instead of the conversation, and that sheet matched none of the system's menus the bars open. A tap on a person
 * now opens the conversation, and the row ends in one "…" that is a button, opening the system's menu with Chat
 * first.
 */
describe("a person's row on Members", () => {
  const row = src("ui/Grouped.tsx");
  const menu = src("ui/RowMenu.tsx");

  /*
   * On the phone a tap on the "…" opened the person's conversation: the SwiftUI menu sat inside the row's press. On
   * iOS the row now keeps only the "…"'s room, and the menu is drawn over that room as a sibling of the press.
   */
  test('on iOS the "…" lies over the row, outside its press', () => {
    expect(row).toContain("const menuOver = !ANDROID && Boolean(actions?.items.length);");
    expect(row).toContain(
      "<View ref={menuRoom} onLayout={placeMenu} style={[styles.menu, buttonOnLine, ROW_MENU_ROOM]} />",
    );
    expect(row).toMatch(/<View ref=\{rowBox\} onLayout=\{placeMenu\}>\s*\{row\}\s*<View/);
    expect(row).toContain("menuRoom.current?.measureLayout(box, (left, top) =>");
    expect(row).toContain('pointerEvents={disabled || !menuAt ? "none" : "auto"}');
    expect(menu).toContain("export const ROW_MENU_ROOM = { width: TOUCH, height: TOUCH, marginRight:");
  });
});
