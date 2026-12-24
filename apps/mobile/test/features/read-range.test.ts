import { expect, test } from "bun:test";
import { readRange } from "../../src/features/files/read-range";

test("one part of a phone's file: read from its place, the file closed after every read", async () => {
  let opened = 0;
  let content = new Uint8Array(20).map((_, i) => i);
  const open = () => {
    opened++;
    return {
      offset: 0,
      async readBytes(length: number) {
        return content.slice(this.offset, this.offset + length);
      },
      close: () => void opened--,
    };
  };
  expect([...(await readRange(open, 16, 20))]).toEqual([16, 17, 18, 19]);
  expect([...(await readRange(open, 4, 6))]).toEqual([4, 5]);
  expect(opened).toBe(0);
  // It shrank meanwhile: said, never sent short, and closed all the same.
  content = content.slice(0, 10);
  await expect(readRange(open, 8, 16)).rejects.toThrow("changed");
  expect(opened).toBe(0);
});
