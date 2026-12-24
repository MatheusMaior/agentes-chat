import { watchSight } from "@agenteschat/ui";
import { UNSEEN_MS } from "../src/lib/unseen";

/** The page hidden and seen again as the browser says it, with the wait before what it shows rests cut to a moment. */
export function pageSight() {
  const { setTimeout: real } = globalThis;
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) =>
    real(run, ms === UNSEEN_MS ? 40 : ms, ...rest)) as typeof setTimeout;
  const stop = watchSight();
  const wait = (ms: number) => new Promise((r) => real(r, ms));
  const show = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  return {
    /** Hidden for `ms`: 80 is past the wait, 10 a quick look elsewhere. */
    hide: async (ms = 80) => {
      show(true);
      await wait(ms);
    },
    see: () => show(false),
    restore: () => {
      show(false);
      Reflect.deleteProperty(document, "hidden");
      stop();
      globalThis.setTimeout = real;
    },
  };
}
