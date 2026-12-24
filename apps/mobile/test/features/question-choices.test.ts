import { describe, expect, test } from "bun:test";
import { islandSize } from "../../src/features/island/logic";

describe("an agent's answer choices grow with their text and wrap", () => {
  test("long choices and the keyboard limit the open overlay's height without moving its sides", () => {
    const available = { width: 320, camera: false, openHeight: 200, openMax: 560, touch: 48 };
    const short = islandSize("open", available);
    expect(short.h).toBe(available.openHeight);
    const long = { ...available, openHeight: 900 };
    expect(islandSize("open", long)).toEqual({ w: short.w, h: available.openMax });
    const typing = { ...long, openMax: 184 };
    expect(islandSize("open", typing)).toEqual({ w: short.w, h: typing.openMax });
    expect(islandSize("pill", typing)).toEqual(islandSize("pill", available));
  });
});
