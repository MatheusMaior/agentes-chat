import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundleCss,
  compare,
  coverage,
  cssSheets,
  edgesOf,
  keyOf,
  lasting,
  parseShard,
  SELF_TESTED,
  sliceOf,
} from "./check";
import {
  LIMIT,
  placeOf,
  SCROLL_TWINS,
  SETTLE_TWINS,
  SIZES,
  STUCK_TWINS,
  scoreOf,
  scrollFaults,
  sizesAsked,
  TWINS,
} from "./shifts";

describe("geometry check", () => {
  test("CI's slices of the screens: each as large as the others, together every screen once", () => {
    const screens = Array.from({ length: 10 }, (_, i) => `s${i}.html`);
    const slices = [1, 2, 3, 4].map((index) => sliceOf(screens, { index, count: 4 }));
    expect(slices.map((s) => s.length)).toEqual([3, 3, 2, 2]);
    expect(slices.flat().sort()).toEqual([...screens].sort());
    expect(sliceOf(screens, null)).toEqual(screens);
    expect(parseShard("2/4")).toEqual({ index: 2, count: 4 });
    expect(parseShard(undefined)).toBeNull();
    for (const bad of ["0/4", "5/4", "2", "a/b", "1/0"]) expect(() => parseShard(bad)).toThrow();
  });

  test("a new offender is new at its width, and words or size never make one", () => {
    const f = { rule: "edge", el: "a.ac-btn", box: "li.home-row", px: 1, text: "Abrir" };
    expect(keyOf(f, 320)).toBe("edge@320 a.ac-btn in li.home-row");
    expect(keyOf({ ...f, px: 5, text: "Responder" }, 320)).toBe(keyOf(f, 320));
    expect(keyOf(f, 1280)).not.toBe(keyOf(f, 320));
  });

  test("a finding named only by the kit's classes is keyed by its place too, so one entry can't excuse every screen", () => {
    const f = { rule: "edge", el: "button.ac-btn.ac-btn--sm", box: "section.ac-card", px: -93 };
    expect(keyOf({ ...f, at: "div.ai-panel" }, 320)).toBe(
      "edge@320 button.ac-btn.ac-btn--sm in section.ac-card at div.ai-panel",
    );
    expect(keyOf({ ...f, at: "div.home-row" }, 320)).not.toBe(keyOf({ ...f, at: "div.ai-panel" }, 320));
  });

  test("a sliver gone in a taller window was content as long as the window, not the layout: only one that stays fails", () => {
    const sliver = (el: string, box?: string) => ({ rule: "sliver", el, ...(box ? { box } : {}), px: 2 });
    const edge = { rule: "edge", el: "a.ac-btn", box: "li.home-row", px: 1 };
    const found = [sliver("main.shell__main"), sliver("div", "div.ac-menu.ac-menu--select"), edge];
    expect(lasting(found, [sliver("div", "div.ac-menu.ac-menu--select")], 1280)).toEqual([found[1], edge]);
    // Named by the box around it, a nameless one excuses no other nameless box.
    expect(keyOf(found[1] as (typeof found)[number], 320)).toBe("sliver@320 div in div.ac-menu.ac-menu--select");
  });

  test("only what the baseline doesn't know fails; what got fixed is listed", () => {
    expect(compare(["a", "b", "b"], ["b", "c"])).toEqual({ fresh: ["a"], gone: ["c"] });
  });

  test("a pair is a parent and a child with their classes, void tags closing themselves", () => {
    const edges = edgesOf('<ul class="list"><li><input class="x"><b>a</b></li></ul>');
    expect([...edges]).toEqual(["root>ul.list", "ul.list>li.", "li.>input.x", "li.>b."]);
  });

  test("an icon's tone is only its color: the icon keeps its name, and its screen makes no new pair", () => {
    const plain = '<p class="row"><svg class="ac-icon sk-a sk-b"></svg></p>';
    const toned = plain.replace("ac-icon ", "ac-icon ac-icon--faint ");
    expect([...edgesOf(toned)]).toEqual([...edgesOf(plain)]);
    const window: { geometry?: { sig: (el: object) => string } } = {};
    new Function("window", readFileSync(join(import.meta.dir, "rules.js"), "utf8"))(window);
    const svg = (className: string) => ({ tagName: "SVG", className: { baseVal: className }, matches: () => false });
    expect(window.geometry?.sig(svg("ac-icon ac-icon--faint sk-a sk-b"))).toBe("svg.ac-icon.sk-a.sk-b");
    expect(window.geometry?.sig(svg("ac-btn ac-btn--sm sk-a sk-b"))).toBe("svg.ac-btn.ac-btn--sm.sk-a");
    // A modifier that moves the icon is part of what it is.
    expect(window.geometry?.sig(svg("ac-icon ac-icon--inline ac-icon--faint"))).toBe("svg.ac-icon.ac-icon--inline");
    expect([...edgesOf('<p class="row"><svg class="ac-icon ac-icon--inline ac-icon--faint"></svg></p>')]).toEqual([
      "root>p.row",
      "p.row>svg.ac-icon ac-icon--inline",
    ]);
    expect([...edgesOf('<span class="ac-icon--orbit ac-pixspin"><i class="ac-icon--ok x"></i></span>')]).toEqual([
      "root>span.ac-icon--orbit ac-pixspin",
      "span.ac-icon--orbit ac-pixspin>i.x",
    ]);
  });

  test("sig and edgesOf leave out every tone the kit's Icon takes", () => {
    const icon = readFileSync(join(import.meta.dir, "../../packages/ui/src/icons/Icon.tsx"), "utf8");
    const tones = [...(icon.match(/type IconTone = ([^;]+);/)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]);
    expect(tones.length).toBeGreaterThan(0);
    const window: { geometry?: { sig: (el: object) => string } } = {};
    new Function("window", readFileSync(join(import.meta.dir, "rules.js"), "utf8"))(window);
    for (const tone of tones) {
      const className = `ac-icon ac-icon--${tone} sk-a`;
      expect(window.geometry?.sig({ tagName: "SVG", className: { baseVal: className }, matches: () => false })).toBe(
        "svg.ac-icon.sk-a",
      );
      expect([...edgesOf(`<svg class="${className}"></svg>`)]).toEqual(["root>svg.ac-icon sk-a"]);
    }
  });

  test("a screen that adds no new pair isn't laid out again, whatever order they came in", async () => {
    const html: Record<string, string> = {
      a: '<div class="a"><span class="c"></span></div>',
      b: '<div class="a"><span class="c"></span></div><div class="a"></div>',
      c: '<div class="a"><em></em></div>',
    };
    expect(await coverage(["c", "b", "a"], (name) => html[name] as string)).toEqual(["a", "c"]);
  });

  test("the screens picked are few, still show every pair, and don't change with the order they came in", async () => {
    const html: Record<string, string> = {
      a: "<p></p>",
      b: "<i></i>",
      c: "<p></p><i></i><b></b>",
      d: "<b></b><u></u>",
      e: "<u></u><b></b>",
    };
    const pick = (names: string[]) => coverage(names, (name) => html[name] as string);
    expect(await pick(["a", "b", "c", "d", "e"])).toEqual(["c", "d"]);
    expect(await pick(["e", "d", "c", "b", "a"])).toEqual(["c", "d"]);
  });

  test("--size: one size alone, every size without it, and no other word", () => {
    expect(sizesAsked(["--size", "phone"]).map((s) => s.name)).toEqual(["phone"]);
    expect(sizesAsked(["--transfer"])).toEqual([...SIZES]);
    for (const bad of [["--size"], ["--size", "tablet"], ["--size", "--shots"]])
      expect(() => sizesAsked(bad)).toThrow();
  });

  test("every rule the run checks has an offender and a sound twin in the fixture, the floating panes, cards' sides, icon gaps and square icon buttons too", () => {
    const fixture = readFileSync(join(import.meta.dir, "fixture.html"), "utf8");
    const rules = readFileSync(join(import.meta.dir, "rules.js"), "utf8");
    const check = readFileSync(join(import.meta.dir, "check.ts"), "utf8");
    for (const rule of ["floating", "inset", "icongap", "square"]) expect(SELF_TESTED).toContain(rule);
    for (const rule of [
      "squarecol",
      "rim",
      "inlinebase",
      "iconmid",
      "fieldwidth",
      "corner",
      "nest",
      "clip",
      "cascadeorder",
    ])
      expect(SELF_TESTED).toContain(rule);
    for (const rule of ["pagetop", "groupedge", "menuitem", "rowpad", "emptyselect", "toolorder", "toolrow", "captop"])
      expect(SELF_TESTED).toContain(rule);
    for (const rule of ["timeedge", "panefill", "bleed", "stampout", "stampover"]) expect(SELF_TESTED).toContain(rule);
    // Words squeezed beside actions, a lone main button on a phone, a notice's action under its words there, buttons 8
    // apart and never split by words before them, one height in a row, a fact on one line, Desfazer in its sentence, a
    // count that calls on someone readable on what's behind it.
    for (const rule of [
      "squeeze",
      "loneprimary",
      "noticeact",
      "btngap",
      "btnsplit",
      "toolheight",
      "factwrap",
      "undoinline",
      "hintalone",
      "countfill",
    ])
      expect(SELF_TESTED).toContain(rule);
    // A calendar item never covers another: what meets sits beside it.
    expect(SELF_TESTED).toContain("calstack");
    // An ⓘ follows its label's last word, never a line of its own under a label made a block.
    for (const twin of ["bad-hintalone", "good-hintalone--wrap"]) expect(fixture).toContain(twin);
    // A count or a dot on an icon stands on its corner, a longer count too; on a plated button it stands on the plate.
    expect(SELF_TESTED).toContain("iconmark");
    for (const twin of ["bad-iconmark", "good-iconmark--long", "bad-iconmark--dot", "good-iconmark--plated"])
      expect(fixture).toContain(twin);
    // The working line's stop is at its end before its time comes, not beside its words.
    expect(SELF_TESTED).toContain("barend");
    // A size container never shrinks below what it holds (a call bar's buttons one per line).
    expect(SELF_TESTED).toContain("collapse");
    // A task card's line of facts wraps between facts, never inside one.
    for (const twin of ["bad-factwrap--line", "good-factwrap--line"]) expect(fixture).toContain(twin);
    // A title in a row that wraps a word a line is squeezed; one long address wrapping its full lines is not.
    for (const twin of ["bad-wordwrap--row", "good-wordwrap--url"]) expect(fixture).toContain(twin);
    // A dialog's quiet line touches no bubble of the page behind it; on a bubble of its own dialog it does.
    for (const twin of ["good-quiet--layers", "bad-quiet--dialog"]) expect(fixture).toContain(twin);
    // A kit button's words sit in its label: cut by a box around it the button is named, ended by its own "…" nothing is.
    for (const twin of ["bad-clipped--label", "good-clipped--label"]) expect(fixture).toContain(twin);
    expect(rules).toContain('".ac-facts__value, .ac-factline__fact"');
    // A word broken at its syllables in a box that hyphenates (a narrow calendar item's title) is no midword.
    expect(fixture).toContain("good-midword--hyphens");
    // A name alone broken on two lines is one (an agent's card); an address of one piece wrapping its lines is not, nor
    // a word longer than any line, nor Japanese, which breaks between any two letters.
    for (const twin of [
      "bad-midword--name",
      "good-midword--name",
      "good-midword--address",
      "good-midword--long",
      "good-midword--code",
      "bad-midword--code",
      "good-midword--script",
    ])
      expect(fixture).toContain(twin);
    // The face on a menu's top that changes the photo (`MenuFace`) is no row: neither its height nor its room.
    for (const twin of ["good-menuitem--face", "good-rim--face"]) expect(fixture).toContain(twin);
    // A glyph-led action among faces wraps its line under its name: a described row's height, not an option's.
    expect(fixture).toContain("good-menuitem--glyph");
    // A select's option with no description, among ones with it, takes their height.
    for (const twin of ["bad-menuitem--even", "good-menuitem--even"]) expect(fixture).toContain(twin);
    // So does a search list's option, in a search select's `.ac-tz__list` with its search field over it or without,
    // or in a plain list, its options straight in the list or in a run of their own.
    for (const twin of ["good-menuitem--search", "good-menuitem--searchfield"]) expect(fixture).toContain(twin);
    expect(fixture).toContain("good-menuitem--tz");
    // A list opened on its chosen row, scrolled past its first.
    expect(fixture).toContain("good-menuitem--scrolled");
    for (const twin of ["bad-menuitem--ungrouped", "good-menuitem--ungrouped"]) expect(fixture).toContain(twin);
    // A search select's footer stands outside its list: a bare row there keeps a line's height beside a described one.
    expect(fixture).toContain("good-menuitem--foot");
    // A chip field grown to a second line of tokens is still the stack's height on its first.
    expect(fixture).toContain("good-fieldwidth--grown");
    // A field that grows with its words is no measure of the others.
    expect(fixture).toContain("good-fieldwidth--grows");
    for (const rule of SELF_TESTED) {
      expect(fixture).toContain(`bad-${rule}`);
      expect(fixture).toContain(`good-${rule}`);
      expect(`${rules}${check}`).toContain(`rule: "${rule}"`);
    }
  });

  test("layout shifts: a screen's score is Chromium's shifts plus the jumps, and every fixture case has its twin", () => {
    const moved = (value: number) => ({ at: 0, value, sources: ["article.ac-msg"] });
    const score = scoreOf({ entries: [moved(0.001)], jumps: [moved(0.05), moved(0.0005)] });
    expect(score.total).toBeCloseTo(0.0515, 6);
    expect(score.total).toBeGreaterThan(LIMIT);
    expect(score.worst.map((w) => [w.kind, w.value])).toEqual([
      ["jump", 0.05],
      ["shift", 0.001],
      ["jump", 0.0005],
    ]);
    expect(scoreOf({ entries: [], jumps: [] }).total).toBe(0);
    const fixture = readFileSync(join(import.meta.dir, "shifts-fixture.html"), "utf8");
    for (const twins of [TWINS, SETTLE_TWINS, STUCK_TWINS])
      for (const twin of twins) {
        expect(fixture).toContain(twin);
        expect(twins).toContain(
          twin.startsWith("bad-") ? twin.replace("bad-", "good-") : twin.replace("good-", "bad-"),
        );
      }
  });

  test("a paused script's place is its source's where the build kept a map, else the script's own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shifts-place-"));
    await Bun.write(join(dir, "loop.ts"), "\nexport function loop(turns: number) {\n  return turns.toFixed(1);\n}\n");
    const built = await Bun.build({ entrypoints: [join(dir, "loop.ts")], minify: true, sourcemap: "external" });
    const [script = "", map = ""] = await Promise.all(built.outputs.map((o) => o.text()));
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      // As the app's server: an address with no file behind it is answered with the page.
      fetch: (req) => new Response(new URL(req.url).pathname === "/loop.js.map" ? map : "<!doctype html>"),
    });
    try {
      const at = (name: string) => {
        const location = { scriptId: "1", lineNumber: 0, columnNumber: script.indexOf(".toFixed") };
        return placeOf({ functionName: "a", location }, `http://127.0.0.1:${server.port}/${name}`);
      };
      expect(await at("loop.js")).toMatch(/^a \(.*loop\.ts:3\)$/);
      expect(await at("bare.js")).toBe(`a (bare.js:1:${script.indexOf(".toFixed") + 1})`);
      // A script that names itself by something that isn't an address.
      const named = { functionName: "a", location: { scriptId: "1", lineNumber: 0 } };
      expect(await placeOf(named, "evalmachine")).toBe("a (evalmachine:1:1)");
    } finally {
      server.stop(true);
    }
  });

  test("scrolling: rows moving by themselves and older pages asked too late fail anywhere, rows drawn late only with no anchoring", () => {
    const still = { off: 0, worst: 0, wall: 0, resized: 0, frames: 900 };
    expect(scrollFaults(still, true)).toEqual([]);
    expect(scrollFaults({ ...still, off: 476, worst: 416 }, false)).toEqual([
      "rows on screen moved 476 px by themselves (at most 416 px in a frame)",
    ]);
    // An ask answered before a 60 frames a second scroll reaches the top passes however many frames the runner waited.
    const early = { top: 2232, ms: 157, drawn: 59, lead: 620 };
    expect(scrollFaults({ ...still, wall: 24, asks: [early] }, false)).toEqual([]);
    expect(scrollFaults({ ...still, wall: 24, asks: [] }, false)).toEqual([
      "waited 24 frames at the top and never asked for older messages",
    ]);
    expect(scrollFaults({ ...still, asks: [early, { top: 0, ms: 160, drawn: 3, lead: 0 }] }, false)).toEqual([
      "older messages asked for 0 px from the top, answered in 160 ms: the scroll reaches the top in 0 ms",
    ]);
    expect(scrollFaults({ ...still, asks: [{ top: 300, ms: 157, drawn: 3, lead: 83 }] }, true)).toEqual([
      "older messages asked for 300 px from the top, answered in 157 ms: the scroll reaches the top in 83 ms",
    ]);
    // Chromium draws a skipped row before it reaches the screen and anchors the list: only its height changed.
    expect(scrollFaults({ ...still, resized: 238 }, false)).toEqual([]);
    expect(scrollFaults({ ...still, resized: 238 }, true)).toEqual([
      "238 times a row changed height as it came into view",
    ]);
    expect(scrollFaults({ ...still, whole: 260 }, true)).toEqual(["260 rows laid out once and never skipped again"]);
    const fixture = readFileSync(join(import.meta.dir, "shifts-fixture.html"), "utf8");
    for (const twin of SCROLL_TWINS) {
      expect(fixture).toContain(twin);
      expect(SCROLL_TWINS).toContain(
        twin.startsWith("bad-") ? twin.replace("bad-", "good-") : twin.replace("good-", "bad-"),
      );
    }
  });

  test("a captured toolbar stacks where the app's does: rules.js measures one row as Toolbar.tsx's fitsOneRow", () => {
    const rules = readFileSync(join(import.meta.dir, "rules.js"), "utf8");
    const toolbar = readFileSync(join(import.meta.dir, "../../packages/ui/src/components/Toolbar.tsx"), "utf8");
    for (const part of [
      'display !== "none"',
      ".columnGap",
      'classList.contains("ac-toolbar__search")',
      ".minWidth",
      "p.getBoundingClientRect().width",
      "need <= bar.clientWidth + 0.5",
    ]) {
      expect(rules).toContain(part);
      expect(toolbar).toContain(part);
    }
    // Stacked, the top row keeps the search at its floor beside the actions, or the search takes it alone (`split`).
    for (const part of [
      'querySelector(":scope > .ac-toolbar__actions")',
      "floor + gap + actions.getBoundingClientRect().width <= bar.clientWidth - 0.5",
      '"data-stack", topRowFits(',
    ]) {
      expect(rules).toContain(part);
      expect(toolbar).toContain(part);
    }
    expect(rules).toMatch(/detect\(.*\) \{\s*stackToolbars\(\);/);
    expect(rules).toMatch(/styles\(\) \{\s*stackToolbars\(\);/);
  });

  test("the reverse CSS order holds the same sheets: the page sheets backwards, then the app's entry last", () => {
    const app = cssSheets("app");
    const reverse = cssSheets("reverse");
    expect(app[0]).toBe("src/styles.css");
    expect(reverse.at(-1)).toBe("src/styles.css");
    expect([...reverse].sort()).toEqual([...app].sort());
    expect(reverse.slice(0, -1)).toEqual(app.slice(1).reverse());
    expect(app.length).toBeGreaterThan(10);
  });

  test("cascadeorder's twin sheets: a tie that flips with the order, and a layered rule that loses either way", () => {
    const a = readFileSync(join(import.meta.dir, "fixture-a.css"), "utf8");
    const b = readFileSync(join(import.meta.dir, "fixture-b.css"), "utf8");
    expect(a).toMatch(/\.bad-cascadeorder \{\s*padding-left: 4px;/);
    expect(a).toMatch(/@layer base \{\s*\.good-cascadeorder \{\s*padding-left: 4px;/);
    expect(b).toMatch(/\.bad-cascadeorder \{\s*padding-left: 8px;/);
    expect(b).toMatch(/\.good-cascadeorder \{\s*padding-left: 8px;/);
  });

  test("the check's CSS keeps the kit and the app's base sheets in their layer, as the build does", async () => {
    const out = mkdtempSync(join(tmpdir(), "geometry-css-"));
    const css = readFileSync(join(out, await bundleCss(out)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const blocks: [string, number, number][] = [];
    for (const m of css.matchAll(/@layer\s+([\w-]+)\s*\{/g)) {
      let depth = 0;
      let end = m.index + m[0].length - 1;
      for (; end < css.length; end++) {
        if (css[end] === "{") depth++;
        else if (css[end] === "}" && --depth === 0) break;
      }
      blocks.push([m[1] as string, m.index, end]);
    }
    const layerOf = (selector: RegExp) => {
      const at = css.search(selector);
      expect(at).toBeGreaterThanOrEqual(0);
      return blocks.find(([, start, end]) => at > start && at < end)?.[0];
    };
    expect(layerOf(/\n\s*\.ac-card\s*\{/)).toBe("base");
    expect(layerOf(/\n\s*\.page-title\s*\{/)).toBe("base");
    expect(layerOf(/\n\s*\.roles-list\s*\{/)).toBeUndefined();
  });
});

describe("the baseline only shrinks", () => {
  test("an entry added under an old rule fails; a new rule's starting debt and an accepted entry pass", async () => {
    const { acceptedIn, rulesIn, unexplained } = await import("./baseline-shrinks");
    const rules = rulesIn("  const rules = {\n    edge(out) {\n    },\n    pad(out) {\n");
    expect([...rules]).toEqual(["edge", "pad"]);
    const accepted = acceptedIn("fix(web): a thing\n\ngeometry-accept: pad@320 span.x in div.y\n");
    const base = ["edge@1280 a.b in c.d"];
    const now = [...base, "edge@320 a.b in c.d", "pad@320 span.x in div.y", "formfill@1280 div.x in div.y"];
    expect(unexplained(base, now, rules, accepted)).toEqual(["edge@320 a.b in c.d"]);
    expect(unexplained(now, base, rules, new Set())).toEqual([]);
  });

  test("an entry whose element only gained or lost a kit modifier is renamed, not added", async () => {
    const { unexplained } = await import("./baseline-shrinks");
    const rules = new Set(["captop", "edge"]);
    const base = ["captop@1280 span.ac-avatar.ac-avatar--agent in a.team-who", "edge@320 a.b in c.d"];
    const renamed = [
      "captop@1280 span.ac-avatar.ac-avatar--agent.ac-avatar--fill in a.team-who",
      "edge@320 a.b in c.d",
    ];
    expect(unexplained(base, renamed, rules, new Set())).toEqual([]);
    // Kept beside the old entry, or moved to another box, it is a new offender.
    expect(unexplained(base, [...base, renamed[0] as string], rules, new Set())).toEqual([renamed[0]]);
    const moved = "captop@1280 span.ac-avatar.ac-avatar--fill in a.team-row";
    expect(unexplained(base, [moved, "edge@320 a.b in c.d"], rules, new Set())).toEqual([moved]);
  });

  test("a gained modifier that pushes the app's class out of the three-class name is still a rename", async () => {
    const { unexplained } = await import("./baseline-shrinks");
    const rules = new Set(["pad", "clip"]);
    const base = ["pad@1280 button.ac-btn.ac-btn--sm.cmp-take"];
    const ghost = "pad@1280 button.ac-btn.ac-btn--ghost.ac-btn--sm at div.cmp-row";
    const renamed: [string, string][] = [];
    expect(unexplained(base, [ghost], rules, new Set(), renamed)).toEqual([]);
    expect(renamed).toEqual([[base[0], ghost]]);
    // and back again
    expect(unexplained([ghost], base, rules, new Set())).toEqual([]);
    // Two new entries cannot both claim one removed entry.
    const outline = "pad@1280 button.ac-btn.ac-btn--outline.ac-btn--sm at div.cmp-row";
    expect(unexplained(base, [ghost, outline], rules, new Set())).toEqual([outline]);
    // A modifier on the box renames too.
    const roles = "clip@320 div.roles-row in div.ac-list.ac-list--settled.roles-list";
    expect(unexplained([roles], [roles.replace("--settled", "--settled.ac-list--x")], rules, new Set())).toEqual([]);
    expect(
      unexplained([roles], ["clip@320 div.roles-row in div.ac-list.ac-list--x.roles-list"], rules, new Set()),
    ).toEqual([]);
    // A name left a bare tag without its modifiers names nothing.
    const orbit = "clip@320 span.ac-icon--orbit in div.foo";
    const chip = "clip@320 span.ac-chip--x in div.foo";
    expect(unexplained([orbit], [chip], rules, new Set())).toEqual([chip]);
    // Another app class is another element.
    expect(unexplained(base, ["pad@1280 button.ac-btn.ac-btn--sm.cmp-drop"], rules, new Set())).toEqual([
      "pad@1280 button.ac-btn.ac-btn--sm.cmp-drop",
    ]);
  });
});
