import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mediaRowAxis } from "../../src/ui/media-row";
import { readingMiddle } from "../../src/ui/type-scale";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("MediaRow", () => {
  test("a wrapped name keeps its first line on the face's middle, and what ends the line sits there too", () => {
    // Subhead (15 on 20) is read 11.2 down its line: beside a face of 32 the words come down, the face stays.
    const subhead = { middle: readingMiddle(15, 20) };
    expect(mediaRowAxis(32, subhead).face).toBe(0);
    expect(mediaRowAxis(32, subhead).words).toBeCloseTo(4.8);
    expect(mediaRowAxis(24, subhead).words).toBeCloseTo(0.8);
    // At a larger text size the line is read lower than a small face's middle: the face comes down instead.
    const large = { middle: readingMiddle(19.5, 26) };
    expect(mediaRowAxis(24, large).face).toBeCloseTo(large.middle - 12);
    expect(mediaRowAxis(24, large).words).toBe(0);
    const row = src("ui/MediaRow.tsx");
    expect(row).toContain('head: { flexDirection: "row", alignItems: "flex-start" }');
    expect(row).toContain("<View style={[styles.end, { height: side + 2 * axis.face }]}>{end}</View>");
    // The largest letters leave a name no width beside a time: what ends the line goes under it.
    expect(row).toContain("{fullWidth ? end : null}");
  });
});
