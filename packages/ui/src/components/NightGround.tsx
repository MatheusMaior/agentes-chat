import { useEffect, useLayoutEffect, useRef } from "react";
import { cx } from "../cx";
import { pixelBurst } from "../sky/burst";
import { redrawSky, startSky } from "../sky/engine";
import { agentNight, type NightMode } from "../sky/night";
import { agentTones, spriteTone } from "../sky/tones";
import type { AgentColor } from "./AgentLook";

/** What keeps its own clicks on the night: a control, a link, a field. */
const OWN_CLICK =
  'button,a,input,textarea,select,label,[contenteditable="true"],[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[role="tab"],[role="switch"],[role="checkbox"],[role="slider"],[role="option"]';

/** How often the words' place is measured again, as the engine measures its boxes: never once a frame. */
const WORDS_MS = 400;

/**
 * The agent's night (ADR 0058 §19) behind everything else in its parent: a full screen's ground, the parent a
 * positioned box that makes its own stacking context (a dialog). The night stays as dark as the flat ground was at the
 * line of words under the screen (`words`), and no pixel agent passes in front of what it holds (`clear`). A click on
 * the night itself, never on what it holds or on a control, bursts the agent's pixels from there, except while held.
 * With no 2D canvas the parent's own background shows. Decorative: a presentation canvas with nothing to read.
 */
export function NightGround({
  color = "sky",
  mode,
  words,
  clear,
  className,
}: {
  color?: AgentColor;
  mode: NightMode;
  /** The line of words under the screen, found in the parent (`host`). */
  words?: (host: HTMLElement) => Element | null | undefined;
  /** What the night holds: the screen, its words, the dock. */
  clear?: (host: HTMLElement) => readonly (Element | null | undefined)[];
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const props = useRef({ color, mode, words, clear });
  props.current = { color, mode, words, clear };
  // Started as the parent is drawn: a full screen that comes in as one movement (a view transition) has its night from
  // the movement's first frame.
  useLayoutEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    if (!canvas || !host) return;
    let measuredAt = Number.NEGATIVE_INFINITY;
    let share: number | null = null;
    const wordsAt = () => {
      const now = performance.now();
      if (now - measuredAt < WORDS_MS) return share;
      measuredAt = now;
      const box = host.getBoundingClientRect();
      const line = props.current.words?.(host)?.getBoundingClientRect();
      share = line && line.height > 0 && box.height > 0 ? ((line.top + line.bottom) / 2 - box.top) / box.height : null;
      return share;
    };
    const held = () => [...(props.current.clear?.(host) ?? [])];
    const stop = startSky(
      canvas,
      agentNight(() => ({ color: props.current.color, mode: props.current.mode, words: wordsAt(), clear: held })),
    );
    const burst = (e: MouseEvent) => {
      const { color: now, mode: as } = props.current;
      const target = e.target;
      if (as === "held" || e.defaultPrevented || !(target instanceof Element) || target.closest(OWN_CLICK)) return;
      if (held().some((el) => el?.contains(target))) return;
      pixelBurst({ x: e.clientX, y: e.clientY }, agentTones(now), spriteTone(now));
    };
    host.addEventListener("click", burst);
    return () => {
      stop();
      host.removeEventListener("click", burst);
    };
  }, []);
  // Held still (or with reduced motion), only this sky draws again when its color or its mode changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the sky reads them through props.current on that frame
  useEffect(() => redrawSky(ref.current), [color, mode]);
  return <canvas ref={ref} className={cx("ac-sky", "ac-night", className)} />;
}
