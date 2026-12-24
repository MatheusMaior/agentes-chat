import { expect, test } from "bun:test";
import { UPLOAD_PART_BYTES } from "@agenteschat/tokens/files";
import { ApiError, createFileRequester, createRequester, writesInFlight } from "../src/api/http";
import { createPartUploads, type UploadPause } from "../src/api/upload";
import { goesInParts } from "../src/lib/files";

const PARTS = 6;
const SIZE = UPLOAD_PART_BYTES * (PARTS - 1) + 7;
const org = "/api/app/organizations/o1";
const refusal = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** A server that takes uploads in parts, and the bucket it signs links for; `fail` answers in place of either. */
function world(options: {
  direct?: boolean;
  fail?: (method: string, url: string, n: number) => Response | Error | null;
}) {
  const calls: string[] = [];
  const parts = new Map<number, number>();
  const heads: Record<string, string>[] = [];
  const pauses: number[] = [];
  let open = false;
  let moving = 0;
  let most = 0;
  const status = () => ({
    id: "u1",
    size: SIZE,
    partSize: UPLOAD_PART_BYTES,
    parts: PARTS,
    received: [...parts.keys()],
    direct: options.direct ?? true,
  });
  const answer = (method: string, url: string, init: RequestInit): Response => {
    if (url === `${org}/uploads`) {
      open = true;
      return Response.json(status(), { status: 201 });
    }
    if (!open) return refusal(404, "upload.not_found");
    if (method === "DELETE") {
      open = false;
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/links")) {
      const asked = (JSON.parse(String(init.body)) as { parts: number[] }).parts;
      const links = asked.map((number) => ({ number, url: `https://bucket.example.com/${number}?t=${calls.length}` }));
      return Response.json({ links: options.direct === false ? null : links });
    }
    if (url.endsWith("/finish"))
      return parts.size === PARTS ? Response.json({ id: "a1" }) : refusal(409, "upload.incomplete");
    if (method === "PUT") {
      const n = Number(/(\d+)(\?.*)?$/.exec(url)?.[1]);
      parts.set(n, init.body instanceof Uint8Array ? init.body.byteLength : (init.body as Blob).size);
      if (url.startsWith("https:")) heads.push(init.headers as Record<string, string>);
      return new Response(null, { status: url.startsWith("https:") ? 200 : 204 });
    }
    return Response.json(status());
  };
  const times = new Map<string, number>();
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    const what = `${method} ${url.replace(`${org}/uploads`, "").replace(/\?.*/, "")}`;
    calls.push(what);
    const n = (times.get(what) ?? 0) + 1;
    times.set(what, n);
    moving++;
    most = Math.max(most, moving);
    await new Promise((r) => setTimeout(r, 1));
    moving--;
    if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const failed = options.fail?.(method, url, n);
    if (failed instanceof Error) throw failed;
    return failed ?? answer(method, url, init);
  };
  const pause: UploadPause = async (ms) => {
    pauses.push(ms);
  };
  const send = createPartUploads(createRequester({ fetch }), createFileRequester({ fetch }), pause);
  return { send, calls, parts, heads, pauses, most: () => most };
}
const video = () => new File([new Uint8Array(SIZE)], "filme.mp4", { type: "video/mp4" });
const puts = (calls: string[]) => calls.filter((c) => c.startsWith("PUT"));

test("only a file over one part goes in parts", () => {
  expect(goesInParts({ size: UPLOAD_PART_BYTES })).toBe(false);
  expect(goesInParts({ size: UPLOAD_PART_BYTES + 1 })).toBe(true);
});

test("the parts go straight to the bucket, four at a time, with no header of ours, and the progress reaches the end", async () => {
  const w = world({});
  const shares: number[] = [];
  const sent = w.send(org, video(), { channelId: "c1" }, { onProgress: (s) => shares.push(s) });
  expect(writesInFlight()).toBeGreaterThan(0);
  expect(await sent).toMatchObject({ id: "a1" });
  expect(writesInFlight()).toBe(0);
  expect(w.parts.size).toBe(PARTS);
  expect(w.parts.get(PARTS)).toBe(7);
  expect(w.most()).toBe(4);
  expect(w.heads.every((h) => Object.keys(h).length === 0)).toBe(true);
  expect(shares.at(0)).toBe(0);
  expect(shares.at(-1)).toBe(1);
  expect(shares).toEqual([...shares].sort((a, b) => a - b));
  expect(w.calls.filter((c) => c.endsWith("/links"))).toHaveLength(1);
});

test("a storage that signs no link takes the parts through the server", async () => {
  const w = world({ direct: false });
  expect(await w.send(org, video(), {})).toMatchObject({ id: "a1" });
  expect(puts(w.calls).every((c) => c.startsWith("PUT /u1/parts/"))).toBe(true);
});

test("a bucket this page can't reach: the rest goes through the server", async () => {
  const w = world({ fail: (_, url) => (url.startsWith("https:") ? new TypeError("Failed to fetch") : null) });
  expect(await w.send(org, video(), {})).toMatchObject({ id: "a1" });
  expect(puts(w.calls).filter((c) => c.includes("bucket"))).toHaveLength(4);
  expect(puts(w.calls).filter((c) => c.includes("/parts/"))).toHaveLength(PARTS);
});

test("a part that fails goes again alone; a link past its time gets a new one", async () => {
  const w = world({
    fail: (_, url, n) => {
      if (url.includes("com/2") && n < 3) return new Response("<Error/>", { status: 503 });
      if (url.includes("com/5") && n === 1) return new Response("<Error/>", { status: 403 });
      return null;
    },
  });
  expect(await w.send(org, video(), {})).toMatchObject({ id: "a1" });
  expect(puts(w.calls)).toHaveLength(PARTS + 3);
  expect(puts(w.calls).every((c) => c.includes("bucket"))).toBe(true);
});

test("a dead connection gives up in the end, and the same file sent again goes on from what arrived", async () => {
  let down = false;
  const w = world({
    fail: (method, _url) => {
      if (w.parts.size >= 3 && w.pauses.length === 0) down = true;
      return down && method === "PUT" ? new TypeError("Failed to fetch") : null;
    },
  });
  const file = video();
  expect(await w.send(org, file, {}).catch((e: Error) => e.name)).toBe("NetworkError");
  expect(w.pauses.length).toBeGreaterThan(6);
  expect(w.calls).not.toContain("DELETE /u1");
  const arrived = w.parts.size;
  expect(arrived).toBeGreaterThan(0);
  down = false;
  w.calls.length = 0;
  const shares: number[] = [];
  expect(await w.send(org, file, {}, { onProgress: (s) => shares.push(s) })).toMatchObject({ id: "a1" });
  expect(w.calls[0]).toBe("GET /u1");
  expect(puts(w.calls)).toHaveLength(PARTS - arrived);
  expect(shares[0]).toBeGreaterThan(0.3);
  // To another place it is another upload.
  w.calls.length = 0;
  await w.send(org, file, { folderId: "f1" });
  expect(w.calls[0]).toBe("POST ");
});

test("what the server refuses is thrown as it came, with no other try", async () => {
  const w = world({
    fail: (m, url) => (m === "POST" && url.endsWith("/uploads") ? refusal(413, "storage.full") : null),
  });
  const error = await w.send(org, video(), {}).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe("storage.full");
  expect(w.calls).toHaveLength(1);
});

test("Cancel stops the parts and gives the upload up on the server", async () => {
  const w = world({});
  const stop = new AbortController();
  const sent = w.send(org, video(), {}, { signal: stop.signal, onProgress: (s) => s > 0.3 && stop.abort() });
  expect(await sent.catch((e: Error) => e.name)).toBe("AbortError");
  await new Promise((r) => setTimeout(r, 5));
  expect(w.calls.at(-1)).toBe("DELETE /u1");
  expect(w.calls).not.toContain("POST /u1/finish");
});

test("the finish waits for the one under way, and sends again the parts the server lacks", async () => {
  const w = world({
    fail: (_, url, n) => {
      if (!url.endsWith("/finish")) return null;
      if (n === 1) return refusal(409, "upload.finishing");
      if (n === 2) {
        w.parts.delete(4);
        return refusal(409, "upload.incomplete");
      }
      return null;
    },
  });
  expect(await w.send(org, video(), {})).toMatchObject({ id: "a1" });
  expect(puts(w.calls)).toHaveLength(PARTS + 1);
});

test("a server from before uploads in parts answers null, for the single request to go", async () => {
  const w = world({ fail: () => refusal(404, "not_found", "Route not found") });
  expect(await w.send(org, video(), {})).toBeNull();
  const gone = world({ fail: () => refusal(404, "not_found", "Folder not found") });
  expect(await gone.send(org, video(), {}).catch((e: Error) => e.message)).toBe("Folder not found");
});

test("a file on a phone's disk is read a part at a time, two at once, and known again by its key", async () => {
  let down = false;
  const w = world({
    fail: (method, url) =>
      down && method === "PUT" && url.includes("com/4") ? new TypeError("Failed to fetch") : null,
  });
  const reads: [number, number][] = [];
  // Each try makes its own object of the same file.
  const film = () =>
    ({
      name: "filme.mov",
      type: "video/quicktime",
      size: SIZE,
      key: "file:///cache/filme.mov",
      read: async (start: number, end: number) => {
        reads.push([start, end]);
        return new Uint8Array(end - start);
      },
    }) as unknown as File;
  down = true;
  expect(await w.send(org, film(), {}).catch((e: Error) => e.name)).toBe("NetworkError");
  expect(w.most()).toBeLessThanOrEqual(3);
  expect(reads[0]).toEqual([0, UPLOAD_PART_BYTES]);
  expect(reads.every(([start, end]) => end - start <= UPLOAD_PART_BYTES)).toBe(true);
  down = false;
  w.calls.length = 0;
  expect(await w.send(org, film(), {})).toMatchObject({ id: "a1" });
  expect(w.calls[0]).toBe("GET /u1");
  expect(w.parts.get(PARTS)).toBe(7);
  // Done, nothing is left to go on from.
  w.calls.length = 0;
  await w.send(org, film(), {});
  expect(w.calls[0]).toBe("POST ");
});
