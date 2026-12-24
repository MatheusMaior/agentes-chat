import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dayInView } from "../../src/features/chat/logic";
import { toastToneOf } from "../../src/ui/palette";
import { message } from "./fixtures";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

describe("the floating date while the conversation scrolls", () => {
  test("the day of the topmost row in view that has one: a day line, else a message", () => {
    const m = message({ id: "a", createdAt: "2026-10-30T12:00:00.000Z" });
    expect(
      dayInView([
        { index: 4, item: { kind: "message", message: m } },
        { index: 3, item: { kind: "unseen" } },
        { index: 5, item: { kind: "day", iso: "2026-10-31T00:00:00.000Z" } },
      ]),
    ).toBe("2026-10-30T12:00:00.000Z");
    expect(dayInView([{ index: 2, item: { kind: "day", iso: "2026-10-29T00:00:00.000Z" } }])).toBe(
      "2026-10-29T00:00:00.000Z",
    );
    expect(dayInView([{ index: 1, item: { kind: "run" } }])).toBeNull();
    expect(dayInView([])).toBeNull();
  });

  test("none while the list's first row is in view: above it are the greeting and the setup card, which have no day", () => {
    const m = message({ id: "a", createdAt: "2026-10-30T12:00:00.000Z" });
    expect(
      dayInView([
        { index: 0, item: { kind: "day", iso: "2026-10-30T00:00:00.000Z" } },
        { index: 1, item: { kind: "message", message: m } },
      ]),
    ).toBeNull();
    expect(dayInView([{ index: 1, item: { kind: "message", message: m } }])).toBe("2026-10-30T12:00:00.000Z");
  });

  test("the day it keeps stays the same string while rows of that day pass the top, so scrolling skips re-renders", () => {
    const at = (createdAt: string) => [
      { index: 3, item: { kind: "message", message: message({ id: createdAt, createdAt }) } },
    ];
    const prev = "2026-10-30T12:00:00.000Z";
    expect(dayInView(at(new Date(new Date(prev).getTime() + 60_000).toISOString()), prev)).toBe(prev);
    expect(dayInView(at("2026-10-27T12:00:00.000Z"), prev)).toBe("2026-10-27T12:00:00.000Z");
    expect(dayInView([], prev)).toBeNull();
  });
});

describe("toasts carry their tone in the icon", () => {
  test("a failure is danger, a done check success, any other icon neutral; a tone given wins", () => {
    expect(toastToneOf("x")).toBe("danger");
    expect(toastToneOf("alert")).toBe("danger");
    expect(toastToneOf(undefined)).toBe("success");
    expect(toastToneOf("check")).toBe("success");
    expect(toastToneOf("copy")).toBe("neutral");
    expect(src("ui/Toast.tsx")).toContain("item.tone ?? toastToneOf(item.icon)");
  });
});
