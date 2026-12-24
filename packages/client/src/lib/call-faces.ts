/**
 * Agents' faces in a call (ADR 0297): the voice service sends small events and captions for each agent; each device
 * draws the faces itself. This file reads the events, keeps each agent's face state, and turns "look at that person"
 * into a direction in this device's layout.
 */
import { type CameraReaction, isCameraReaction } from "@agenteschat/ui/camera/catalog";

export type FaceEvent =
  | { k: "gaze"; to: string | null }
  | { k: "nod"; amp: number }
  | { k: "speak"; p: "pre" | "start" | "end" }
  | { k: "expr"; e: "happy"; ms: number }
  /** A reaction to what was said, played on the agent's camera (`CAMERA_REACTIONS`). */
  | { k: "react"; r: CameraReaction }
  /**
   * It walks over to the desk of `to` (an identity) in their shared office from `at` (ms since the epoch), or, `to`
   * null, starts back to its own: an agent asking another in the call (`camera/office.ts`).
   */
  | { k: "walk"; to: string | null; at: number };

export interface Caption {
  id: string;
  /** `u:<userId>` or `a:<agentId>`. */
  speaker: string;
  text: string;
  final: boolean;
  lang: string | null;
}

/** A line whose speaker is talking and whose words are not written yet: their face and the voice's bars. */
export const captionWaiting = (c: Pick<Caption, "text" | "final">) => !c.final && !c.text.trim();

/** A caption line on this device, with when its newest update came. */
export interface CaptionLine extends Caption {
  at: number;
}

/**
 * How long a line's bars wait with no update. The voice moves a talking speaker's line every 0.8 s while it hears new
 * words and ends it with a final, which this device never gets when its connection drops or the voice restarts mid-turn.
 */
export const CAPTION_WAIT_MS = 9000;

/** The lines without the bars last updated at or before `before`; the same list when none go. */
export function withoutWaitsBefore(lines: readonly CaptionLine[], before: number): CaptionLine[] {
  const next = lines.filter((c) => !(captionWaiting(c) && c.at <= before));
  return next.length === lines.length ? (lines as CaptionLine[]) : next;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function parseFaceEvent(raw: unknown): FaceEvent | null {
  if (!isObj(raw)) return null;
  switch (raw.k) {
    case "gaze":
      return raw.to === null || typeof raw.to === "string" ? { k: "gaze", to: raw.to } : null;
    case "nod":
      return typeof raw.amp === "number" && Number.isFinite(raw.amp) ? { k: "nod", amp: clamp(raw.amp, 0, 0.3) } : null;
    case "speak":
      return raw.p === "pre" || raw.p === "start" || raw.p === "end" ? { k: "speak", p: raw.p } : null;
    case "expr":
      return raw.e === "happy" && typeof raw.ms === "number"
        ? { k: "expr", e: "happy", ms: clamp(raw.ms, 0, 5000) }
        : null;
    case "react":
      return isCameraReaction(raw.r) ? { k: "react", r: raw.r } : null;
    case "walk":
      return (raw.to === null || (typeof raw.to === "string" && raw.to.startsWith("a:"))) &&
        typeof raw.at === "number" &&
        Number.isFinite(raw.at)
        ? { k: "walk", to: raw.to, at: raw.at }
        : null;
    default:
      return null;
  }
}

export function parseCaption(raw: unknown): Caption | null {
  if (!isObj(raw)) return null;
  const { id, speaker, text, final, lang } = raw;
  if (typeof id !== "string" || typeof speaker !== "string" || typeof text !== "string") return null;
  return {
    id,
    speaker,
    text: text.slice(0, 2000),
    final: final === true,
    lang: typeof lang === "string" ? lang : null,
  };
}

export interface FaceState {
  /** Whom it looks at (an identity), null when away. */
  gaze: string | null;
  /** Grows on each nod: a face plays one nod per new value. */
  nodKey: number;
  nodAmp: number;
  /** `pre`: about to speak (inhales, looks at whom it answers). */
  speak: "pre" | "start" | null;
  /** A short happy face until this time (ms). */
  happyUntil: number;
  /** The last reaction and when it came (ms); `key` grows on each, so the same one twice plays twice. */
  reaction: { id: CameraReaction; key: number; at: number } | null;
  /** Its walk to another agent's desk in their shared office: when it set off and started back (ms), on this clock. */
  walk: { to: string; at: number; back: number | null } | null;
}

export const FACE_IDLE: FaceState = {
  gaze: null,
  nodKey: 0,
  nodAmp: 0,
  speak: null,
  happyUntil: 0,
  reaction: null,
  walk: null,
};

/** How far the voice service's clock may be from this device's before its time is taken as "now". */
const CLOCK_SKEW_MS = 5000;

export function applyFaceEvent(state: FaceState, event: FaceEvent, now: number): FaceState {
  switch (event.k) {
    case "gaze":
      return { ...state, gaze: event.to };
    case "nod":
      return { ...state, nodKey: state.nodKey + 1, nodAmp: event.amp };
    case "speak":
      return { ...state, speak: event.p === "end" ? null : event.p };
    case "expr":
      return { ...state, happyUntil: now + event.ms };
    case "react":
      return { ...state, reaction: { id: event.r, key: (state.reaction?.key ?? 0) + 1, at: now } };
    case "walk": {
      // Every device draws the walk from the same start; a device whose clock is far off draws it from when it heard.
      const at = Math.abs(event.at - now) < CLOCK_SKEW_MS ? event.at : now;
      if (event.to) return { ...state, walk: { to: event.to, at, back: null } };
      return state.walk && state.walk.back === null ? { ...state, walk: { ...state.walk, back: at } } : state;
    }
  }
}

/** Where a tile sits on screen (any unit, the same for all). */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The look of a face in `from` toward the tile `to`: a unit-ish `[dx, dy]` in -1..1 (the avatar's `gaze`). The viewer
 * (`"me"`) is looked at straight out (`[0, 0]`); null (nobody, or a tile not on screen) is no gaze.
 */
export function gazeToward(from: Box, to: Box | "me" | null): [number, number] | null {
  if (to === "me") return [0, 0];
  if (!to) return null;
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  const len = Math.hypot(dx, dy);
  if (len < 1) return [0, 0];
  return [Number((dx / len).toFixed(3)), Number((dy / len).toFixed(3))];
}

/** A voice's level (0..1) from its root mean square, scaled so that ordinary speech reads as 0.1 to 0.3. */
export const levelOfRms = (rms: number) => Math.min(1, rms * 3);

/** Root mean square of time-domain samples, 0..1. */
export function rmsOf(samples: Float32Array): number {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.sqrt(sum / samples.length);
}

/**
 * The level (0..1) of 8-bit time-domain samples (an `AnalyserNode`'s bytes). They round down, so any sound at all, however
 * faint, reads as about 0.016.
 */
export function rmsOfBytes(samples: Uint8Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const b of samples) {
    const v = (b - 128) / 128;
    sum += v * v;
  }
  return levelOfRms(Math.sqrt(sum / samples.length));
}
