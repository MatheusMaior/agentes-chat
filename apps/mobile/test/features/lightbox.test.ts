import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AT_REST,
  CLOSE_DISTANCE,
  fitIn,
  frameAt,
  PULL_MIN_SCALE,
  pullCloses,
  pulledPlacement,
  restingFrame,
  rubberBand,
  shownBox,
} from "../../src/features/lightbox/geometry";
import { freshLink, TILE_LINK_MS } from "../../src/features/lightbox/link";
import { focusedScreenKey } from "../../src/features/lightbox/screen";
import { keyedStack } from "../../src/features/lightbox/tiles";

const SRC = join(import.meta.dir, "../../src");
const src = (path: string) => readFileSync(join(SRC, path), "utf8");
const screen = { x: 0, y: 0, width: 400, height: 800 };

/** Where the window's middle and size land on the screen for a frame (the area moved and scaled about its middle). */
function windowOnScreen(frame: ReturnType<typeof frameAt>, area: typeof screen, aspect: number) {
  const whole = fitIn(aspect, area);
  return {
    x: area.x + area.width / 2 + frame.translateX,
    y: area.y + area.height / 2 + frame.translateY,
    width: whole.width * frame.cropX * frame.scale,
    height: whole.height * frame.cropY * frame.scale,
  };
}

describe("lightbox geometry", () => {
  test("a picture fits whole in the middle of the screen, by its own shape", () => {
    expect(fitIn(2, screen)).toEqual({ x: 0, y: 300, width: 400, height: 200 });
    expect(fitIn(0.25, screen)).toEqual({ x: 100, y: 0, width: 200, height: 800 });
    // An unknown shape fills the screen.
    expect(fitIn(0, screen)).toEqual({ x: 0, y: 0, width: 400, height: 800 });
    expect(fitIn(Number.NaN, screen)).toEqual({ x: 0, y: 0, width: 400, height: 800 });
  });

  test("a tile that draws its picture whole shows it in its own box; one that covers shows all of the tile", () => {
    const tile = { x: 10, y: 100, width: 200, height: 200 };
    expect(shownBox(tile, 2, true)).toEqual({ x: 10, y: 150, width: 200, height: 100 });
    expect(shownBox(tile, 2, false)).toEqual(tile);
  });

  test("at 0 the picture covers its tile exactly as the tile cropped it; at 1 it is whole on the screen", () => {
    // A wide picture in a square card that covers it: cropped to the card's square.
    const tile = { x: 20, y: 500, width: 120, height: 120 };
    const aspect = 2;
    const start = frameAt(0, tile, screen, aspect, AT_REST, 20);
    const at0 = windowOnScreen(start, screen, aspect);
    expect(at0.x).toBeCloseTo(80);
    expect(at0.y).toBeCloseTo(560);
    expect(at0.width).toBeCloseTo(120);
    expect(at0.height).toBeCloseTo(120);
    // The picture inside covers the card: its height is the card's, its width twice that.
    expect(fitIn(aspect, screen).height * start.scale).toBeCloseTo(120);
    // Its corners on the screen are the card's.
    expect(start.radius * start.scale * Math.min(start.cropX, start.cropY)).toBeCloseTo(20);
    const end = frameAt(1, tile, screen, aspect, AT_REST, 20);
    for (const [key, value] of Object.entries({
      translateX: 0,
      translateY: 0,
      scale: 1,
      cropX: 1,
      cropY: 1,
      radius: 0,
    }))
      expect(end[key as keyof typeof end]).toBeCloseTo(value);
    // Halfway, between the two.
    const half = windowOnScreen(frameAt(0.5, tile, screen, aspect, AT_REST, 20), screen, aspect);
    expect(half.x).toBeCloseTo((80 + 200) / 2);
    expect(half.y).toBeCloseTo((560 + 400) / 2);
  });

  test("a long capture opens from the portrait crop to its original height and aspect", () => {
    const tile = { x: 180, y: 350, width: 189, height: 252 };
    const aspect = 360 / 2880;
    const start = windowOnScreen(frameAt(0, tile, screen, aspect, AT_REST, 18), screen, aspect);
    expect(start.width).toBeCloseTo(tile.width);
    expect(start.height).toBeCloseTo(tile.height);
    const end = windowOnScreen(frameAt(1, tile, screen, aspect, AT_REST, 18), screen, aspect);
    expect(end.width).toBeCloseTo(screen.height * aspect);
    expect(end.height).toBeCloseTo(screen.height);
  });

  test("a video grows out of its tile into the whole screen, under the bars, its frame whole", () => {
    const tile = { x: 50, y: 300, width: 160, height: 90 };
    const aspect = 16 / 9;
    const at0 = windowOnScreen(frameAt(0, tile, screen, aspect, AT_REST, 14), screen, aspect);
    expect(at0.x).toBeCloseTo(130);
    expect(at0.y).toBeCloseTo(345);
    expect(at0.width).toBeCloseTo(160);
    expect(at0.height).toBeCloseTo(90);
    // Open: as wide as the screen, in its middle (contain, never cropped).
    const at1 = windowOnScreen(frameAt(1, tile, screen, aspect, AT_REST, 14), screen, aspect);
    expect(at1.width).toBeCloseTo(400);
    expect(at1.height).toBeCloseTo(225);
    expect(at1.y).toBeCloseTo(400);
    // Every page's room is the screen: a video's no longer stops at the bars.
    const lightbox = src("features/lightbox/Lightbox.tsx");
    expect(lightbox).toContain("area={full}");
    expect(lightbox).not.toContain("between");
  });

  test("closing from a pull lands from where the pull left it", () => {
    const placed = pulledPlacement(0, 240, screen, 14);
    const tile = { x: 20, y: 500, width: 200, height: 100 };
    const from = frameAt(1, tile, screen, 2, placed, 14);
    expect(from.translateY).toBeCloseTo(placed.translateY);
    expect(from.scale).toBeCloseTo(placed.scale);
    expect(restingFrame(placed).scale).toBe(placed.scale);
  });

  test("a pull follows the finger, shrinks as it goes, and rounds to the tile's corners by the time it would close", () => {
    expect(pulledPlacement(0, 0, screen, 14)).toEqual({ translateX: 0, translateY: 0, scale: 1, radius: 0 });
    const half = pulledPlacement(0, 400, screen, 14);
    expect(half.scale).toBeCloseTo(PULL_MIN_SCALE);
    expect(half.translateY).toBeGreaterThan(0);
    expect(half.translateY).toBeLessThan(400);
    expect(pulledPlacement(0, CLOSE_DISTANCE, screen, 14).radius).toBe(14);
    // Up as well as down.
    expect(pulledPlacement(0, -400, screen, 14).translateY).toBeLessThan(0);
    // Damped, never past its limit.
    expect(Math.abs(rubberBand(10_000, 200, 0.8))).toBeLessThan(200);
    expect(rubberBand(-50, 200, 0.8)).toBeCloseTo(-rubberBand(50, 200, 0.8));
  });

  test("cancelling a pull or starting a pinch always restores the picture", () => {
    expect(pullCloses(350, 1800, true)).toBe(false);
    expect(pullCloses(-200, -650, true)).toBe(false);
    expect(pullCloses(0, 3000)).toBe(false);
    expect(pullCloses(-8, -1100)).toBe(false);
    expect(pullCloses(20, 250)).toBe(false);
    expect(pullCloses(-20, -250)).toBe(false);
  });

  test("let go fast, the flick carries the picture; slow, the distance decides", () => {
    expect(pullCloses(30, 900)).toBe(true);
    expect(pullCloses(-30, -900)).toBe(true);
    // A flick back the other way keeps it open.
    expect(pullCloses(150, -900)).toBe(false);
    expect(pullCloses(150, 50)).toBe(true);
    expect(pullCloses(60, 50)).toBe(false);
  });
});

describe("lightbox tiles", () => {
  test("a picture shown in two places opens from the one in front, and from the other once that one goes", () => {
    const tiles = keyedStack<string>();
    const chat = tiles.add("photo@2", "chat");
    expect(tiles.top("photo@2")).toBe("chat");
    // The album's list pushed over the conversation: its tile is in front.
    const album = tiles.add("photo@2", "album");
    expect(tiles.top("photo@2")).toBe("album");
    // Back to the conversation: its tile is the one again (the album's leaving never takes it away).
    album();
    expect(tiles.top("photo@2")).toBe("chat");
    chat();
    expect(tiles.top("photo@2")).toBeUndefined();
    expect(tiles.count("photo@2")).toBe(0);
  });

  test("a tile under another can go first without moving the one in front", () => {
    const tiles = keyedStack<string>();
    const chat = tiles.add("k", "chat");
    tiles.add("k", "album");
    chat();
    expect(tiles.top("k")).toBe("album");
    // Taken away twice: nothing else moves.
    chat();
    expect(tiles.count("k")).toBe(1);
  });
});

describe("lightbox video link", () => {
  test("a tile's link plays while it has life ahead; an old one is read again", () => {
    const link = { uri: "https://files.example/v.mp4", headers: { cookie: "s" }, readAt: 1_000 };
    expect(freshLink(link, 2_000)).toEqual({ uri: link.uri, headers: link.headers });
    expect(freshLink({ uri: link.uri, readAt: 0 }, TILE_LINK_MS - 1)).toEqual({ uri: link.uri });
    expect(freshLink(link, 1_000 + TILE_LINK_MS)).toBeNull();
    // A tile that never read one (its `linkReadAt` 0) never hands it.
    expect(freshLink({ uri: link.uri, readAt: 0 }, Date.now())).toBeNull();
    expect(freshLink(null, 0)).toBeNull();
  });
});

describe("lightbox and the screens pushed from it", () => {
  test("the screen in front is the focused route all the way down; a thread pushed at the same address is another", () => {
    const chat = { key: "chat-1" };
    const thread = { key: "chat-2" };
    const main = (routes: { key: string }[]) => ({ index: routes.length - 1, routes });
    const root = (inner: ReturnType<typeof main>) => ({ index: 0, routes: [{ key: "app", state: inner }] });
    expect(focusedScreenKey(root(main([chat])))).toBe("chat-1");
    expect(focusedScreenKey(root(main([chat, thread])))).toBe("chat-2");
    // A state not filled in yet (no index) reads its last route.
    expect(focusedScreenKey({ routes: [{ key: "a" }, { key: "b" }] })).toBe("b");
    expect(focusedScreenKey(undefined)).toBeNull();
    expect(focusedScreenKey({ routes: [] })).toBeNull();
  });

  test("a comment, a pin or the Drive steps it aside only once their screen is in front, and once per tap", () => {
    const lightbox = src("features/lightbox/Lightbox.tsx");
    // Never hidden on the tap itself (it blinked back and the conversation opened under it).
    expect(lightbox).not.toContain("setAside(true);\n      openTalk");
    expect(lightbox).toContain("if (asked === null || screenKey === openedOn.current) return;");
    expect(lightbox).toMatch(/if \(screenKey === openedOn\.current\) \{\s+setAside\(false\);\s+setReturning\(false\);/);
    // A second tap while the first opens does nothing.
    expect(lightbox).toContain("if (asked !== null && Date.now() - asked < LEAVE_WAIT_MS) return;");
    expect(lightbox).toContain("onDrive={leave}");
    for (const call of [
      "leave(() => openTalk({ messageId, selection: null }))",
      "leave(() => openTalk({ selection: commentSelection(pins, where",
    ]) {
      expect(lightbox).toContain(call);
    }
    // Back from it, it comes back as the screen it opened over starts to slide in (the route's key changes only once
    // the slide has ended), fading; meanwhile the tile shows its picture under the screens that slide.
    expect(lightbox).toContain('else if (key === openedOn.current) setReturning(move === "appear");');
    expect(lightbox).toContain("const hidden = aside && !returning;");
    expect(lightbox).toContain("() => (openProgress.value > 0 && shown.value >= 1 ? index : -1),");
    const stack = src("../app/(app)/(main,sheet)/_layout.tsx");
    expect(stack).toContain('noteScreenMove(route.key, e.data?.closing ? "disappear" : "appear");');
    expect(stack).toContain('gestureCancel: () => noteScreenMove(route.key, "cancel"),');
    // The conversation itself opens once at a time, wherever it is asked for.
    const hooks = src("features/live-files/talk/hooks.ts");
    expect(hooks).toContain("if (!file || !kind || opening.current) return;");
    expect(hooks).toContain("opening.current = false;");
  });
});

describe("lightbox video", () => {
  test("a video lands back with its own playing frame, its corners rounding to the tile's", () => {
    const lightbox = src("features/lightbox/Lightbox.tsx");
    expect(lightbox).toContain("const live = useDerivedValue(() => video && closing.value);");
    expect(lightbox).toContain("opacity: frame.value.growing && !live.value ? 0 : 1");
    expect(lightbox).toContain("return { borderRadius: f.radius * Math.min(f.cropX, f.cropY) };");
  });
});

describe("lightbox on the UI thread", () => {
  const lightbox = src("features/lightbox/Lightbox.tsx");
  const geometry = src("features/lightbox/geometry.ts");
  const declaredAt = (source: string, name: string) => source.indexOf(`function ${name}(`);

  test("each worklet's helpers are declared above it (a module's worklet captures them when it is defined)", () => {
    const order = ["setTileHidden", "showTiles", "measureIn", "startOpening", "startClosing", "LightboxView", "Page"];
    const at = order.map((name) => declaredAt(lightbox, name));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const helpers = [
      "fitIn",
      "shownBox",
      "rubberBand",
      "pullProgress",
      "pulledPlacement",
      "pullCloses",
      "mix",
      "frameAt",
    ];
    const inGeometry = helpers.map((name) => declaredAt(geometry, name));
    expect(inGeometry.every((i) => i >= 0)).toBe(true);
    expect([...inGeometry].sort((a, b) => a - b)).toEqual(inGeometry);
  });

  test("nothing on the UI thread throws: a view that went away is skipped", () => {
    for (const name of ["setTileHidden", "measureIn"]) {
      const at = declaredAt(lightbox, name);
      const body = lightbox.slice(at, lightbox.indexOf("\n}\n", at));
      expect({ name, guarded: body.includes("try {") && body.includes("catch") }).toEqual({ name, guarded: true });
    }
    // The opening's spring never starts once a close was asked for.
    expect(lightbox).toMatch(
      /requestAnimationFrame\(\(\) => \{\s*if \(closing\.value\) return;\s*const box = animated \? measureIn/,
    );
  });

  test("the app's worklets hand the JS thread only functions made there, never one made on the UI thread", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk(SRC);
    walk(join(import.meta.dir, "../../app"));
    const made = files.filter((file) =>
      /(scheduleOnRN|runOnJS)\(\s*(\(|async\s*\(|function\b|[a-zA-Z_$][\w$]*\s*=>)/.test(readFileSync(file, "utf8")),
    );
    expect(made).toEqual([]);
  });
});
