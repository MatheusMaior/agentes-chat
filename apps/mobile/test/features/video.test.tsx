import { afterAll, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { focusManager, onlineManager, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { act, fireEvent } from "../../../../packages/ui/node_modules/@testing-library/react";
import { goTo } from "../native";
import { ORG_ID, phone, press, pressable, settle, show, words } from "../render";

/** The system's video player, as the app drives it: each one made, what it was told, and what it reports. */
class Player {
  playing = false;
  muted = false;
  currentTime = 0;
  released = false;
  staysActiveInBackground = false;
  /** expo-video's own crashes a second video once the first is let go. */
  set showNowPlayingNotification(_: boolean) {
    throw new Error("a video has no Now Playing entry");
  }
  cover = Promise.withResolvers<unknown[]>();
  private heard = new Map<string, Set<(event: unknown) => void>>();
  constructor(readonly source: { uri: string }) {
    players.push(this);
  }
  addListener(event: string, listener: (event: unknown) => void) {
    const all = this.heard.get(event) ?? new Set();
    this.heard.set(event, all.add(listener));
    return { remove: () => void all.delete(listener) };
  }
  says(event: string, payload: unknown = {}) {
    for (const listener of this.heard.get(event) ?? []) listener(payload);
  }
  play() {
    if (this.playing) return;
    this.playing = true;
    this.says("playingChange", { isPlaying: true });
  }
  pause() {
    this.playing = false;
    this.says("playingChange", { isPlaying: false });
  }
  release() {
    this.released = true;
  }
  /** The moments its cover was asked for. */
  readonly stills: number[][] = [];
  generateThumbnailsAsync(at: number[]) {
    this.stills.push(at);
    return this.cover.promise;
  }
}
const players: Player[] = [];
const says = (player: Player | undefined, event: string, payload?: unknown) =>
  act(async () => {
    player?.says(event, payload);
    await settle();
  });
const plays = (player: Player | undefined, currentTime: number) => {
  Object.assign(player ?? {}, { currentTime });
  return says(player, "timeUpdate", { currentTime });
};
let firstFrame = () => {};
mock.module("expo-video", () => ({
  createVideoPlayer: (source: { uri: string }) => new Player(source),
  useVideoPlayer: (source: { uri: string }, setup: (p: Player) => void) => {
    const [player] = useState(() => {
      const made = new Player(source);
      setup(made);
      return made;
    });
    useEffect(() => () => player.release(), [player]);
    return player;
  },
  VideoView: (view: { onFirstFrameRender: () => void; accessibilityLabel: string }) => {
    firstFrame = view.onFirstFrameRender;
    return <div role="img" aria-label={view.accessibilityLabel} />;
  },
}));
const expo = await import("expo");
mock.module("expo", () => ({
  ...expo,
  useEventListener: (player: Player, event: string, listener: (event: unknown) => void) =>
    useEffect(() => {
      const on = player.addListener(event, listener);
      return () => on.remove();
    }),
}));
/** The covers drawn now, by the file they are of. */
const image = await import("expo-image");
mock.module("expo-image", () => ({
  ...image,
  Image: ({ source, onError }: { source?: { cover?: string }; onError?: () => void }) =>
    source?.cover ? <img alt={source.cover} onError={onError} /> : null,
}));
const covers = () => [...document.querySelectorAll("img")].map((el) => el.alt);

/** What the UI thread does on each frame: the reactions, and the finger's pull. */
const frames = new Set<() => void>();
const frame = () =>
  act(async () => {
    for (const run of frames) run();
  });
const reanimated = await import("react-native-reanimated");
mock.module("react-native-reanimated", () => ({
  ...reanimated,
  useAnimatedReaction: (read: () => unknown, react: (now: unknown, before: unknown) => void) => {
    const latest = useRef({ read, react, before: null as unknown });
    Object.assign(latest.current, { read, react });
    useEffect(() => {
      const run = () => {
        const { current: it } = latest;
        const now = it.read();
        it.react(now, it.before);
        it.before = now;
      };
      frames.add(run);
      return () => void frames.delete(run);
    }, []);
  },
}));
type Pull = { enabled: boolean } & Record<"onActivate" | "onUpdate" | "onDeactivate", (e: object) => void>;
let pull: Pull | undefined;
const gestures = await import("react-native-gesture-handler");
mock.module("react-native-gesture-handler", () => ({
  ...gestures,
  usePanGesture: (config: Pull) => {
    if (config.enabled) pull = config;
    return {};
  },
}));
type Pager = { children: ReactNode; onPageScrollStateChanged: (e: object) => void };
let pager: Pager | undefined;
mock.module("react-native-pager-view", () => ({
  default: (props: Pager) => {
    pager = props;
    return props.children;
  },
}));
let zoom: (zoomed: boolean) => void = () => {};
const zoomPicture = await import("../../src/features/files/ZoomPicture");
mock.module("../../src/features/files/ZoomPicture", () => ({
  ...zoomPicture,
  ZoomPicture: (props: { onZoom: typeof zoom }) => {
    zoom = props.onZoom;
    return null;
  },
}));
const router = await import("expo-router");
const { useNavigation } = router;
mock.module("expo-router", () => ({
  ...router,
  useNavigation: () => Object.assign(useNavigation(), { setParams: () => {} }),
}));
mock.module("expo-status-bar", () => ({ StatusBar: () => null }));
const reported: string[] = [];
const reports = await import("../../src/lib/error-reports");
mock.module("../../src/lib/error-reports", () => ({
  ...reports,
  reportError: (error: Error) => reported.push(error.message),
}));
let voiceStarts = () => {};
const stopped: string[] = [];
const playback = await import("../../src/features/voice/playback");
mock.module("../../src/features/voice/playback", () => ({
  ...playback,
  onVoiceStarts: (giveWay: () => void) => {
    voiceStarts = giveWay;
  },
  stopPlayback: () => void stopped.push("voice"),
}));

/** Waits of a second or more pass when the test says so. */
const { setTimeout: later, clearTimeout: never } = globalThis;
const waits = new Map<unknown, { at: number; go: () => void }>();
globalThis.setTimeout = ((go: () => void, ms = 0) => {
  if (ms < 1000) return later(go, ms);
  const id = {};
  waits.set(id, { at: Date.now() + ms, go });
  return id;
}) as never;
globalThis.clearTimeout = ((id: never) => {
  if (!waits.delete(id)) never(id);
}) as never;
const pass = (ms: number) =>
  act(async () => {
    const now = Date.now() + ms;
    setSystemTime(now);
    for (const [id, wait] of [...waits]) if (wait.at <= now && waits.delete(id)) wait.go();
    await settle();
  });
afterAll(() => {
  Object.assign(globalThis, { setTimeout: later, clearTimeout: never });
  setSystemTime();
});
beforeEach(() => {
  players.length = stopped.length = reported.length = 0;
  waits.clear();
});

const { MessageFiles } = await import("../../src/features/files/MessageFiles");
const { ImageViewer } = await import("../../src/features/files/ImageViewer");
const { useRemoteFile } = await import("../../src/features/files/source");
const { Lightbox } = await import("../../src/features/lightbox/Lightbox");

let client: QueryClient | undefined;
let made = 0;
/** What was asked of the server: a link per file and time. */
const links: string[] = [];
/** These videos on a message, as the conversation draws it with the lightbox over it, or (`viewer`) opened from the Drive. */
async function videos(
  names: string[],
  { viewer = false, slow = false, elsewhere = false, apart = false, unread = false, post = ++made } = {},
) {
  links.length = 0;
  const files = names.map((title, i) => ({ id: `${post}-${i}`, title, deleted: false }));
  const message = (
    <>
      {apart ? files.map((f) => <MessageFiles key={f.id} files={[f]} />) : <MessageFiles files={files} />}
      <Lightbox />
    </>
  );
  /** Elsewhere in the app the file's link is read too, and kept fresh. */
  const Elsewhere = () => {
    client = useQueryClient();
    useRemoteFile(ORG_ID, elsewhere ? (files[0]?.id ?? null) : null);
    return viewer ? <ImageViewer files={files.map((f) => f.id).join(",")} at="0" /> : message;
  };
  await show(<Elsewhere />, {
    server: ({ artifacts }) => {
      const { get, upload } = artifacts;
      const ups = names.map((name) =>
        upload(ORG_ID, new File(["x"], name, { type: name.endsWith(".png") ? "image/png" : "video/mp4" })),
      );
      artifacts.get = async (orgId, id) => {
        if (unread) throw new ApiError(403, "forbidden", "Not yours to read");
        return { ...(await get(orgId, (await ups[Number(id.split("-")[1])])?.id ?? "")), id };
      };
      artifacts.download = async (_orgId, id) => {
        links.push(id);
        if (unread) throw new ApiError(403, "forbidden", "Not yours to read");
        return { url: `https://files.example.com/${id}?link=${links.length}` } as never;
      };
    },
  });
  await settle(8);
  if (!slow && !viewer) for (const p of players) await read(p);
  return files.map((f) => f.id);
}
const idOf = (p: Player | undefined) => p?.source.uri.replace(/^.*\/|\?.*$/g, "") ?? "";
/** A silent player's turn: the file opens, and its cover comes. */
async function read(p: Player | undefined, duration = 10) {
  await says(p, "sourceLoad", { duration });
  await act(async () => p?.cover.resolve([{ cover: idOf(p), width: 160, height: 90 }]));
  await settle();
}
/** The players there now, and which play. */
const live = () => players.filter((p) => !p.released);

test("a video in a message is a still: its player goes once its cover and length are read, two read at a time, once", async () => {
  await videos(["a.mp4", "b.mp4", "c.mp4"], { slow: true });
  expect(players).toHaveLength(2);
  expect(players.every((p) => p.muted && !p.playing)).toBe(true);
  await read(players[0]);
  expect(players).toHaveLength(3);
  expect(live()).toHaveLength(2);
  await read(players[1]);
  await read(players[2]);
  expect(live()).toEqual([]);
  expect(covers()).toHaveLength(3);
  // A cover the system can't draw gives way to the play mark.
  await act(async () => void fireEvent.error(document.querySelector("img") as HTMLElement));
  expect(covers()).toHaveLength(2);
});

test("a video that opens slowly still gets its whole turn to draw its cover; one that never does gives its turn back", async () => {
  await videos(["slow.mp4"], { slow: true });
  const [slow] = players;
  await pass(15_000);
  await says(slow, "sourceLoad", { duration: 10 });
  await says(slow, "sourceLoad", { duration: 10 });
  expect(slow?.stills).toEqual([[2]]);
  await pass(15_000);
  expect(slow?.released).toBe(false);
  await act(async () => slow?.cover.resolve([{ cover: idOf(slow), width: 160, height: 90 }]));
  await settle();
  expect(covers()).toHaveLength(1);

  await videos(["stuck.mp4"], { slow: true });
  await pass(20_000);
  expect(live()).toEqual([]);
  expect(pressable("Play: stuck.mp4")).not.toBeNull();
});

test("a tap plays it in place, its cover over it until it draws, or a moment into playing, which is reported", async () => {
  const [id = ""] = await videos(["clip.mp4"]);
  await press(/^Play/);
  const [player, ...more] = live();
  expect([player?.playing, player?.staysActiveInBackground, more]).toEqual([true, false, []]);
  expect(covers()).toEqual([id]);
  await act(async () => firstFrame());
  expect(covers()).toEqual([]);
  await pass(1500);
  expect(reported).toEqual([]);

  await videos(["undrawn.mp4"]);
  await press(/^Play/);
  await pass(1500);
  expect(covers()).toEqual([]);
  expect(reported).toEqual(["A video played with no frame drawn"]);
});

test("a tap on a video whose link has run out plays it from a new one; while it has life, from the one it holds", async () => {
  const [id = ""] = await videos(["clip.mp4"]);
  await press(/^Play/);
  expect(live().map((p) => p.source.uri)).toEqual([`https://files.example.com/${id}?link=1`]);
  await act(async () => voiceStarts());
  await pass(10 * 60_000);
  await press(/^Play/);
  await settle(8);
  expect(live().map((p) => p.source.uri)).toEqual([`https://files.example.com/${id}?link=2`]);
  expect(live()[0]?.playing).toBe(true);
});

test("the app at the back lets a message's video go, never a glance away; it goes on from its moment", async () => {
  await videos(["clip.mp4"]);
  await press(/^Play/);
  const [player] = live();
  await says(player, "sourceLoad", { duration: 10 });
  await plays(player, 4);
  await act(async () => goTo({ app: "inactive" }));
  await act(async () => goTo({ app: "active" }));
  expect(live()).toEqual(player ? [player] : []);
  await act(async () => goTo({ app: "background" }));
  expect(live()).toEqual([]);
  await act(async () => goTo({ app: "active" }));
  expect(live()).toEqual([]);
  await press(/^Play/);
  await says(live()[0], "sourceLoad", { duration: 10 });
  expect(live()[0]?.currentTime).toBe(4);
});

test("one thing plays at a time: a video stops a voice message, and gives way to one or to another video", async () => {
  await videos(["clip.mp4"]);
  await press(/^Play/);
  expect(stopped).toEqual(["voice"]);
  await act(async () => voiceStarts());
  expect(live()).toEqual([]);

  const [, second] = await videos(["one.mp4", "two.mp4"], { apart: true });
  await press("Play: one.mp4, 0:10");
  await press("Play: two.mp4, 0:10");
  expect(live().map(idOf)).toEqual([second ?? ""]);
});

test("its corner opens it large on its cover, from its link and its moment, and its moment comes back as it closes", async () => {
  const [id = ""] = await videos(["clip.mp4"]);
  await press(/^Play/);
  await says(live()[0], "sourceLoad", { duration: 10 });
  await plays(live()[0], 4);
  await act(async () => voiceStarts());
  await press("Open: clip.mp4");
  await frame();
  const [large] = live();
  // In the message, growing out of it, and over the player until it draws.
  expect(covers()).toEqual([id, id, id]);
  await act(async () => firstFrame());
  expect(covers()).toEqual([id, id]);
  expect([large?.source.uri, links]).toEqual([`https://files.example.com/${id}?link=1`, [id]]);
  await says(large, "sourceLoad", { duration: 10 });
  expect(large?.currentTime).toBe(4);
  // It goes on with the app at the back.
  expect(large?.staysActiveInBackground).toBe(true);
  await plays(large, 5);
  await plays(large, 7);
  await press("Close");
  await frame();
  expect(live()).toEqual([]);
  await press(/^Play/);
  await says(live()[0], "sourceLoad", { duration: 10 });
  expect(live()[0]?.currentTime).toBe(7);
});

test("a link that stopped working: the large video plays from a new one, then says this phone can't play it", async () => {
  await videos(["clip.mp4"], { elsewhere: true });
  await press("Open: clip.mp4");
  const [first] = live();
  await says(first, "statusChange", { status: "error" });
  await settle(8);
  expect(live()).toHaveLength(1);
  expect(live()[0]).not.toBe(first);
  await says(live()[0], "statusChange", { status: "error" });
  expect(live()).toEqual([]);
  expect(words()).toContain("can't play");
});

test("a video opened large plays from a link read then, never one read elsewhere minutes before: links last five", async () => {
  await videos(["clip.mp4"], { elsewhere: true });
  const before = links.length;
  await pass(10 * 60_000);
  await press("Open: clip.mp4");
  await settle(8);
  expect(links).toHaveLength(before + 1);
  expect(live()[0]?.source.uri).toEndWith(`?link=${before + 1}`);
});

test.each([
  { viewer: true, elsewhere: false },
  { viewer: false, elsewhere: false },
  { viewer: true, elsewhere: true },
  { viewer: false, elsewhere: true },
])(
  "the app coming back later starts no video over, whatever link is read elsewhere: %p",
  async ({ viewer, elsewhere }) => {
    await videos(["clip.mp4"], { viewer, elsewhere });
    if (!viewer) await press(/^Play/);
    const [player] = live();
    expect(player?.playing).toBe(true);
    const before = links.length;
    await act(async () => {
      focusManager.setFocused(false);
      onlineManager.setOnline(false);
    });
    await pass(60 * 60_000);
    await act(async () => {
      focusManager.setFocused(true);
      onlineManager.setOnline(true);
      await client?.invalidateQueries();
    });
    await settle(8);
    // What reads it elsewhere does get a new one: a link lasts minutes.
    expect(links.length - before).toBe(elsewhere ? 1 : 0);
    expect(live()).toEqual(player ? [player] : []);
  },
);

test("opened from the Drive, it opens on the cover its message drew, never on black", async () => {
  const [id = ""] = await videos(["clip.mp4"]);
  await videos(["clip.mp4"], { viewer: true, post: made });
  expect(covers()).toEqual([id]);
});

test("a file opened from a link that can't be read offers to try again, never a wait with no end", async () => {
  await videos(["clip"], { viewer: true, unread: true });
  expect(pressable("Try again")).not.toBeNull();
});

test("a video opened large rests its controls once it plays", async () => {
  await videos(["clip"], { viewer: true });
  expect(pressable("Pause")).not.toBeNull();
  await pass(3000);
  expect(pressable("Pause")).toBeNull();
});

test("pulled away and closed at once, the viewer goes back once, never taking the conversation with it", async () => {
  await videos(["clip.mp4"], { viewer: true });
  await act(async () => pull?.onDeactivate({ translationX: 0, translationY: 600, velocityX: 0, velocityY: 2000 }));
  expect(phone.back).toBe(1);
  await press("Close");
  expect(phone.back).toBe(1);
});

test("the pull that closes is only for the picture in sight at its own size, while the pages are still", async () => {
  await videos(["photo.png"], { viewer: true });
  const pullsAfter = async (change: () => void) => {
    pull = undefined;
    await act(async () => change());
    return pull !== undefined;
  };
  expect(await pullsAfter(() => zoom(true))).toBe(false);
  expect(await pullsAfter(() => zoom(false))).toBe(true);
  const scrolls = (pageScrollState: string) => () =>
    pager?.onPageScrollStateChanged({ nativeEvent: { pageScrollState } });
  expect(await pullsAfter(scrolls("dragging"))).toBe(false);
  expect(await pullsAfter(scrolls("idle"))).toBe(true);
});
