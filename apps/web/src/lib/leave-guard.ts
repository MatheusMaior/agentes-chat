import { useEffect } from "react";
import { holdReload } from "./app-version";

/** Until the answer is called, closing or reloading the page asks first, and the app doesn't move to its new version by itself. */
export function holdPage() {
  const ask = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener("beforeunload", ask);
  const release = holdReload();
  return () => {
    window.removeEventListener("beforeunload", ask);
    release();
  };
}

/** `holdPage` while `active`. */
export function useLeaveGuard(active: boolean) {
  useEffect(() => (active ? holdPage() : undefined), [active]);
}
