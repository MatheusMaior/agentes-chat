import { describe, expect, test } from "bun:test";
import { islandSize } from "../../src/features/island/logic";

const read = (file: string) => Bun.file(new URL(`../../src/features/${file}`, import.meta.url).pathname).text();
const style = (src: string, name: string) => src.match(new RegExp(`\\n  ${name}: \\{([^}]*)\\}`))?.[1] ?? "";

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

  test("the conversation's question card: each choice a row that grows, its words shrink to wrap", async () => {
    const src = await read("chat/cards.tsx");
    const opt = style(src, "opt");
    expect(opt).not.toMatch(/(^|[\s,{])height:/);
    expect(opt).toContain("minHeight");
    expect(style(src, "optText")).toContain("flexShrink: 1");
  });
});
