import { useCallback, useEffect, useRef, useState } from "react";

/** Past the way back of a pull let go, or of the spinner's, and the time the bar takes to say its height after it. */
const RESTS_MS = 1000;

/**
 * How far under its bar a list with the system's large title rests: the bar's `height` with the title whole. The bar
 * folds as the list goes under it, and stretches under a finger that pulls the list down and for as long as what it
 * holds is read again (`refreshing`): the list goes back to its top from there, so no height counts until nothing moves
 * it, and the tallest of those is the title's own. `hold` and `release`: a finger has the list, and lets it go.
 */
export function useRestingBar(height: number, refreshing: boolean) {
  const [rest, setRest] = useState(height);
  const now = useRef({ height, refreshing });
  now.current = { height, refreshing };
  const held = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settle = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!held.current && !now.current.refreshing) setRest((was) => Math.max(was, now.current.height));
    }, RESTS_MS);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another height, or a read that ends, starts the wait over
  useEffect(() => {
    settle();
    return () => clearTimeout(timer.current);
  }, [height, refreshing, settle]);
  const hold = useCallback(() => {
    held.current = true;
  }, []);
  const release = useCallback(() => {
    held.current = false;
    settle();
  }, [settle]);
  return { rest, hold, release };
}
