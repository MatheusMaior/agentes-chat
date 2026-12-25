import { useEffect, useRef, useState } from "react";

/**
 * A pull to refresh whose art tells what is going on (`LargeTitleScreen`'s `pullArt`): at rest, off for the news, and
 * back with them.
 */
export type PullStage = "rest" | "away" | "back";

/** The least it is away, however fast the news come: less is a flicker, not a flight. */
const AWAY_MS = 700;
/** How long the page stays down once it is back, for the person to see it. */
const BACK_MS = 420;

/**
 * Where a pull stands: away from the moment it reloads (`refreshing`), and back for a moment once that ends and it was
 * away long enough. The page stays down until it rests again. `told` false (a pull with no art): always at rest.
 */
export function usePullStage(refreshing: boolean, told: boolean): PullStage {
  const [stage, setStage] = useState<PullStage>("rest");
  const left = useRef(0);
  // Set while drawing: the frame that says it reloads already has it away.
  if (told && refreshing && stage !== "away") setStage("away");
  useEffect(() => {
    if (stage === "away") left.current = performance.now();
  }, [stage]);
  useEffect(() => {
    if (stage === "rest" || refreshing) return;
    const wait = stage === "away" ? Math.max(0, AWAY_MS - (performance.now() - left.current)) : BACK_MS;
    const timer = setTimeout(() => setStage(stage === "away" ? "back" : "rest"), wait);
    return () => clearTimeout(timer);
  }, [stage, refreshing]);
  return stage;
}
