/** What tells when the conversation shows (`listPlaced`). */
interface Shown {
  get(): boolean;
  subscribe(listener: () => void): () => void;
}

/** After it shows, its rows above the screen still measure themselves (ms). */
const SETTLES_MS = 400;
/** The longest one that never shows holds anything: its messages may be waiting for the network (ms). */
const LONGEST_MS = 4000;

/**
 * Holds what only fills idle moments (the hidden tabs' first drawing, faces at rest: `frameClock.holdIdle`) from the
 * moment a conversation starts to open until it shows. While it waits for its rows' layout the JavaScript thread looks
 * idle: on a slow phone, right after the launch, a hidden tab took it for over a second with the conversation still a
 * skeleton. Returns the release, for when the screen leaves.
 */
export function holdWhileOpening(shown: Shown, hold: () => () => void): () => void {
  if (shown.get()) return () => {};
  const release = hold();
  let timer = setTimeout(release, LONGEST_MS);
  const stop = shown.subscribe(() => {
    if (!shown.get()) return;
    clearTimeout(timer);
    timer = setTimeout(release, SETTLES_MS);
  });
  return () => {
    stop();
    clearTimeout(timer);
    release();
  };
}
