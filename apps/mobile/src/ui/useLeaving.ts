import { useEffect, useRef, useState } from "react";

/**
 * A part on its way out, kept for the time it takes to fade: one that only unmounts is cut. `shown` is what to draw (the
 * last one there was, while it leaves) and `leaving` whether it is on its way. What stands around it takes its place
 * back when it is gone, never while it can still be seen. With `ms` 0 (Reduce Motion) it goes at once.
 */
export function useLeaving<T>(now: T | null, ms: number): { shown: T | null; leaving: boolean } {
  const last = useRef(now);
  const [gone, setGone] = useState(now === null);
  const here = now !== null;
  if (here) {
    last.current = now;
    if (gone) setGone(false);
  }
  useEffect(() => {
    if (here || gone) return;
    const timer = setTimeout(() => {
      last.current = null;
      setGone(true);
    }, ms);
    return () => clearTimeout(timer);
  }, [here, gone, ms]);
  if (here) return { shown: now, leaving: false };
  if (gone || ms === 0) return { shown: null, leaving: false };
  return { shown: last.current, leaving: true };
}
