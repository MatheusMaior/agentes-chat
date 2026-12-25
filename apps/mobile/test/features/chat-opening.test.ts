import { describe, expect, test } from "bun:test";
import { firstListFrame, initialListFrame, showsBar, whenIdle } from "../../src/features/chat/screen/reach";

describe("a conversation opening", () => {
  test("iOS reuses the first real screen layout to measure the rows, once", () => {
    const waiting = { listUp: false, size: null };
    const size = { width: 430, height: 932 };
    expect(firstListFrame(waiting, { ...size, width: 0 })).toBe(waiting);
    expect(firstListFrame(waiting, { ...size, height: 0 })).toBe(waiting);
    const open = firstListFrame(waiting, size);
    expect(open).toEqual({ listUp: true, size });
    expect(firstListFrame(open, { width: 932, height: 430 })).toBe(open);
    expect(firstListFrame(open, null)).toBe(open);
  });

  test("Android's scroll bar doesn't stand beside it: none until the push has ended or the first drag", () => {
    expect(showsBar("android", 0)).toBe(false);
    expect(showsBar("android", 1)).toBe(true);
    // The iPhone's shows only as a person scrolls.
    expect(showsBar("ios", 0)).toBe(true);
  });

  test("a missed layout and a list already mounted on Android keep the list's own measurement", () => {
    const open = firstListFrame({ listUp: false, size: null }, null);
    expect(open).toEqual({ listUp: true, size: null });
    expect(firstListFrame(open, { width: 390, height: 844 })).toBe(open);
  });

  test("a full iPhone push mounts its list with the screen and only trusts a usable window", () => {
    const size = { width: 390, height: 844 };
    expect(initialListFrame(true, true, () => size)).toEqual({ listUp: true, size });
    const rotating = initialListFrame(true, true, () => ({ ...size, height: 0 }));
    expect(rotating).toEqual({ listUp: false, size: null });
    expect(firstListFrame(rotating, size)).toEqual({ listUp: true, size });
  });

  test("a preview, explicit target or pane measures its own room, as does Android", () => {
    const noWindow = (): never => {
      throw new Error("The window isn't the list's viewport");
    };
    expect(initialListFrame(true, false, noWindow)).toEqual({ listUp: false, size: null });
    expect(initialListFrame(false, true, noWindow)).toEqual({ listUp: true, size: null });
    expect(initialListFrame(false, false, noWindow)).toEqual({ listUp: true, size: null });
  });

  test("an idle step runs once after its gap, and never once cancelled", async () => {
    let runs = 0;
    await new Promise<void>((done) =>
      whenIdle(() => {
        runs++;
        done();
      }),
    );
    expect(runs).toBe(1);
    let late = false;
    const cancel = whenIdle(() => {
      late = true;
    });
    cancel();
    await Bun.sleep(120);
    expect(late).toBe(false);
  });
});
