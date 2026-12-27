import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateZipEntry, listZip, type ZipStreamEntry, zipPaths, zipStream } from "../src";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Bytes that arrive in several chunks. */
const streamOf = (...parts: string[]) => new Blob(parts).stream();
const collect = async (entries: Parameters<typeof zipStream>[0]) =>
  new Uint8Array(await new Response(zipStream(entries)).arrayBuffer());
const contents = (zip: Uint8Array) =>
  Object.fromEntries(listZip(zip).map((e) => [e.path, dec.decode(inflateZipEntry(zip, e))]));

describe("zipStream", () => {
  test("what goes in comes out: bytes and streams, packed or not, an empty file, names in any script", async () => {
    const zip = await collect([
      { path: "Relatórios" },
      { path: "Relatórios/março.txt", data: streamOf("um ", "dois"), modified: new Date("2026-03-04T05:06:08Z") },
      { path: "Relatórios/写真.jpg", data: enc.encode("raw".repeat(100_000)), packed: true },
      { path: "empty.txt", data: new Uint8Array() },
    ]);
    expect(contents(zip)).toEqual({
      "Relatórios/março.txt": "um dois",
      "Relatórios/写真.jpg": "raw".repeat(100_000),
      "empty.txt": "",
    });
    // Packed bytes are copied, never deflated again.
    expect(listZip(zip)[1]?.compressed).toBeGreaterThan(300_000);
  });

  test("another reader takes it, its empty folders and an entry written as past 4 GiB too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zip-stream-"));
    try {
      const file = join(dir, "a.zip");
      const big = { path: "Big/four.txt", data: enc.encode("four"), size: 5 * 1024 ** 3 };
      await Bun.write(
        file,
        await collect([{ path: "Empty" }, { path: "Big" }, big, { path: "last.txt", data: enc.encode("last") }]),
      );
      // Python's reader checks every checksum and reads zip64 records, which the big entry has.
      const run = Bun.spawnSync(["python3", "-m", "zipfile", "-e", file, join(dir, "out")]);
      expect(run.stderr.toString()).toBe("");
      expect(await readFile(join(dir, "out/Big/four.txt"), "utf8")).toBe("four");
      expect(await readFile(join(dir, "out/last.txt"), "utf8")).toBe("last");
      expect((await stat(join(dir, "out/Empty"))).isDirectory()).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("past 65,535 files the count is in a zip64 record", async () => {
    const zip = await collect(Array.from({ length: 65_536 }, (_, i) => ({ path: String(i) })));
    const view = new DataView(zip.buffer);
    const end = zip.length - 22;
    expect(view.getUint16(end + 10, true)).toBe(0xffff);
    const record = Number(view.getBigUint64(end - 20 + 8, true));
    expect(view.getUint32(record, true)).toBe(0x06064b50);
    expect(Number(view.getBigUint64(record + 32, true))).toBe(65_536);
    expect(view.getUint32(Number(view.getBigUint64(record + 48, true)), true)).toBe(0x02014b50);
  });

  test("an entry is asked for only once the one before it was read, and a cancel stops the file being read", async () => {
    const asked: string[] = [];
    let stopped = false;
    async function* entries(): AsyncGenerator<ZipStreamEntry> {
      asked.push("a");
      yield { path: "a", data: enc.encode("a") };
      asked.push("b");
      const endless = new ReadableStream<Uint8Array>({
        pull: (c) => c.enqueue(crypto.getRandomValues(new Uint8Array(65_536))),
        cancel: () => {
          stopped = true;
        },
      });
      yield { path: "b", data: endless, packed: true };
      asked.push("c");
    }
    const reader = zipStream(entries()).getReader();
    expect(asked).toEqual([]);
    await reader.read();
    expect(asked).toEqual(["a"]);
    for (let bytes = 0; bytes < 500_000; ) bytes += (await reader.read()).value?.length ?? 0;
    await reader.cancel();
    await Bun.sleep(5);
    expect(asked).toEqual(["a", "b"]);
    expect(stopped).toBe(true);
  });

  test("a cancel reaches a source that stopped answering, whose read would never end by itself", async () => {
    let stopped = false;
    const silent = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(crypto.getRandomValues(new Uint8Array(200_000))),
      pull: () => new Promise(() => {}),
      cancel: () => {
        stopped = true;
      },
    });
    const reader = zipStream([{ path: "a", data: silent, packed: true }]).getReader();
    for (let bytes = 0; bytes < 100_000; ) bytes += (await reader.read()).value?.length ?? 0;
    // Left waiting for bytes that never come, as a download is.
    const waiting = (async () => {
      while (!(await reader.read()).done);
    })();
    await Bun.sleep(5);
    await reader.cancel();
    await waiting;
    expect(stopped).toBe(true);
  });

  test("a path longer than its 16-bit length breaks the download off, never wraps around", async () => {
    await expect(collect([{ path: "a/".repeat(32_768), data: enc.encode("a") }])).rejects.toThrow("longer than a zip");
  });

  test("a file that fails halfway breaks the download off instead of ending it", async () => {
    let n = 0;
    const failing = new ReadableStream<Uint8Array>({
      pull: (c) => (n++ < 2 ? c.enqueue(enc.encode("part")) : c.error(new Error("the bucket went away"))),
    });
    await expect(collect([{ path: "a", data: failing }])).rejects.toThrow("the bucket went away");
  });
});

test("zipPaths: a title never makes or leaves a folder, and equal names in one folder are told apart", () => {
  const place = zipPaths();
  expect(place("", "..")).toBe("-");
  expect(place("Team/", "../../etc/passwd", ".txt")).toBe("Team/..-..-etc-passwd.txt");
  expect(place("Team/", 'a\\b:c*"d"\n', ".md")).toBe("Team/a-b-c--d--.md");
  expect(place("Team/", "Plan", ".docx")).toBe("Team/Plan.docx");
  expect(place("Team/", "PLAN", ".docx")).toBe("Team/PLAN (2).docx");
  expect(place("Team/", "Plan", ".docx")).toBe("Team/Plan (3).docx");
  expect(place("Other/", "Plan", ".docx")).toBe("Other/Plan.docx");
});

test("zipPaths: names Windows keeps for devices, or cuts the end of, are changed", () => {
  const place = zipPaths();
  expect(place("", "CON", ".txt")).toBe("CON-.txt");
  expect(place("", "nul")).toBe("nul-");
  expect(place("", "aux.tar", ".gz")).toBe("aux-.tar.gz");
  expect(place("", "Console", ".txt")).toBe("Console.txt");
  expect(place("", "report", ".")).toBe("report");
  expect(place("", "report")).toBe("report (2)");
  expect(place("", "notes", ".txt. ")).toBe("notes.txt");
});

test("zipPaths: a name is at most 255 bytes, cut between characters, its extension and number kept", () => {
  const place = zipPaths();
  const names = [
    place("", "写".repeat(200), ".docx"),
    place("", "写".repeat(200), ".docx"),
    place("", `a.${"b".repeat(300)}`),
  ];
  for (const name of names) expect(enc.encode(name).length).toBeLessThanOrEqual(255);
  expect(names[0]).toMatch(/^写{80}\.docx$/);
  expect(names[1]).toMatch(/^写{80} \(2\)\.docx$/);
  expect(enc.encode(place("", "a", `.${"b".repeat(300)}`)).length).toBeLessThanOrEqual(255);
});
