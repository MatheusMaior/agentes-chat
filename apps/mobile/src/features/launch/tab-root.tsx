import { useIsFocused } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { frameClock } from "@/agent/clock";
import { afterLaunch } from "@/lib/after-launch";
import { betweenGestures } from "../chat/prepare-screen";

/**
 * The hidden tabs waiting to draw, one per idle moment. Released in the same moment, Drive, Agentes and Caixa rendered
 * as one batch right after the splash left, a long stretch of the JavaScript thread while the person
 * starts to scroll or tap the home. For the same reason a list under the finger, a screen sliding in and a conversation
 * still on its way to showing (`holdWhileOpening`) go first.
 */
const waiting: (() => void)[] = [];
let drawing = false;
/** An idle moment once the app is in view, with no list under the finger and no screen sliding. */
export const whenFree = betweenGestures(frameClock, afterLaunch);

function drawNext() {
  const next = waiting.shift();
  if (!next) {
    drawing = false;
    return;
  }
  next();
  // The next one after this one's render (a frame later), at the idle moment after it.
  requestAnimationFrame(() => whenFree(drawNext));
}

/** `draw` runs on its turn; the returned function gives the turn up (the tab was shown before it came). */
function takeTurn(draw: () => void): () => void {
  waiting.push(draw);
  if (!drawing) {
    drawing = true;
    whenFree(drawNext);
  }
  return () => {
    const at = waiting.indexOf(draw);
    if (at >= 0) waiting.splice(at, 1);
  };
}

/**
 * Whether a tab other than Conversas draws its screen yet: once the tab is first shown, or once the app is in view and
 * the JavaScript thread has a moment (`afterLaunch`), one hidden tab per moment (`takeTurn`), whichever comes first. The
 * system's tabs mount every tab's root at launch, and drawn then Drive, Agentes and Caixa competed with Conversas for
 * the JavaScript thread and the network. Drawn after the launch, still hidden, the tab is ready by the
 * time it is opened, its scroll view in place before the system shows it (the large title folds with the scroll view it
 * finds there). A link straight to the tab focuses it: it draws at once.
 */
function useTabRootShown(): boolean {
  const focused = useIsFocused();
  const [shown, setShown] = useState(focused);
  if (focused && !shown) setShown(true);
  useEffect(() => (shown ? undefined : takeTurn(() => setShown(true))), [shown]);
  return shown || focused;
}

/**
 * A tab's screen, drawn on its turn (`useTabRootShown`). A part of its own, as it reads the tab's focus: the screen it
 * is handed is the same one each time, so opening a tab and leaving it draw nothing of the screen again.
 */
export function TabRoot({ children }: { children: ReactNode }): ReactNode {
  return useTabRootShown() ? children : null;
}
