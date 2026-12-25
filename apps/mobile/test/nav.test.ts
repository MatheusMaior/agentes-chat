import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { androidTabLabels } from "../src/features/tabs/logic";
import {
  AGAIN_MS,
  androidStackProps,
  androidTabBadge,
  contrastRatio,
  endOnce,
  needsHeaderBlur,
  onePerTap,
  pushAnimation,
  pushOnce,
  TAB_BADGE,
  tabBadge,
} from "../src/lib/nav";
import { coverGone, coverTransform, PARALLAX, progress } from "../src/lib/parallax";
import { ICONS } from "../src/ui/icons.data";
import { appColors } from "../src/ui/palette";
import { parseTabGlyphKey, TAB_GLYPHS, tabGlyphKey, tabGlyphSvg } from "../src/ui/tabGlyphs";

describe("native navigation helpers", () => {
  test("tab badge: hidden at zero, the count, then 99+", () => {
    expect(tabBadge(0)).toBeUndefined();
    expect(tabBadge(-3)).toBeUndefined();
    expect(tabBadge(Number.NaN)).toBeUndefined();
    expect(tabBadge(1)).toBe("1");
    expect(tabBadge(99)).toBe("99");
    expect(tabBadge(100)).toBe("99+");
  });

  test("header blur only on iOS before Liquid Glass (26)", () => {
    expect(needsHeaderBlur("ios", "18.4")).toBe(true);
    expect(needsHeaderBlur("ios", "26.0")).toBe(false);
    expect(needsHeaderBlur("ios", "27.1")).toBe(false);
    expect(needsHeaderBlur("android", 35)).toBe(false);
    expect(needsHeaderBlur("ios", "unknown")).toBe(false);
  });

  test("a pushed screen comes from the right on both systems, and fades in with less motion", () => {
    expect(pushAnimation("ios", false)).toBe("slide_from_right");
    expect(pushAnimation("android", false)).toBe("ios_from_right");
    expect(pushAnimation("ios", true)).toBe("fade");
    expect(pushAnimation("android", true)).toBe("fade");
  });

  test("contrast ratio: WCAG values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#777777")).toBeCloseTo(1, 5);
  });

  test("tab badge colors: white text is legible on the badge (iOS draws it white)", () => {
    expect(TAB_BADGE.text).toBe("#ffffff");
    expect(contrastRatio(TAB_BADGE.background, TAB_BADGE.text)).toBeGreaterThanOrEqual(4.5);
  });

  test("Android's tab badge is Material's: the theme's error color, its text legible in both themes", () => {
    for (const scheme of ["light", "dark"] as const) {
      const colors = appColors(scheme);
      const badge = androidTabBadge(scheme, colors);
      expect(badge.background).toBe(colors.danger);
      expect(contrastRatio(badge.background, badge.text)).toBeGreaterThanOrEqual(4.5);
    }
    expect(androidTabBadge("light", appColors("light")).text).toBe("#ffffff");
    expect(androidTabBadge("dark", appColors("dark")).text).toBe(appColors("dark").bg);
    // The bar hands it to Material's navigation bar on Android; iOS keeps its fixed red.
    const bar = readFileSync(join(import.meta.dir, "../src/features/tabs/SystemTabBar.tsx"), "utf8");
    expect(bar).toContain("badge: androidTabBadge(scheme, colors),");
    expect(bar).toContain("badge: TAB_BADGE,");
    expect(bar).toContain("badgeBackgroundColor={look.badge.background}");
    expect(bar).toContain("badgeTextColor={look.badge.text}");
  });

  test("Android tab labels follow the user's size without running into the next tab", () => {
    const colors = appColors("dark", "android");
    for (const [width, scale, size] of [
      [64, 0.9, 10.8],
      [64, 2, 12],
      [72, 1.1, 13.2],
      [72, 2, 13.5],
      [100, 2, 15.6],
    ] as const) {
      const labels = androidTabLabels(colors, width, scale);
      expect(labels.default.fontSize * scale).toBeCloseTo(size);
      expect(labels.selected.fontSize).toBe(labels.default.fontSize);
    }
  });
});

describe("cover parallax", () => {
  test("progress clamps to 0..1", () => {
    expect(progress(-10, 0, 40)).toBe(0);
    expect(progress(20, 0, 40)).toBe(0.5);
    expect(progress(80, 0, 40)).toBe(1);
    expect(progress(5, 10, 10)).toBe(0);
    expect(progress(10, 10, 10)).toBe(1);
  });

  test("at rest the cover doesn't move", () => {
    expect(coverTransform(0, 300)).toEqual({ translateY: 0, scale: 1 });
  });

  test("scrolled up, the cover lags behind the content", () => {
    expect(coverTransform(100, 300)).toEqual({ translateY: 100 * PARALLAX, scale: 1 });
    // Capped at the cover's height.
    expect(coverTransform(5000, 300)).toEqual({ translateY: 300 * PARALLAX, scale: 1 });
  });

  test("pulled down, the cover grows from its bottom edge to fill the gap", () => {
    const h = 300;
    const pull = 60;
    const t = coverTransform(-pull, h);
    expect(t.scale).toBeCloseTo((h + pull) / h, 6);
    // Scaled around its center and moved up: the bottom stays, the top rises by the pull.
    const bottom = h / 2 + (h / 2) * t.scale + t.translateY;
    const top = h / 2 - (h / 2) * t.scale + t.translateY;
    expect(bottom).toBeCloseTo(h, 6);
    expect(top).toBeCloseTo(-pull, 6);
  });

  test("the cover is gone once its last line has left by the top, later than the content's", () => {
    expect(coverGone(0, 300)).toBe(false);
    expect(coverGone(-80, 300)).toBe(false);
    expect(coverGone(300, 300)).toBe(false);
    expect(coverGone(449, 300)).toBe(false);
    expect(coverGone(450, 300)).toBe(true);
    expect(coverGone(5000, 300)).toBe(true);
    // Not measured yet: nothing is gone.
    expect(coverGone(500, 0)).toBe(false);
  });

  test("no size or a bad offset: no transform", () => {
    expect(coverTransform(-50, 0)).toEqual({ translateY: 0, scale: 1 });
    expect(coverTransform(Number.NaN, 300)).toEqual({ translateY: 0, scale: 1 });
  });
});

describe("tab glyphs", () => {
  test("five tabs: Conversas, Drive, Agentes, Caixa and Buscar", () => {
    expect([...TAB_GLYPHS]).toEqual(["chats", "drive", "agents", "activity", "search"]);
  });

  test("every glyph in both states is a 24×24 SVG with finite numbers", () => {
    for (const glyph of TAB_GLYPHS) {
      for (const selected of [false, true]) {
        const svg = tabGlyphSvg(glyph, selected, "#000");
        expect(
          svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">'),
        ).toBe(true);
        expect(svg.endsWith("</svg>")).toBe(true);
        expect(svg).not.toContain("NaN");
        expect(svg).not.toContain("undefined");
      }
    }
  });

  test("outline when unselected, filled when selected", () => {
    for (const glyph of TAB_GLYPHS.filter((g) => g !== "search")) {
      const outline = tabGlyphSvg(glyph, false, "#000");
      const filled = tabGlyphSvg(glyph, true, "#000");
      expect(outline).not.toBe(filled);
      expect(outline).toContain('fill="none"');
      expect(filled).toContain('fill="#000"');
    }
  });

  test("the selected agent is a solid body with the eyes cut out", () => {
    const svg = tabGlyphSvg("agents", true, "#000");
    expect(svg).toContain('fill-rule="evenodd"');
    // Body plus two eyes: three closed subpaths in one path.
    expect(svg.match(/Z/g)?.length).toBe(3);
  });

  test("Drive: the line icons' folder, a line when unselected and solid out to its edge when selected", () => {
    const folder = ICONS.drive[0];
    if (folder?.t !== "path") throw new Error("the drive icon is a path");
    const outline = tabGlyphSvg("drive", false, "#000");
    const filled = tabGlyphSvg("drive", true, "#000");
    for (const svg of [outline, filled]) {
      expect(svg.match(/<path /g)?.length).toBe(1);
      expect(svg).toContain(`d="${folder.d}"`);
      expect(svg).toContain('stroke="#000" stroke-width="1.7"');
    }
    expect(outline).toContain('fill="none"');
    expect(filled).toContain('fill="#000"');
    expect(filled).not.toContain('fill="none"');
  });

  test("Caixa: an inbox's tray, its lower half solid when selected", () => {
    const outline = tabGlyphSvg("activity", false, "#000");
    const filled = tabGlyphSvg("activity", true, "#000");
    for (const svg of [outline, filled]) expect(svg.match(/<path /g)?.length).toBe(2);
    expect(outline).not.toContain('fill="#000"');
    // The same tray either way: only what is under the lip fills.
    const body = outline.match(/ d="([^"]+)"/)?.[1] as string;
    expect(filled).toContain(`d="${body}" fill="none"`);
    expect(filled.match(/fill="#000"/g)?.length).toBe(1);
  });

  test("Buscar: the magnifier, never filled, bolder when selected", () => {
    const outline = tabGlyphSvg("search", false, "#000");
    const bold = tabGlyphSvg("search", true, "#000");
    expect(outline).toContain("<circle ");
    expect(bold).not.toContain('fill="#000"');
    expect(outline).toContain('stroke-width="1.7"');
    expect(bold).toContain('stroke-width="2.3"');
  });

  test("glyph keys round-trip and reject unknown names", () => {
    for (const glyph of TAB_GLYPHS) {
      for (const selected of [false, true]) {
        expect(parseTabGlyphKey(tabGlyphKey(glyph, selected))).toEqual({ glyph, selected });
      }
    }
    expect(parseTabGlyphKey("house")).toBeNull();
    expect(parseTabGlyphKey("house.selected")).toBeNull();
  });
});

describe("a quick double tap opens a screen once", () => {
  test("the same screen pushed again within a moment goes once; another screen, or the same later, goes", () => {
    let now = 1000;
    const pushed: unknown[] = [];
    const push = pushOnce(
      (to: unknown) => pushed.push(to),
      () => now,
    );
    push("/chat/c1");
    now += 120;
    push("/chat/c1");
    expect(pushed).toEqual(["/chat/c1"]);
    push("/agent/a1");
    expect(pushed).toEqual(["/chat/c1", "/agent/a1"]);
    now += AGAIN_MS;
    push("/agent/a1");
    expect(pushed).toEqual(["/chat/c1", "/agent/a1", "/agent/a1"]);
    // The same path with other params is another screen.
    push({ pathname: "/chat/[channelId]", params: { channelId: "c1" } });
    push({ pathname: "/chat/[channelId]", params: { channelId: "c2" } });
    expect(pushed).toHaveLength(5);
  });

  test("a screen that saves and closes takes one press until it is gone, and another only once a save failed", async () => {
    let locked = false;
    let saves = 0;
    let closed = 0;
    const end = endOnce((on) => {
      locked = on;
    });
    const press = (went: boolean) =>
      end(
        async () => {
          saves++;
          return went;
        },
        () => {
          closed++;
        },
      );
    await press(false);
    expect({ saves, closed, locked }).toEqual({ saves: 1, closed: 0, locked: false });
    // Pressed twice as it saves, then again while a slow phone still shows it.
    await Promise.all([press(true), press(true)]);
    await press(true);
    expect({ saves, closed, locked }).toEqual({ saves: 2, closed: 1, locked: true });
  });

  test("a tap that makes a file and opens it makes one, until its screen is in; what failed can be tried at once", async () => {
    let rested = () => {};
    const waits: number[] = [];
    const once = onePerTap((ms) => {
      waits.push(ms);
      return new Promise((done) => {
        rested = done;
      });
    });
    const made: string[] = [];
    let server = () => {};
    const first = once(async () => {
      await new Promise<void>((done) => {
        server = done;
      });
      made.push("one");
    });
    // The second tap of a double tap, while the server makes the first.
    await once(async () => void made.push("again"));
    server();
    await new Promise((done) => setTimeout(done));
    expect(made).toEqual(["one"]);
    // And as the file's screen comes in.
    await once(async () => void made.push("again"));
    expect(made).toEqual(["one"]);
    expect(waits).toEqual([AGAIN_MS]);
    rested();
    await first;
    // One that fails says so and holds nothing.
    await expect(once(() => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    const last = once(async () => void made.push("two"));
    await new Promise((done) => setTimeout(done));
    expect(made).toEqual(["one", "two"]);
    rested();
    await last;
  });

  test("every screen navigates with the app's router, never expo-router's own (which pushes a double tap twice)", () => {
    const root = join(import.meta.dir, "..");
    const own = join(root, "src/ui/navigation.tsx");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
      );
    const direct = [...files(join(root, "src")), ...files(join(root, "app"))].filter(
      (f) => f !== own && /import\s*\{[^}]*\brouter\b[^}]*\}\s*from\s*"expo-router"/.test(readFileSync(f, "utf8")),
    );
    expect(direct).toEqual([]);
    expect(readFileSync(own, "utf8")).toContain("export const router: typeof expoRouter = new Proxy(expoRouter");
  });
});

describe("Android pushes from the native tabs", () => {
  const tabs = { name: "(tabs)", key: "root" };
  const chat = { name: "chat/[channelId]", key: "chat" };
  const next = { name: "chat/[channelId]", key: "next" };
  const held = { stackPresentation: "transparentModal" } as const;

  test("opening a cold link keeps the native toolbar above the page, even as it changes tone", () => {
    expect(androidStackProps(false, [tabs], chat)).toEqual({});
    expect(androidStackProps(false, [tabs, chat], chat)).toEqual({});
    expect(androidStackProps(false, [tabs, chat], chat, "gray")).toEqual({ headerConfig: { backgroundColor: "gray" } });
  });

  test("the tab stays in view even when the first frame sees the previous state", () => {
    expect(androidStackProps(true, [tabs], chat)).toEqual(held);
    expect(androidStackProps(true, [tabs, chat], chat)).toEqual(held);
    expect(androidStackProps(true, [tabs, chat, next], chat)).toEqual(held);
    expect(androidStackProps(true, [tabs, chat, next], next)).toEqual({});
    expect(androidStackProps(true, [tabs, chat], next)).toEqual({});
  });

  test("painting the header preserves the native presentation and clears only the tint at the top", () => {
    const page = { name: "me/index", key: "me" };
    const headerConfig = { backgroundColor: "gray" };
    expect(androidStackProps(true, [tabs, page], page, "gray")).toEqual({ ...held, headerConfig });
    expect(androidStackProps(true, [tabs, page], page)).toEqual(held);
    expect(androidStackProps(true, [page, chat], chat, "gray")).toEqual({ headerConfig });
  });

  test("the root, restored pages, viewer and other navigators don't keep a backdrop", () => {
    expect(androidStackProps(true, undefined, chat)).toEqual({});
    expect(androidStackProps(true, [tabs], { name: chat.name })).toEqual({});
    expect(androidStackProps(true, [tabs], tabs)).toEqual({});
    expect(androidStackProps(true, [chat, next], next)).toEqual({});
    expect(androidStackProps(true, [tabs], { ...chat, params: { still: "1" } })).toEqual({});
    expect(androidStackProps(true, [tabs], { name: "images", key: "viewer" })).toEqual({});
  });
});
