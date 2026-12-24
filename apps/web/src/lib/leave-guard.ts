import { useEffect } from "react";
import { holdReload } from "./app-version";

/** While `active`, closing or reloading the page asks first, and the app doesn't move to its new version by itself. */
export function useLeaveGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    const release = holdReload();
    return () => {
      window.removeEventListener("beforeunload", ask);
      release();
    };
  }, [active]);
}
