import { expect, mock, test } from "bun:test";
import "../native";

const files = await import("expo-file-system");
/** What the phone's storage does with each read, in order: a font it couldn't read, then every one after it. */
const reads: string[] = [];
mock.module("expo-file-system", () => ({
  ...files,
  File: class {
    bytes = async () => {
      reads.push(reads.length === 0 ? "failed" : "read");
      if (reads.length === 1) throw new Error("no file");
      return new Uint8Array();
    };
  },
}));
const { penFaces } = await import("../../src/features/usage/poster-pen");

test("a font that couldn't be read once is read again by the next picture, then never more", async () => {
  await expect(penFaces()).rejects.toThrow("no file");
  await penFaces();
  await penFaces();
  expect(reads).toEqual(["failed", "read", "read"]);
});
