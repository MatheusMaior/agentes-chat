import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/**
 * Which of `steps` forms of an action line (`.ac-actline`: its words, then its actions) `fits` takes, the longest
 * first, as `useFitStep` does for one line of text: it steps down before paint while `fits` says no. It starts over
 * when `key` (the words) changes, when the line grows, when the actions change width by themselves (a pill that came
 * or went, a button's new words: a change no step made) and when the page's fonts load. A line that only got narrower
 * keeps its form and is measured again: a longer form fits no better there. A form that still doesn't fit is the last.
 */
export function useLineFit(
  ref: RefObject<HTMLElement | null>,
  steps: number,
  key: string,
  fits: (line: HTMLElement) => boolean,
): number {
  // `round`: a new measure at the same step still renders, so it is measured again.
  const [state, setState] = useState({ key, step: 0, round: 0 });
  if (state.key !== key) setState({ key, step: 0, round: 0 });
  const step = state.key === key ? state.step : 0;
  // How wide the actions were at the last step's paint: another width is new content.
  const drawn = useRef<number | null>(null);
  useLayoutEffect(() => {
    const line = ref.current;
    if (!line) return;
    drawn.current = line.lastElementChild?.getBoundingClientRect().width ?? null;
    if (step < steps - 1 && !fits(line)) setState({ key, step: step + 1, round: 0 });
  });
  useLayoutEffect(() => {
    const line = ref.current;
    const acts = line?.lastElementChild;
    if (!line || !acts || typeof ResizeObserver === "undefined") return;
    let width = line.clientWidth;
    const observer = new ResizeObserver(() => {
      const now = line.clientWidth;
      const seen = drawn.current;
      const changed = seen !== null && Math.abs(acts.getBoundingClientRect().width - seen) > 0.5;
      if (now === width && !changed) return;
      const over = now > width || changed;
      width = now;
      // Committed here, before this frame paints: a render left to the scheduler would show the wrapped line first.
      flushSync(() => setState((s) => ({ ...s, step: over ? 0 : s.step, round: s.round + 1 })));
    });
    observer.observe(line);
    observer.observe(acts);
    return () => observer.disconnect();
  }, [ref]);
  useLayoutEffect(() => {
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (!fonts?.addEventListener) return;
    const again = () => setState((s) => ({ ...s, step: 0, round: s.round + 1 }));
    fonts.addEventListener("loadingdone", again);
    return () => fonts.removeEventListener("loadingdone", again);
  }, []);
  return Math.min(step, steps - 1);
}
