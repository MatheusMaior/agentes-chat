/**
 * Runs `ask` one at a time. Calls made while it runs start it once more when it ends: the answer on its way may be
 * from before what they are about.
 */
export function oneAsk(ask: () => Promise<unknown>): () => void {
  let running = false;
  let more = false;
  const start = () => {
    if (running) {
      more = true;
      return;
    }
    running = true;
    more = false;
    const done = () => {
      running = false;
      if (more) start();
    };
    ask().then(done, done);
  };
  return start;
}
