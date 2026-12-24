import { prefersReducedMotion } from "@agenteschat/ui";
import { useLayoutEffect, useState } from "react";

/** Without motion (the person's choice, or a page that can't animate) a chart is whole at once. */
const still = () => prefersReducedMotion() || typeof Element.prototype.animate !== "function";

/** From 0 to 1 over `ms`, once, and again each time `key` changes. */
export function usePlay(ms: number, key: unknown = 0) {
  const [at, setAt] = useState(() => (still() ? 1 : 0));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` starts it again.
  useLayoutEffect(() => {
    if (still()) {
      setAt(1);
      return;
    }
    const start = performance.now();
    let frame = 0;
    setAt(0);
    const step = (now: number) => {
      const k = Math.max(0, Math.min(1, (now - start) / ms));
      setAt(k);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [ms, key]);
  return at;
}
