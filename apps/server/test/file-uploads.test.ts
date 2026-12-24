import { afterEach, beforeEach, expect, test } from "bun:test";
import { UPLOAD_PART_BYTES } from "@agenteschat/tokens/files";
import { apiBodyMax } from "../src/http/body-limit";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer();
});
afterEach(() => t.close());

const OCTETS = { "content-type": "application/octet-stream" };
const file = new Uint8Array(UPLOAD_PART_BYTES + 5).fill(7);
const partOf = (n: number) => file.slice((n - 1) * UPLOAD_PART_BYTES, n * UPLOAD_PART_BYTES);
const codeOf = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

async function owner() {
  const b = browser(t);
  await signUp(b, "owner@example.com");
  const { orgId } = await seedOrg(b);
  return { b, uploads: `/api/app/organizations/${orgId}/uploads`, orgId };
}
const start = async (b: Browser, uploads: string, more = {}) => {
  const res = await b(uploads, { json: { name: "vídeo.bin", size: file.length, ...more } });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; parts: number; direct: boolean };
};

test("a file goes up in parts, is finished into the Drive, and downloads as it was, in ranges too", async () => {
  const { b, uploads, orgId } = await owner();
  const up = await start(b, uploads);
  expect(up).toMatchObject({ parts: 2, direct: false });
  const links = await b(`${uploads}/${up.id}/links`, { json: { parts: [1, 2] } });
  expect(await links.json()).toEqual({ links: null });

  const put = (n: number) => b(`${uploads}/${up.id}/parts/${n}`, { method: "PUT", body: partOf(n), headers: OCTETS });
  expect((await put(1)).status).toBe(204);
  const early = await b(`${uploads}/${up.id}/finish`, { json: {} });
  expect(early.status).toBe(409);
  expect(await codeOf(early)).toBe("upload.incomplete");
  expect(await (await b(`${uploads}/${up.id}`)).json()).toMatchObject({ received: [1] });
  expect((await put(2)).status).toBe(204);

  const done = await b(`${uploads}/${up.id}/finish`, { json: {} });
  expect(done.status).toBe(200);
  const made = (await done.json()) as { id: string };
  expect(made).toMatchObject({ canEdit: true, content: { kind: "file", name: "vídeo.bin", size: file.length } });

  const url = `/api/app/organizations/${orgId}/artifacts/${made.id}/file`;
  const whole = await b(url);
  expect(whole.headers.get("etag")?.length).toBeGreaterThan(10);
  expect(Buffer.compare(new Uint8Array(await whole.arrayBuffer()), file)).toBe(0);
  const tail = await b(url, { headers: { range: `bytes=${UPLOAD_PART_BYTES}-` } });
  expect(tail.status).toBe(206);
  expect((await tail.arrayBuffer()).byteLength).toBe(5);
});

test("a part takes only its own bytes, as octets, from our own pages; and only who started the upload", async () => {
  const { b, uploads, orgId } = await owner();
  const up = await start(b, uploads);
  const part = `${uploads}/${up.id}/parts/2`;
  const send = (init: Parameters<Browser>[1]) => b(part, { method: "PUT", body: partOf(2), headers: OCTETS, ...init });
  expect((await send({ origin: "https://evil.example.com" })).status).toBe(403);
  expect((await send({ headers: { "content-type": "text/plain" } })).status).toBe(415);
  const long = await send({ body: new Uint8Array(6) });
  expect(long.status).toBe(400);
  expect(await codeOf(long)).toBe("upload.part_size");
  expect((await send({ body: new Uint8Array(4) })).status).toBe(400);
  // Octets are for parts alone.
  expect((await b(uploads, { method: "POST", body: "{}", headers: OCTETS })).status).toBe(415);

  const other = await joinByInvitation(t, b, orgId, "other@example.com");
  expect((await other(`${uploads}/${up.id}`)).status).toBe(404);
  expect((await other(part, { method: "PUT", body: partOf(2), headers: OCTETS })).status).toBe(404);
  expect((await browser(t)(part, { method: "PUT", body: partOf(2), headers: OCTETS })).status).toBe(401);

  expect((await b(`${uploads}/${up.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await b(`${uploads}/${up.id}`)).status).toBe(404);
});

test("the limit is the server's, said to the apps, and asked before a byte is sent", async () => {
  await t.close();
  t = await createTestServer({ env: { MAX_FILE_MB: "300" } });
  const { b, uploads } = await owner();
  const config = (await (await b("/api/app/auth-config")).json()) as { maxFileBytes: number };
  expect(config.maxFileBytes).toBe(300 * 1024 * 1024);
  expect((await b(uploads, { json: { name: "a.bin", size: config.maxFileBytes } })).status).toBe(201);
  const over = await b(uploads, { json: { name: "a.bin", size: config.maxFileBytes + 1 } });
  expect(over.status).toBe(400);
  expect(await over.json()).toMatchObject({ error: { code: "artifact.file_too_large", params: { maxMb: 300 } } });
});

test("a part's body is capped by its own route, every other path under uploads by the usual limit", () => {
  const uploads = "/api/app/organizations/org_1/uploads";
  expect(apiBodyMax(`${uploads}/u1/parts/12`)).toBeNull();
  expect(apiBodyMax(uploads)).not.toBeNull();
  expect(apiBodyMax(`${uploads}/u1/parts/12/x`)).not.toBeNull();
});
