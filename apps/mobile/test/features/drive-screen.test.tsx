import { expect, test } from "bun:test";
import { controls, press, pressable, seedState, show, until } from "../render";

const { DriveScreen } = await import("../../src/features/drive/DriveScreen");

const PAGE = 100;
/** The files on screen, by their cards' names. */
const files = () => controls().filter((name) => /^Report \d+/.test(name)).length;

test("Show more adds files, the server's next page comes by itself, again if it failed, and it goes once every file shows", async () => {
  const asked: (string | undefined)[] = [];
  const state = seedState();
  await show(<DriveScreen />, {
    state,
    server: (api) => {
      const { page } = api.artifacts;
      api.artifacts.page = async (org, filters, cursor) => {
        const [one] = (await page(org, filters)).artifacts;
        asked.push(cursor);
        if (asked.length === 2) throw new Error("the next page didn't load");
        const from = Number(cursor ?? 0);
        const count = cursor ? 60 : PAGE;
        const artifacts = Array.from({ length: count }, (_, i) => {
          const n = from + i;
          const updatedAt = new Date(Date.UTC(2026, 0, 1) - n * 60_000).toISOString();
          return { ...one, id: `f${n}`, title: `Report ${n}`, updatedAt };
        });
        return { artifacts, nextCursor: cursor ? null : String(PAGE) };
      };
    },
  });
  await until(() => expect(files()).toBeGreaterThan(0));
  const first = files();
  expect(first).toBeLessThan(PAGE);
  expect(asked).toEqual([undefined]);
  await press("Show more");
  expect(files()).toBe(first * 2);
  while (files() < PAGE) await press("Show more");
  // That page didn't load: every file there is shows, and Show more asks for it again.
  await until(() => expect(asked).toEqual([undefined, String(PAGE)]));
  await until(() => expect(pressable("Show more")).not.toBeNull());
  await press("Show more");
  await until(() => expect(files()).toBe(first * 6));
  expect(asked).toHaveLength(3);
  await press("Show more");
  expect(files()).toBe(PAGE + 60);
  expect(pressable("Show more")).toBeNull();
});
