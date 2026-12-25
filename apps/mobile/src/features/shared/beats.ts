/**
 * One timer for every clock of the same pace (`useNow`). A screen holds several (its rows', its widgets', the requests'
 * that expire): each on a timer of its own drew the screen again at a moment of its own; on one beat they draw it once.
 */
interface Beat {
  clocks: Set<() => void>;
  stop: () => void;
}
const beats = new Map<number, Beat>();

function startBeat(every: number, first: number): Beat {
  const clocks = new Set<() => void>();
  const tell = () => {
    for (const read of [...clocks]) read();
  };
  let repeat: ReturnType<typeof setInterval> | undefined;
  const start = setTimeout(() => {
    repeat = setInterval(tell, every);
    tell();
  }, first);
  return {
    clocks,
    stop: () => {
      clearTimeout(start);
      if (repeat !== undefined) clearInterval(repeat);
    },
  };
}

/**
 * Calls `read` at each beat of `every` ms until the returned function runs. The first clock of a pace starts its beat,
 * `age` ms into it when the time it keeps is already that old; the next ones join it wherever it is.
 */
export function onBeat(every: number, read: () => void, age = 0): () => void {
  let beat = beats.get(every);
  if (!beat) {
    beat = startBeat(every, Math.min(every, Math.max(0, every - age)));
    beats.set(every, beat);
  }
  const { clocks, stop } = beat;
  clocks.add(read);
  return () => {
    clocks.delete(read);
    if (clocks.size > 0 || beats.get(every)?.clocks !== clocks) return;
    stop();
    beats.delete(every);
  };
}

/**
 * A clock that reads the time while it is in sight: at each beat of its pace, and at once as it comes back when the
 * time it keeps (read at `keptAt`) is older than that. Coming back sooner reads nothing: a glance at another tab and
 * back drew the whole screen again, in the middle of the change of tab.
 */
export function clockInSight(every: number, keptAt: () => number, read: () => void): (inSight: boolean) => void {
  let stop: (() => void) | null = null;
  return (inSight) => {
    if (!inSight) {
      stop?.();
      stop = null;
      return;
    }
    if (stop) return;
    const age = Date.now() - keptAt();
    const old = age >= every;
    stop = onBeat(every, read, old ? 0 : age);
    if (old) read();
  };
}
