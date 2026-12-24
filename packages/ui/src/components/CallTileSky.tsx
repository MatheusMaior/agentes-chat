import { useRef } from "react";
import type { AgentColorName } from "../agent/engine.js";
import { gradientOf } from "../agent/engine.js";
import type { SkyOptions } from "../sky/engine";
import { callTones, pixelOf } from "../sky/math";
import { RINGS_FADE_MS, type RippleMode, ringsShown, ripplesField, ripplesMotes, ripplesMove } from "../sky/ripples";
import type { CallTileState } from "./CallTile";
import { PixelSky } from "./PixelSky";

const MODE: Record<CallTileState, RippleMode> = {
  speaking: "speaking",
  listening: "listening",
  thinking: "thinking",
  working: "thinking",
  ringing: "quiet",
  connecting: "quiet",
};

const SILENT = { current: 0 };

/** A few frames past the fade before the sky stands still: the last one it draws has no trace of a ring. */
const SETTLE_MS = RINGS_FADE_MS + 100;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The sky's options for one agent's tile: read again on every frame, so its state and voice change it live. `since`:
 * how long ago (ms) it started to speak, or stopped.
 */
export function callTileSkyOptions(
  color: AgentColorName,
  mode: RippleMode,
  level: { current: number },
  aspect: () => number,
  since = Number.POSITIVE_INFINITY,
): SkyOptions {
  const mote = pixelOf(gradientOf(color)[0]);
  const ratio = aspect();
  const rings = ringsShown(mode, since);
  return {
    pixel: 3,
    still: !ripplesMove(mode) && since >= SETTLE_MS,
    // Its rings are the agent's voice: they keep moving with the window behind another, as the call does.
    signal: true,
    surface: "--sunken",
    palette: (surface) => callTones(color, surface),
    light: 0,
    base: (u, v, t) => ripplesField(u, v, t, rings, Math.min(1, Math.max(0, level.current)), ratio),
    after:
      mode === "thinking"
        ? (f) => {
            for (const [x, y] of ripplesMotes(f.still ? 0 : f.t, f.w, f.h))
              for (let dy = 0; dy < 2; dy++)
                for (let dx = 0; dx < 2; dx++) {
                  const px = x + dx;
                  const py = y + dy;
                  if (px >= 0 && py >= 0 && px < f.w && py < f.h) f.buf[py * f.w + px] = mote;
                }
          }
        : undefined,
  };
}

/**
 * An agent's call tile backdrop, "voice ripples": a quiet sky in the agent's color that follows the theme
 * (`callTones`, so its face reads in front), rings travelling out from behind the face with its voice (none while
 * it is silent), three pixel motes circling it while it thinks (`sky/ripples`).
 * One canvas on the shared sky loop: held off screen and while nobody looks, drawn once with reduced motion.
 */
export function CallTileSky({
  color = "sky",
  state,
  level = SILENT,
}: {
  color?: AgentColorName;
  /** The tile's state: speaking, listening, thinking; ringing, connecting or none shows the field alone. */
  state?: CallTileState;
  /** The voice's level, 0..1 (a ref the media layer writes), read on every frame while it speaks. */
  level?: { current: number };
}) {
  const box = useRef<HTMLSpanElement>(null);
  const mode = state ? MODE[state] : "quiet";
  const speaking = mode === "speaking";
  const turned = useRef({ speaking, at: Number.NEGATIVE_INFINITY });
  /** How long ago it started or stopped speaking; with reduced motion nothing fades, so always long ago. */
  const since = () => {
    const now = performance.now();
    if (turned.current.speaking !== speaking) turned.current = { speaking, at: now };
    const ago = now - turned.current.at;
    // Asked only while a fade could run: this is read on every frame.
    return ago < SETTLE_MS && reduced() ? Number.POSITIVE_INFINITY : ago;
  };
  const aspect = () => {
    const el = box.current;
    return el?.clientHeight ? el.clientWidth / el.clientHeight : 16 / 9;
  };
  return (
    <span ref={box} className="ac-call-sky" aria-hidden="true" data-mode={mode}>
      <PixelSky options={() => callTileSkyOptions(color, mode, level, aspect, since())} />
    </span>
  );
}
