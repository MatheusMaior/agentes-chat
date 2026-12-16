import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * A list where only some rows open a menu: a row without the three dots kept its buttons at the row's end, where the
 * dots stand on the others, so the members' message buttons zigzagged down the list. A row now keeps the dots' room
 * (`moreRoom`) while any row of its list has them.
 */
const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

describe("a row's buttons stay in one column when only some rows have the three dots", () => {
  const row = src("ui/Grouped.tsx");

  test("GroupedRow keeps the dots' room, an empty box of their size on the label's line", () => {
    expect(row).toContain("moreRoom?: boolean;");
    expect(row).toContain("  moreRoom = false,");
    expect(row).toMatch(
      /\) : moreRoom \? \(\s*<View style=\{\[onLine\(MORE_GLYPH\), styles\.moreRoom\]\} \/>\s*\) : null\}/,
    );
    expect(row).toContain("moreRoom: { width: MORE_GLYPH, height: MORE_GLYPH },");
    // The dots themselves are that box: the glyph is drawn `size` by `size` on both platforms.
    expect(row).toContain('<Icon name="more" size={MORE_GLYPH} color={quiet} />');
    expect(src("ui/Icon.tsx")).toContain("<Svg width={size} height={size}");
  });
});

/*
 * Members on the phone: the message button and the three dots weren't buttons, a tap on a person opened a sheet the app
 * drew instead of the conversation, and that sheet matched none of the system's menus the bars open. A tap on a person
 * now opens the conversation, and the row ends in one "…" that is a button, opening the system's menu with Chat
 * first.
 */
describe("a person's row on Members", () => {
  const page = src("features/members/MembersPage.tsx");
  const row = src("ui/Grouped.tsx");
  const menu = src("ui/RowMenu.tsx");

  test("a tap opens the conversation with anyone else; one's own row has none", () => {
    expect(page).toContain("{...(mine ? {} : { onPress: () => onMessage(m) })}");
    expect(page).not.toContain('buttons: [{ icon: "chat"');
    expect(page).not.toContain("chooseAction(");
  });

  test("the row's menu holds Chat first, then Roles, then Remove or Leave in red", () => {
    expect(page).toContain(
      '{ icon: "chat" as const, label: t("members.talk"), onPress: () => onMessage(m), section: "main" }',
    );
    expect(page).toContain('destructive: a !== "roles",');
    expect(page).toContain('section: a === "roles" ? "main" : "out",');
    expect(page).toContain("actions={{");
  });

  test("the row's \"…\" is the system's menu from a button of its own, never the row's press", () => {
    expect(row).toContain("actions?: RowMenuProps;");
    expect(row).toContain("onStartShouldSetResponder={() => true}");
    expect(menu).toContain("<swift.Menu");
    expect(menu).toContain('menuStyle("button"), buttonStyle("plain"), menuIndicator("hidden")');
    // A quiet filled circle of 32, never the 44-point glass bubble iOS 26 drew: glass only over a picture.
    const rowStart = menu.indexOf("    : [\n        font({ size: SYMBOL.size");
    const rowFace = menu.slice(rowStart, menu.indexOf("      ];\n", rowStart));
    expect(rowFace).toContain("background(withAlpha(colors.ink, FILL_ALPHA), shapes.circle()),");
    expect(rowFace).not.toContain("glassEffect(");
    expect(menu).toContain("const CIRCLE = 32;");
    // Android opens Material 3's menu from an icon button, as a bar's "…" does.
    expect(menu).toContain("<BarMenu");
  });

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
