import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readZip } from "@agenteschat/engine";
import { contentTypeFor, type FetchLike, pushPath } from "../../runner/push";
import { errorCode, removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

interface Captured {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

function capture(response: () => Response = () => new Response(null, { status: 204 })) {
  const calls: Captured[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: init.body as Uint8Array,
    });
    return response();
  };
  return { calls, fetch };
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("push a file: PUT with the machine token, name, sha256 and type", async () => {
  const ws = tempDir();
  dirs.push(ws);
  mkdirSync(path.join(ws, "docs"));
  const content = Buffer.from("%PDF-1.4 fake");
  writeFileSync(path.join(ws, "docs", "relatório final.pdf"), content);
  const { calls, fetch } = capture();
  const receipt = await pushPath({
    workspaceReal: ws,
    token: "agm_secret",
    path: "/workspace/docs/relatório final.pdf",
    url: "https://agentes.test/api/machines/uploads/u1",
    uploadId: "u1",
    maxBytes: 1000,
    fetch,
  });
  expect(receipt).toEqual({
    name: "relatório final.pdf",
    size: content.byteLength,
    sha256: sha(content),
    contentType: "application/pdf",
  });
  expect(calls.length).toBe(1);
  const call = calls[0] as Captured;
  expect(call.url).toBe("https://agentes.test/api/machines/uploads/u1");
  expect(call.method).toBe("PUT");
  expect(call.headers).toEqual({
    authorization: "Bearer agm_secret",
    "content-type": "application/pdf",
    "x-agentes-file-name": encodeURIComponent("relatório final.pdf"),
    "x-agentes-sha256": sha(content),
    "x-agentes-upload-id": "u1",
  });
  expect(Buffer.from(call.body).equals(content)).toBe(true);
});

test("push a folder: zipped as <folder>.zip, symlinks left out", async () => {
  const ws = tempDir();
  const outside = tempDir("runner-outside-");
  dirs.push(ws, outside);
  mkdirSync(path.join(ws, "site", "assets"), { recursive: true });
  writeFileSync(path.join(ws, "site", "index.html"), "<h1>hi</h1>");
  writeFileSync(path.join(ws, "site", "assets", "app.js"), "console.log(1)");
  writeFileSync(path.join(outside, "secret.txt"), "secret");
  symlinkSync(path.join(outside, "secret.txt"), path.join(ws, "site", "secret.txt"));
  const { calls, fetch } = capture();
  const receipt = await pushPath({
    workspaceReal: ws,
    token: "agm_secret",
    path: "site",
    url: "https://agentes.test/api/machines/uploads/u2",
    uploadId: "u2",
    maxBytes: 1_000_000,
    fetch,
  });
  const call = calls[0] as Captured;
  expect(receipt.name).toBe("site.zip");
  expect(receipt.contentType).toBe("application/zip");
  expect(receipt.sha256).toBe(sha(call.body));
  expect(receipt.size).toBe(call.body.byteLength);
  expect(call.headers["x-agentes-file-name"]).toBe("site.zip");
  const entries = readZip(call.body, { maxFiles: 10, maxBytes: 1_000_000 });
  expect(entries.map((e) => e.path).sort()).toEqual(["site/assets/app.js", "site/index.html"]);
});

test("push a folder: env files, keys and a repository's .git stay out of the zip", async () => {
  const ws = tempDir();
  dirs.push(ws);
  mkdirSync(path.join(ws, "repo", ".git"), { recursive: true });
  writeFileSync(path.join(ws, "repo", "main.ts"), "export {};");
  writeFileSync(path.join(ws, "repo", ".env"), "TOKEN=fake-not-a-token");
  writeFileSync(path.join(ws, "repo", "id_rsa"), "FAKE KEY");
  writeFileSync(path.join(ws, "repo", ".git", "config"), "url = https://fake:fake@example.com/r.git");
  const { calls, fetch } = capture();
  await pushPath({
    workspaceReal: ws,
    token: "agm_secret",
    path: "repo",
    url: "https://agentes.test/api/machines/uploads/u3",
    uploadId: "u3",
    maxBytes: 1_000_000,
    fetch,
  });
  const entries = readZip((calls[0] as Captured).body, { maxFiles: 10, maxBytes: 1_000_000 });
  expect(entries.map((e) => e.path)).toEqual(["repo/main.ts"]);
});

test("push: limits, missing files, escapes and server errors", async () => {
  const ws = tempDir();
  const outside = tempDir("runner-outside-");
  dirs.push(ws, outside);
  writeFileSync(path.join(ws, "big.bin"), Buffer.alloc(100, 1));
  writeFileSync(path.join(outside, "secret.txt"), "secret");
  symlinkSync(outside, path.join(ws, "out"));
  const base = { workspaceReal: ws, token: "agm_x", url: "https://agentes.test/u", uploadId: "u3", maxBytes: 50 };

  const ok = capture();
  expect(await errorCode(() => pushPath({ ...base, path: "big.bin", fetch: ok.fetch }))).toBe("too_large");
  expect(await errorCode(() => pushPath({ ...base, path: "nope.txt", fetch: ok.fetch }))).toBe("not_found");
  expect(await errorCode(() => pushPath({ ...base, path: "out/secret.txt", fetch: ok.fetch }))).toBe(
    "outside_workspace",
  );
  expect(await errorCode(() => pushPath({ ...base, path: "../x", fetch: ok.fetch }))).toBe("outside_workspace");
  expect(ok.calls.length).toBe(0);

  const expired = capture(
    () =>
      new Response(JSON.stringify({ error: { code: "upload.expired", message: "The upload expired" } }), {
        status: 410,
        headers: { "content-type": "application/json" },
      }),
  );
  let message = "";
  try {
    await pushPath({ ...base, maxBytes: 1000, path: "big.bin", fetch: expired.fetch });
  } catch (err) {
    message = `${(err as { code: string }).code}: ${(err as Error).message}`;
  }
  expect(message).toBe("upload_failed: The upload expired");
});

test("a failed upload never tells the agent the host or a proxy's page", async () => {
  const ws = tempDir();
  dirs.push(ws);
  writeFileSync(path.join(ws, "a.txt"), "hi");
  const opts = {
    url: "https://up.example/x",
    token: "t",
    uploadId: "u",
    maxBytes: 1000,
    path: "a.txt",
    workspaceReal: ws,
  };
  const said = (fetch: FetchLike) =>
    pushPath({ ...opts, fetch }).then(
      () => "",
      (err: Error) => err.message,
    );
  const noHost = await said(async () => {
    throw new Error("getaddrinfo ENOTFOUND internal.host.example");
  });
  expect(noHost).toBe("The upload stopped. Try again.");
  const page = await said(async () => new Response("<html>internal.host.example</html>", { status: 502 }));
  expect(page).toBe("The server refused it (502). Try again.");
});

test("push goes to the paired server, at the path the server gave (its public address may not be reachable here)", async () => {
  const ws = tempDir();
  dirs.push(ws);
  writeFileSync(path.join(ws, "a.txt"), "a");
  const { calls, fetch } = capture();
  await pushPath({
    workspaceReal: ws,
    token: "agm_x",
    server: "http://agentes:3000",
    path: "a.txt",
    url: "https://box.tailnet.ts.net/api/machines/uploads/u4?v=1",
    uploadId: "u4",
    maxBytes: 100,
    fetch,
  });
  expect(calls.map((c) => c.url)).toEqual(["http://agentes:3000/api/machines/uploads/u4?v=1"]);
  const refused = await errorCode(() =>
    pushPath({
      workspaceReal: ws,
      token: "agm_x",
      server: "http://agentes:3000",
      path: "a.txt",
      url: "file:///etc/passwd",
      uploadId: "u5",
      maxBytes: 100,
      fetch,
    }),
  );
  expect(refused).toBe("bad_request");
  expect(calls).toHaveLength(1);
});

test("content types by extension", () => {
  expect(contentTypeFor("a.ZIP")).toBe("application/zip");
  expect(contentTypeFor("photo.jpeg")).toBe("image/jpeg");
  expect(contentTypeFor("Makefile")).toBe("application/octet-stream");
  expect(contentTypeFor("data.parquet")).toBe("application/octet-stream");
});

/** A server that takes an upload in parts of 4 bytes; `answer` may refuse a step. */
function partsServer(size: number, answer: (step: string, tries: number) => Response | null = () => null) {
  const steps: string[] = [];
  const got: Uint8Array[] = [];
  const fetch: FetchLike = async (url, init) => {
    const headers = init.headers as Record<string, string>;
    const step = headers["x-agentes-upload-step"] ?? "";
    expect(url.startsWith("https://agentes.test/api/machines/uploads/u1/")).toBe(true);
    expect(headers.authorization).toBe("Bearer agm_x");
    steps.push(`${init.method} ${url.slice("https://agentes.test/api/machines/uploads/u1/".length)}`);
    const refused = answer(step, steps.filter((s) => s === steps.at(-1)).length);
    if (refused) return refused;
    if (step === "start") return Response.json({ partSize: 4, parts: Math.ceil(size / 4) }, { status: 201 });
    if (step === "finish") return Response.json({ ok: true });
    const body = (init.body as Uint8Array).slice();
    expect(headers["x-agentes-sha256"]).toBe(sha(body));
    got.push(body);
    return new Response(null, { status: 204 });
  };
  return { steps, got, fetch };
}

test("push a file past one part: started, each part read and tried again alone, finished with the whole hash", async () => {
  const ws = tempDir();
  dirs.push(ws);
  const content = Buffer.from("0123456789");
  writeFileSync(path.join(ws, "video.mp4"), content);
  const waits: number[] = [];
  const server = partsServer(content.length, (step, tries) => {
    if (step === "2" && tries === 1) throw new Error("socket closed");
    if (step === "2" && tries === 2) return new Response("<html>Bad gateway</html>", { status: 502 });
    // The finish's answer was lost and the first one is still joining the parts.
    if (step === "finish" && tries < 3) return Response.json({ error: { message: "being finished" } }, { status: 409 });
    return null;
  });
  const opts = {
    workspaceReal: ws,
    token: "agm_x",
    path: "video.mp4",
    url: "https://agentes.test/api/machines/uploads/u1",
    uploadId: "u1",
    maxBytes: 1000,
    partSize: 4,
    fetch: server.fetch,
    wait: async (ms: number) => waits.push(ms),
  };
  const sent = { name: "video.mp4", size: 10, sha256: sha(content), contentType: "video/mp4" };
  expect(await pushPath(opts)).toEqual(sent);
  expect(server.steps).toEqual([
    "POST parts",
    "PUT parts/1",
    ...["PUT parts/2", "PUT parts/2", "PUT parts/2"],
    "PUT parts/3",
    ...["POST finish", "POST finish", "POST finish"],
  ]);
  expect(Buffer.concat(server.got).equals(content)).toBe(true);
  expect(waits).toEqual([1000, 2000, 1000, 2000]);

  // What fits in one part goes in one request, as ever.
  const one = capture();
  await pushPath({ ...opts, partSize: 10, fetch: one.fetch });
  expect(one.calls.map((c) => c.method)).toEqual(["PUT"]);
});

test("push in parts: a zipped folder too; a refusal is said at once, and a part that never passes stops it", async () => {
  const ws = tempDir();
  dirs.push(ws);
  mkdirSync(path.join(ws, "site"));
  writeFileSync(path.join(ws, "site", "index.html"), "<h1>hi</h1>");
  writeFileSync(path.join(ws, "big.bin"), Buffer.alloc(10, 1));
  const opts = {
    workspaceReal: ws,
    token: "agm_x",
    url: "https://agentes.test/api/machines/uploads/u1",
    uploadId: "u1",
    maxBytes: 1000,
    partSize: 4,
    wait: async () => {},
  };
  const zipped = { got: [] as Uint8Array[], size: 0 };
  const fetch: FetchLike = async (url, init) => {
    if (url.endsWith("/parts")) zipped.size = JSON.parse(new TextDecoder().decode(init.body as Uint8Array)).size;
    if (init.method === "PUT") zipped.got.push((init.body as Uint8Array).slice());
    if (!url.endsWith("/parts")) return new Response(null, { status: 204 });
    return Response.json({ partSize: 100, parts: Math.ceil(zipped.size / 100) });
  };
  const receipt = await pushPath({ ...opts, path: "site", fetch });
  expect(receipt).toMatchObject({ name: "site.zip", size: zipped.size, contentType: "application/zip" });
  const files = readZip(Buffer.concat(zipped.got), { maxFiles: 5, maxBytes: 1000 });
  expect(files.map((f) => f.path)).toEqual(["site/index.html"]);

  const said = async (server: { fetch: FetchLike }) =>
    pushPath({ ...opts, path: "big.bin", fetch: server.fetch }).then(
      () => "",
      (e: Error) => e.message,
    );
  const full = partsServer(10, (step) =>
    step === "start" ? Response.json({ error: { message: "The storage is full" } }, { status: 409 }) : null,
  );
  expect(await said(full)).toBe("The storage is full");
  expect(full.steps).toEqual(["POST parts"]);
  const down = partsServer(10, (step) => (step === "1" ? new Response("<html>", { status: 502 }) : null));
  expect(await said(down)).toBe("The server refused it (502). Try again.");
  expect(down.steps).toEqual(["POST parts", ...Array(5).fill("PUT parts/1")]);
});
