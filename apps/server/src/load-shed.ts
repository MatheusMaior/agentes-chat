import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Logger } from "./logger";

/** How long each reading of the load covers. */
export const LOAD_SAMPLE_MS = 5_000;
/** Open sockets of one person (all their tabs and workspaces) in one process; past it a new one is refused. */
export const MAX_SOCKETS_PER_PERSON = 50;

/** Past any of these the process is overloaded; 0 turns that one off. */
export interface LoadLimits {
  /** The event loop's p99 delay over the last reading. */
  eventLoopMs: number;
  /** A `select 1`, waiting for a pool connection included. */
  dbWaitMs: number;
  /** The app's open sockets in this process. */
  sockets: number;
}

export type Overload = "event_loop" | "database" | "sockets";

/**
 * Whether this process is overloaded now, so it turns new work away (`busyResponse`) instead of queueing everyone
 * behind it. The event loop and the database are read every `sampleMs`, the sockets at each call. A `select 1`
 * still unanswered counts for as long as it has waited.
 */
export function watchLoad(
  deps: { ping: () => Promise<unknown>; sockets: () => number; limits: LoadLimits; log: Pick<Logger, "warn"> },
  sampleMs = LOAD_SAMPLE_MS,
) {
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  let lagMs = 0;
  let dbMs = 0;
  let pingSince: number | null = null;
  let was: Overload | null = null;
  const dbWait = () => Math.max(dbMs, pingSince === null ? 0 : performance.now() - pingSince);
  const overloaded = (): Overload | null => {
    const { eventLoopMs, dbWaitMs, sockets } = deps.limits;
    if (eventLoopMs > 0 && lagMs > eventLoopMs) return "event_loop";
    if (dbWaitMs > 0 && dbWait() > dbWaitMs) return "database";
    if (sockets > 0 && deps.sockets() >= sockets) return "sockets";
    return null;
  };
  const timer = setInterval(() => {
    lagMs = histogram.count > 0 ? histogram.percentile(99) / 1e6 : 0;
    histogram.reset();
    if (pingSince === null) {
      const since = performance.now();
      pingSince = since;
      void deps
        .ping()
        .catch(() => {})
        .finally(() => {
          dbMs = performance.now() - since;
          pingSince = null;
        });
    }
    const now = overloaded();
    if (now !== was) {
      deps.log.warn(now ? "overloaded: turning new sockets and reads away" : "no longer overloaded", {
        because: now ?? was,
        eventLoopP99Ms: Math.round(lagMs),
        dbWaitMs: Math.round(dbWait()),
        sockets: deps.sockets(),
      });
      was = now;
    }
  }, sampleMs);
  timer.unref();
  return {
    overloaded,
    stop() {
      clearInterval(timer);
      histogram.disable();
    },
  };
}

/** A read that started no query for this long gives its place up: it waits on a computer or a provider, not on the database. */
const READ_PLACE_MS = 1_000;
/**
 * A read that waited this long in line is turned away: the app tries again at a moment of its own. The apps give a read
 * up after 30 seconds (`READ_TIMEOUT_MS`).
 */
const READ_WAIT_MS = 20_000;

/**
 * The apps' reads, at most `atOnce` at a time; the next ones wait in line. A read makes its queries one after another:
 * when hundreds share the pool at once (every open app reading again after a restart), each query of each waits for a
 * connection, so the ones with most queries take longest and nothing else gets one. The line takes one read of each
 * person (`who`) in turn, so nobody waits behind another's whole screen, and of one person the newest and the oldest by
 * turns: what they just opened goes before what their app reads again by itself, and none is passed over for ever.
 * Null: it waited too long and was not read.
 */
export function readsInLine(atOnce: number, { placeMs = READ_PLACE_MS, waitMs = READ_WAIT_MS } = {}) {
  let reading = 0;
  /** Each person's waiting reads, the oldest first; the person at the front has the next turn. */
  const line = new Map<string, { reads: Set<() => void>; newest: boolean }>();
  const leaveLine = (who: string, go: () => void) => {
    const theirs = line.get(who);
    theirs?.reads.delete(go);
    if (theirs?.reads.size === 0) line.delete(who);
  };
  const turn = (who: string) =>
    new Promise<boolean>((resolve) => {
      const go = () => {
        clearTimeout(late);
        resolve(true);
      };
      const late = setTimeout(() => {
        leaveLine(who, go);
        resolve(false);
      }, waitMs);
      const theirs = line.get(who);
      if (theirs) theirs.reads.add(go);
      else line.set(who, { reads: new Set([go]), newest: true });
    });
  const next = () => {
    const [first] = line;
    if (!first) return false;
    const [who, theirs] = first;
    const go = [...theirs.reads].at(theirs.newest ? -1 : 0);
    theirs.newest = !theirs.newest;
    line.delete(who);
    if (go) theirs.reads.delete(go);
    if (theirs.reads.size > 0) line.set(who, theirs);
    go?.();
    return true;
  };
  /** `queries`: how many this read has started so far. */
  return async <T>(who: string, read: () => Promise<T>, queries = () => 0): Promise<T | null> => {
    if (reading < atOnce) reading++;
    else if (!(await turn(who))) return null;
    let left = false;
    let started = queries();
    const leave = () => {
      if (left) return;
      left = true;
      clearInterval(timer);
      if (!next()) reading--;
    };
    const timer = setInterval(() => {
      const before = started;
      started = queries();
      if (started === before) leave();
    }, placeMs);
    try {
      return await read();
    } finally {
      leave();
    }
  };
}

/** 5 to 15 seconds: clients turned away together don't all come back in the same second. */
export const retryAfterSeconds = (random = Math.random) => 5 + Math.floor(random() * 11);

/** The answer of an overloaded process: try again later, here or (behind a proxy) at another process. */
export const busyResponse = () =>
  Response.json(
    { error: { code: "server_busy", message: "The server is busy. Trying again in a few seconds." } },
    { status: 503, headers: { "retry-after": String(retryAfterSeconds()), "cache-control": "no-store" } },
  );
