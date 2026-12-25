/**
 * How long a pull to refresh holds the list down (`usePullRefresh`): until what it asked for came, and no longer than
 * this from a server that doesn't answer. With the phone on no network the reads wait for one, however long that is, so
 * the spinner says the pull was felt and lets go.
 */
export const pullHolds = (online: boolean): number => (online ? 8_000 : 700);

/**
 * Ends when `reads` do, whichever way, or after `most`: what comes later still lands where it goes. True when they came
 * by then; reads that say `false` ended without coming (`askNow`).
 */
export function endsBy(reads: Promise<unknown>, most: number): Promise<boolean> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(false), most);
    const end = (came: boolean) => () => {
      clearTimeout(timer);
      done(came);
    };
    reads.then((came) => end(came !== false)(), end(false));
  });
}
