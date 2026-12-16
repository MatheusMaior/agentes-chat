import { keys, type Message } from "@agenteschat/client";
import { hashKey, type QueryClient } from "@tanstack/react-query";
import type { FrameClock } from "../../agent/clock";
import { prepareOpenings, type RowReads } from "./row-text";

/**
 * Metro evaluates imports on first use. The app layout already loads ChatHeader and MessageRow after
 * launch, but the code inside them still runs for the first time on tap. Load those leaves one idle
 * turn at a time. No mounted route, requests, read receipts or preview to get in the way of a tap.
 */
export const prepareScreen = idleModules([
  () => require("./screen/pills"),
  () => require("./screen/HeaderWho"),
  () => require("./sheets"),
  () => require("./MessageText"),
  () => require("./SwipeReply"),
]);

type Idle = (run: () => void) => () => void;

/**
 * An idle callback can land in the middle of a fling or the slide back to Chats. Keep its place in
 * the queue. The clock already skips those frames, so wait for one tick and ask for idle time again.
 * Leaving the list cancels either wait, including a tick that is already being delivered.
 */
export function betweenGestures(clock: FrameClock, idle: Idle): Idle {
  return (run) => {
    let left = false;
    const attempt = () => {
      if (left) return;
      if (!clock.idleHeld) return run();
      cancel = clock.subscribe(() => {
        if (left) return;
        cancel();
        cancel = idle(attempt);
      });
    };
    let cancel = idle(attempt);
    return () => {
      left = true;
      cancel();
    };
  };
}

/**
 * On a fresh launch the client's prefetch can finish after the first idle turn. Pick up each recent
 * page once, grouping arrivals on the same turn. Listen only until they arrive or Chats loses focus.
 * Never request a page, mark it read or subscribe the conversation list to its messages.
 */
export function prepareRecent(
  qc: QueryClient,
  orgId: string,
  channelIds: readonly string[],
  reads: RowReads,
  idle: Idle,
) {
  const cache = qc.getQueryCache();
  const missing = new Set(channelIds.map((id) => hashKey(keys.messages(orgId, id))));
  const batches: (() => void)[] = [];
  let queued: (() => void) | undefined;
  const collect = () => {
    queued = undefined;
    const pages: Message[][] = [];
    for (const hash of missing) {
      const messages = cache.get<Message[]>(hash)?.state.data;
      if (!messages) continue;
      missing.delete(hash);
      if (messages.length) pages.push(messages);
    }
    if (!missing.size) off();
    if (pages.length) batches.push(prepareOpenings(pages, reads, idle));
  };
  const off = cache.subscribe((event) => {
    if (event.type === "updated" && event.action.type === "success" && missing.has(event.query.queryHash))
      queued ??= idle(collect);
  });
  queued = idle(collect);
  return () => {
    off();
    queued?.();
    for (const cancel of batches) cancel();
  };
}

/** Cancel the next idle turn on blur. The next visit picks up at the first module still missing. */
export function idleModules(modules: readonly (() => void)[]) {
  let index = 0;
  return (idle: Idle) => {
    let cancel: (() => void) | undefined;
    const next = () => {
      if (index >= modules.length) return;
      cancel = idle(() => {
        const load = modules[index];
        if (!load) return;
        index++;
        load();
        next();
      });
    };
    next();
    return () => cancel?.();
  };
}
