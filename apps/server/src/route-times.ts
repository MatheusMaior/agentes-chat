import { queryTrace } from "@agenteschat/db";
import { percentile } from "@agenteschat/engine";
import type { Context, MiddlewareHandler, Next } from "hono";
import { routeOf } from "./http/errors";
import { type Logger, loggedPath } from "./logger";

/** One route's requests in this process since the last `takeRouteTimes`, in ms, and the SQL statements they ran. */
export interface RouteTime {
  route: string;
  count: number;
  p95Ms: number;
  maxMs: number;
  totalMs: number;
  /** Statements per request, on average: a read that grows with its page (N+1) shows here. */
  queries: number;
  maxQueries: number;
}

/** Durations kept per route between takes: past it each new one replaces a random kept one, so the p95 stays fair. */
const SAMPLES = 512;
/** Routes `takeRouteTimes` returns: those that took the most time. */
export const ROUTES_KEPT = 20;
/** A request slower than this is written to the log with its route and statement count. */
export const SLOW_REQUEST_MS = 500;
/** A browser device's long poll waits on purpose: timed, never logged as slow. */
const WAITS = /\/poll$/;

const times = new Map<
  string,
  { count: number; totalMs: number; maxMs: number; samples: number[]; queries: number; maxQueries: number }
>();

/**
 * Times every API request by the route it matched (`GET /api/app/organizations/:orgId/agent-status`), ids left out,
 * with the SQL statements it ran (`queryTrace`); one slower than `SLOW_REQUEST_MS` goes to the log.
 */
export function timeRoutes(log?: Pick<Logger, "info">): MiddlewareHandler {
  return async (c: Context, next: Next) => {
    const started = performance.now();
    const trace = { count: 0 };
    try {
      await queryTrace.run(trace, next);
    } finally {
      const ms = performance.now() - started;
      const route = `${c.req.method} ${routeOf(c)}`;
      const t = times.get(route) ?? { count: 0, totalMs: 0, maxMs: 0, samples: [], queries: 0, maxQueries: 0 };
      times.set(route, t);
      t.count++;
      t.totalMs += ms;
      t.maxMs = Math.max(t.maxMs, ms);
      t.queries += trace.count;
      t.maxQueries = Math.max(t.maxQueries, trace.count);
      if (t.samples.length < SAMPLES) t.samples.push(ms);
      else {
        const i = Math.floor(Math.random() * t.count);
        if (i < SAMPLES) t.samples[i] = ms;
      }
      if (log && ms > SLOW_REQUEST_MS && !WAITS.test(c.req.path)) {
        log.info("slow request", {
          route,
          path: loggedPath(c.req.path),
          status: c.res.status,
          ms: Math.round(ms),
          queries: trace.count,
        });
      }
    }
  };
}

/** The routes that took the most time since the last call, the most first, and a fresh start for the next. */
export function takeRouteTimes(kept = ROUTES_KEPT): RouteTime[] {
  const taken = [...times].map(([route, t]) => ({
    route,
    count: t.count,
    p95Ms: Math.round(percentile(t.samples, 0.95)),
    maxMs: Math.round(t.maxMs),
    totalMs: Math.round(t.totalMs),
    queries: Math.round((t.queries / t.count) * 10) / 10,
    maxQueries: t.maxQueries,
  }));
  times.clear();
  return taken.sort((a, b) => b.totalMs - a.totalMs).slice(0, kept);
}
