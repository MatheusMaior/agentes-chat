import { describe, expect, test } from "bun:test";
import type { AppNotification } from "../src";
import { isNotificationTag, pushTagsToClear, STALE_BATCH, staleBatches } from "../src/lib/shown-pushes";

describe("clear on read", () => {
  const ID = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607182";
  const OTHER = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607183";
  const NOW = Date.parse("2026-10-27T12:00:00Z");
  const item = (over: Partial<AppNotification> = {}) =>
    ({ id: ID, readAt: null, doneAt: null, snoozedUntil: null, ...over }) as AppNotification;
  const upserted = (over: Partial<AppNotification> = {}) =>
    ({ type: "notification.upserted", notification: item(over) }) as const;

  test("read, done or snoozed until later closes its notification; new and unread stays", () => {
    expect(pushTagsToClear(upserted({ readAt: "2026-10-27T11:59:00Z" }), NOW)).toEqual([ID]);
    expect(pushTagsToClear(upserted({ doneAt: "2026-10-27T11:59:00Z" }), NOW)).toEqual([ID]);
    expect(pushTagsToClear(upserted({ snoozedUntil: "2026-10-28T09:00:00Z" }), NOW)).toEqual([ID]);
    expect(pushTagsToClear(upserted(), NOW)).toEqual([]);
    // Back from a snooze: in the inbox again, unread, so it stays.
    expect(pushTagsToClear(upserted({ snoozedUntil: "2026-10-27T11:00:00Z" }), NOW)).toEqual([]);
  });

  test("gone from the inbox closes it; the badge's numbers close nothing by themselves", () => {
    expect(pushTagsToClear({ type: "notification.removed", id: ID }, NOW)).toEqual([ID]);
    expect(pushTagsToClear({ type: "notification.counts", unread: 0, waiting: 0 }, NOW)).toEqual([]);
  });

  test("only notification ids are asked about, once each, at most 100 per call", () => {
    expect(isNotificationTag(ID)).toBe(true);
    expect(isNotificationTag("agentes-quiet-1730000000000-abc")).toBe(false);
    expect(isNotificationTag("")).toBe(false);
    expect(isNotificationTag(42)).toBe(false);
    expect(staleBatches([])).toEqual([]);
    expect(staleBatches([ID, "agentes-quiet-1", ID, OTHER])).toEqual([[ID, OTHER]]);

    const ids = Array.from({ length: 250 }, (_, i) => `0192f1a0-7c3e-7a11-9b2c-${String(i).padStart(12, "0")}`);
    const batches = staleBatches(ids);
    expect(STALE_BATCH).toBe(100);
    expect(batches.map((b) => b.length)).toEqual([100, 100, 50]);
    expect(batches.flat()).toEqual(ids);
  });
});
