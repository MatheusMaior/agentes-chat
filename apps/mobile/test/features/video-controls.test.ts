import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initialViewerControls, viewerControls } from "../../src/features/files/logic";
import {
  BAR_REST_MS,
  barParts,
  canSeek,
  controlsRest,
  END_SLACK_S,
  firstPhase,
  fractionOf,
  KNOB,
  knobAt,
  momentAt,
  phaseOnPlaying,
  resumeAt,
  SCRUB_TELL_MS,
  SEEK_STEP_S,
  scrubTells,
  secondClock,
  steppedMoment,
  trackAt,
  unit,
  videoTap,
  videoTime,
} from "../../src/features/files/video-controls";
import { playableNow, TILE_LINK_MS } from "../../src/features/lightbox/link";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("our video player's rules, the web's on a touch screen", () => {
  test("a tap in the viewer toggles the bars without changing playback, even at the end", () => {
    for (const phase of ["idle", "playing", "paused", "ended"] as const) {
      expect(videoTap("viewer", phase, true, false)).toBe("hide");
      expect(videoTap("viewer", phase, false, false)).toBe("show");
      expect(videoTap("viewer", phase, true, true)).toBe("show");
    }
  });

  test("a tap on a playing tile brings its controls back first, the next one pauses", () => {
    expect(videoTap("tile", "playing", false, false)).toBe("show");
    expect(videoTap("tile", "playing", true, false)).toBe("pause");
    // A new or paused video plays at once; an ended one plays again from the start.
    expect(videoTap("tile", "idle", false, false)).toBe("play");
    expect(videoTap("tile", "paused", true, false)).toBe("play");
    expect(videoTap("tile", "ended", true, false)).toBe("replay");
  });

  test("the controls rest out of sight only while it plays, never under a finger or with a screen reader on", () => {
    expect(BAR_REST_MS).toBe(3000);
    expect(controlsRest("playing", false, false)).toBe(true);
    expect(controlsRest("paused", false, false)).toBe(false);
    expect(controlsRest("ended", false, false)).toBe(false);
    expect(controlsRest("idle", false, false)).toBe(false);
    expect(controlsRest("playing", true, false)).toBe(false);
    expect(controlsRest("playing", false, true)).toBe(false);
  });

  test("the phase follows the player, an end staying an end and a new video staying new until it plays", () => {
    expect(phaseOnPlaying(true, "idle")).toBe("playing");
    expect(phaseOnPlaying(true, "ended")).toBe("playing");
    expect(phaseOnPlaying(false, "playing")).toBe("paused");
    expect(phaseOnPlaying(false, "ended")).toBe("ended");
    expect(phaseOnPlaying(false, "idle")).toBe("idle");
    // Handed over paused at a moment, it waits there; anything else starts new.
    expect(firstPhase(42, false)).toBe("paused");
    expect(firstPhase(0, false)).toBe("idle");
    expect(firstPhase(42, true)).toBe("idle");
  });

  test("going on from a moment: an end, or a moment at the very end, starts over", () => {
    expect(resumeAt(42, 90, false)).toBe(42);
    expect(resumeAt(42, 90, true)).toBe(0);
    expect(resumeAt(90 - END_SLACK_S / 2, 90, false)).toBe(0);
    expect(resumeAt(Number.NaN, 90, false)).toBe(0);
    expect(resumeAt(-1, 90, false)).toBe(0);
    // Its length not known yet: the moment as it is.
    expect(resumeAt(42, 0, false)).toBe(42);
  });

  test("the clock is as wide as the length, so nothing beside it moves as it counts", () => {
    expect(videoTime(7, 600, false)).toBe("\u20070:07");
    expect(videoTime(7, 600, true)).toBe("\u20070:07 / 10:00");
    expect(videoTime(65, 90, true)).toBe("1:05 / 1:30");
    // Never past its end, and the length unknown reads as it is.
    expect(videoTime(120, 90, false)).toBe("1:30");
    expect(videoTime(7, 0, false)).toBe("0:07");
  });

  test("a narrow viewer preserves the timeline and sound ahead of longer clock labels", () => {
    // A 320 point phone with two 16 point insets. The full clock still fits for a short clip.
    expect(barParts(288, "viewer", 90, 1, 48)).toEqual({ clock: true, length: true, sound: true });
    expect(barParts(288, "viewer", 90, 1.3, 48)).toEqual({ clock: true, length: false, sound: true });
    expect(barParts(288, "viewer", 7200, 1, 44)).toEqual({ clock: true, length: false, sound: true });
    expect(barParts(220, "viewer", 7200, 1.3, 44)).toEqual({ clock: false, length: false, sound: true });
    expect(barParts(600, "viewer", 7200, 1.3, 44)).toEqual({ clock: true, length: true, sound: true });
    expect(barParts(360, "viewer", 0, 1, 44).length).toBe(false);
  });

  test("a tile never shows the length and makes room for the scrubber first", () => {
    expect(barParts(360, "tile", 90, 1, 44)).toEqual({ clock: true, length: false, sound: true });
    expect(barParts(240, "tile", 90, 1, 48)).toEqual({ clock: true, length: false, sound: false });
    expect(barParts(180, "tile", 90, 1, 48)).toEqual({ clock: false, length: false, sound: false });
  });

  test("a video resumed while loading cannot be scrubbed back to zero by accident", () => {
    for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(canSeek(duration)).toBe(false);
      expect(barParts(600, "viewer", duration, 1, 44).length).toBe(false);
    }
    expect(canSeek(0.5)).toBe(true);
  });

  test("a touch on the timeline lands where the knob's middle would be, never past either end", () => {
    const width = 212;
    expect(trackAt(KNOB / 2, width, KNOB)).toBe(0);
    expect(trackAt(width - KNOB / 2, width, KNOB)).toBe(1);
    expect(trackAt(width / 2, width, KNOB)).toBeCloseTo(0.5);
    expect(trackAt(-40, width, KNOB)).toBe(0);
    expect(trackAt(width + 40, width, KNOB)).toBe(1);
    // Not laid out yet: nowhere.
    expect(trackAt(10, 0, KNOB)).toBe(0);
    // The knob's left edge for a fraction, inside the track.
    expect(knobAt(0, width, KNOB)).toBe(0);
    expect(knobAt(1, width, KNOB)).toBe(width - KNOB);
    expect(knobAt(2, width, KNOB)).toBe(width - KNOB);
    expect(unit(Number.NaN)).toBe(0);
  });

  test("a fraction of the timeline and a moment of the video, both ways, nothing while the length is unknown", () => {
    expect(momentAt(0.5, 90)).toBe(45);
    expect(momentAt(0.5, 0)).toBe(0);
    expect(momentAt(0.5, Number.POSITIVE_INFINITY)).toBe(0);
    expect(fractionOf(45, 90)).toBe(0.5);
    expect(fractionOf(120, 90)).toBe(1);
    expect(fractionOf(45, 0)).toBe(0);
  });

  test("a scrubbing finger tells the clock a new second at most every so often, never once a frame", () => {
    expect(scrubTells(12, 11, 1000, 1000 - SCRUB_TELL_MS)).toBe(true);
    expect(scrubTells(12, 11, 1000, 1000 - SCRUB_TELL_MS + 1)).toBe(false);
    expect(scrubTells(12, 12, 5000, 0)).toBe(false);
  });

  test("a screen reader's step moves the timeline a few seconds, inside the video", () => {
    expect(steppedMoment(40, 1, 90)).toBe(40 + SEEK_STEP_S);
    expect(steppedMoment(40, -1, 90)).toBe(40 - SEEK_STEP_S);
    expect(steppedMoment(2, -1, 90)).toBe(0);
    expect(steppedMoment(88, 1, 90)).toBe(90);
    expect(steppedMoment(88, 1, 0)).toBe(88 + SEEK_STEP_S);
  });

  test("the clock is drawn again only when the whole second changes", () => {
    const clock = secondClock();
    let told = 0;
    const stop = clock.subscribe(() => told++);
    clock.set(0.25);
    clock.set(0.75);
    expect([clock.get(), told]).toEqual([0, 0]);
    clock.set(1.0);
    clock.set(1.5);
    expect([clock.get(), told]).toEqual([1, 1]);
    clock.set(Number.NaN);
    expect([clock.get(), told]).toEqual([0, 2]);
    stop();
    clock.set(9);
    expect(told).toBe(2);
  });

  test("a tile plays in place from its link while it has life ahead; a file on the phone always", () => {
    const link = { uri: "https://files.example/v.mp4", readAt: 1_000 };
    expect(playableNow(link, 1_000 + TILE_LINK_MS - 1)).toBe(true);
    expect(playableNow(link, 1_000 + TILE_LINK_MS)).toBe(false);
    expect(playableNow({ uri: "file:///var/mobile/v.mov", readAt: 0 }, Date.now())).toBe(true);
  });
});

describe("our video player in the app", () => {
  const player = src("features/files/VideoPlayer.tsx");
  const bar = src("features/files/VideoBar.tsx");

  test("one live player at a time: taking the seat makes the one before give way, a voice message too", () => {
    expect(player).toMatch(/seat = giveWay;\s*if \(before && before !== giveWay\) before\(\);/);
    expect(player).toMatch(/takeSeat\(giveWay\);\s*stopPlayback\(\);/);
    expect(player).toContain("onVoiceStarts(giveWayToVoice);");
    // A tile mounts its player only once play is tapped, and lets it go with its screen or the app.
    expect(player).toContain("const [live, setLive] = useState(false);");
    expect(player).toContain("const focused = useIsFocused();");
    expect(player).toContain("const active = useAppActive(INACTIVE_GRACE_MS);");
    expect(player).toContain("const timer = setTimeout(() => releaseTo.current?.(), ENDED_REST_MS);");
  });

  test("never the system's controls, full screen or Now Playing entry; the time from the player's reports", () => {
    expect(player).toContain("nativeControls={false}");
    expect(player).toContain("fullscreenOptions={{ enable: false }}");
    expect(player).toContain("p.timeUpdateEventInterval = TIME_EVERY_S;");
    expect(player).not.toContain("showNowPlayingNotification");
    expect(player).not.toContain("enterFullscreen");
  });

  test("the timeline moves on the UI thread and seeks once, when the finger lifts", () => {
    expect(bar).toContain("const gesture = useExclusiveGestures(pan, tap);");
    expect(bar).toContain("scheduleOnRN(seekTo, momentAt(at, duration));");
    // Transform only: the played part is the whole line scaled from its left edge.
    expect(bar).not.toMatch(/\bwidth: (?:x|track\.value)/);
    expect(bar).toContain('accessibilityRole="adjustable"');
  });

  test("a video playing on its own is known to play", () => {
    const player = src("features/files/VideoPlayer.tsx");
    // A play from the player's setup reported before the listeners were on: the phase stayed new while it played, so
    // its controls never rested and a tap never paused it. It starts in an effect after them.
    expect(player).not.toContain("if (first.play) p.play();");
    const listened = player.indexOf('useEventListener(player, "playingChange"');
    const started = player.indexOf("    if (!first.play) return;");
    expect(listened).toBeGreaterThan(0);
    expect(started).toBeGreaterThan(listened);
  });

  test("the first page and the next page both offer controls, even after a video rested", () => {
    expect(initialViewerControls).toEqual({ chrome: true, zoomed: false, restore: false });
    const rested = viewerControls(initialViewerControls, "hide");
    expect(rested.chrome).toBe(false);
    expect(viewerControls(rested, "page")).toEqual(initialViewerControls);
    expect(viewerControls(viewerControls(rested, "zoom"), "page")).toEqual(initialViewerControls);
  });

  test("the controls sit on a shade that comes and goes with them", () => {
    const viewer = src("features/files/ImageViewer.tsx");
    // In the viewer: from well above the controls down to the screen's foot, over the bottom bar's own shade.
    expect(viewer).toContain("colors={VIDEO_SHADE}");
    expect(viewer).toContain("style={[styles.videoShade, { bottom: -bottom }]}");
    expect(viewer).toContain('videoShade: { position: "absolute", left: 0, right: 0, top: -VIDEO_SHADE_PAST },');
    // On a tile: one shade over it, in the same fade as its bar and its corner.
    const player = src("features/files/VideoPlayer.tsx");
    expect(player).toContain("colors={TILE_SHADE}");
    const bar = player.indexOf("<ControlsFade visible={shown} style={styles.tileBar}>");
    expect(player.indexOf("colors={TILE_SHADE}")).toBeLessThan(bar);
  });
});
