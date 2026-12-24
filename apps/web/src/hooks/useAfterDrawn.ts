import { nextFrame } from "@agenteschat/client";
import { useEffect, useEffectEvent } from "react";

/** Runs `then` once `drawn` turned true and is on screen: two frames later. */
export function useAfterDrawn(drawn: boolean, then: () => void) {
  const run = useEffectEvent(then);
  useEffect(() => {
    if (!drawn) return;
    let cancel = nextFrame(() => {
      cancel = nextFrame(() => run());
    });
    return () => cancel();
  }, [drawn]);
}
