import type { ApiClient } from "../api/client";
import type { NotificationEvent } from "../api/types";
import { isUuid } from "./format";

/**
 * Which notifications a device still shows for what the person already settled elsewhere (ADR 0071), for the browser
 * and the phone: each lists what it shows and takes the stale ones down its own way.
 */

/** At most this many ids in one `api.push.stale` call (the route's limit). */
export const STALE_BATCH = 100;

/** A shown notification's tag that is a notification's id (one shown while the app was in front has its own). */
export const isNotificationTag = (tag: unknown): tag is string => typeof tag === "string" && isUuid(tag);

/**
 * The shown notifications a realtime event makes stale: one read, done or snoozed until later comes in again
 * (`notification.upserted`), and one gone from the inbox (`notification.removed`: done, snoozed, resolved).
 */
export function pushTagsToClear(event: NotificationEvent, now: number = Date.now()): string[] {
  if (event.type === "notification.removed") return [event.id];
  if (event.type !== "notification.upserted") return [];
  const n = event.notification;
  if (n.readAt || n.doneAt) return [n.id];
  if (n.snoozedUntil && Date.parse(n.snoozedUntil) > now) return [n.id];
  return [];
}

/** The shown tags worth asking the server about, once each, in groups of at most `STALE_BATCH`. */
export function staleBatches(tags: readonly string[], size: number = STALE_BATCH): string[][] {
  const ids = [...new Set(tags.filter(isNotificationTag))];
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += size) batches.push(ids.slice(i, i + size));
  return batches;
}

/** Of the shown tags, the ones the server calls stale. */
export async function stalePushTags(api: ApiClient, tags: readonly string[]): Promise<string[]> {
  const stale: string[] = [];
  for (const batch of staleBatches(tags)) stale.push(...(await api.push.stale(batch)));
  return [...new Set(stale.filter(isNotificationTag))];
}
