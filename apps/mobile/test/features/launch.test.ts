import { describe, expect, test } from "bun:test";
import { FOUND, FOUND_TOTAL, glassAt, SHARDS, shardAt, waitLine } from "../../src/features/launch/logic";

describe("launch splash: hide and seek", () => {
  test("one line only once it's late: why it waits", () => {
    expect(waitLine(false, true)).toBeNull();
    expect(waitLine(true, false)).toBe("slow");
    expect(waitLine(true, true)).toBe("offline");
  });

  test("the glass bursts into pixels that fly off and are gone before the agent is", () => {
    expect(glassAt(0)).toBe(1);
    expect(glassAt(FOUND.glass)).toBe(0);
    expect(SHARDS.length).toBeGreaterThan(40);
    for (const shard of SHARDS) {
      expect(shardAt(shard, 0)).toBeNull();
      expect(shardAt(shard, FOUND.burst)).toBeNull();
      const mid = shardAt(shard, FOUND.burst / 2);
      expect(mid).not.toBeNull();
      expect(Math.hypot(mid?.dx ?? 0, mid?.dy ?? 0)).toBeLessThanOrEqual(shard.reach);
    }
    expect(FOUND.burst).toBeLessThanOrEqual(FOUND_TOTAL);
  });
});
