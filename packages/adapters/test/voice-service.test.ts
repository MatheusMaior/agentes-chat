import { expect, test } from "bun:test";
import { createVoiceService, type MediaInput, VoiceServiceError } from "../src/voice-service";

/** The voice service's HTTP client: joins, and media steps that are never sent twice. */

function service(answer: (path: string) => Response) {
  const asked: string[] = [];
  const voice = createVoiceService({
    url: "http://voice.example.com/",
    token: "voice-test-token",
    fetch: (async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      asked.push(path);
      return answer(path);
    }) as typeof fetch,
  });
  if (!voice) throw new Error("no service");
  return { voice, asked };
}

const person = {
  identity: "u:abc",
  name: "Ann",
  kind: "person" as const,
  publish: { audio: true, video: true, screen: true },
};
const step = (request: MediaInput["request"]): MediaInput => ({
  identity: "u:abc",
  name: "Ann",
  publish: { audio: true, video: true, screen: true },
  request,
});

test("an sfu join keeps its ICE servers; any other join is refused", async () => {
  const room = service(() =>
    Response.json({ url: "wss://media.example.com", token: "t", expiresAt: "2026-12-15T00:00:00Z" }),
  );
  await expect(room.voice.token("o", "c", person)).rejects.toBeInstanceOf(VoiceServiceError);
  const iceServers = [{ urls: ["turns:turn.example.com:443?transport=tcp"], username: "u", credential: "p" }];
  const sfu = service(() => Response.json({ kind: "sfu", iceServers, expiresAt: "2026-12-15T00:00:00Z" }));
  expect(await sfu.voice.token("o", "c", person)).toEqual({
    kind: "sfu",
    iceServers,
    expiresAt: "2026-12-15T00:00:00Z",
  });
});

test("a step whose lost answer can't be replayed is sent once; a heartbeat is retried", async () => {
  const down = service(() => new Response("down", { status: 503 }));
  await expect(down.voice.media("o", "c", step({ op: "open" }))).rejects.toBeInstanceOf(VoiceServiceError);
  expect(down.asked).toEqual(["/v1/calls/c/media"]);
  await expect(
    down.voice.media("o", "c", step({ op: "state", sessionId: "s", mic: true, camera: false, screen: false })),
  ).rejects.toMatchObject({ status: 503 });
  expect(down.asked).toHaveLength(3);
});

const ORG = "0193a3a0-0000-7000-8000-000000000001";

test("the voice list and a voice's sample are asked for the workspace: each may have its own voices", async () => {
  const seen: { url: string; org: string | null }[] = [];
  const voice = createVoiceService({
    url: "http://voice.example.com:7890/",
    token: "voice-service-test-token-".padEnd(48, "v"),
    fetch: (async (url: string, init: RequestInit) => {
      seen.push({ url, org: new Headers(init.headers).get("x-agentes-org") });
      return url.endsWith("/v1/voices")
        ? Response.json([{ id: "v1", word: "clear" }])
        : new Response(new Uint8Array([1, 2]), { headers: { "content-type": "audio/wav" } });
    }) as unknown as typeof fetch,
  });
  if (!voice) throw new Error("no voice service");
  expect(await voice.voices(ORG)).toEqual([{ id: "v1", word: "clear" }]);
  expect((await voice.preview(ORG, "v1", "pt"))?.contentType).toBe("audio/wav");
  expect(seen).toEqual([
    { url: "http://voice.example.com:7890/v1/voices", org: ORG },
    { url: "http://voice.example.com:7890/v1/voices/v1/preview?lang=pt", org: ORG },
  ]);
});

const CALL = "0193eeee-0000-7000-8000-000000000002";

function serviceAnswering(status: number, body?: unknown) {
  return createVoiceService({
    url: "https://voice.example.com/",
    token: "test-token-not-real",
    fetch: (async () =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch,
  });
}

test("people: the room's count; no room is nobody; anything unclear is null, never 0", async () => {
  expect(await serviceAnswering(200, { people: 2 })?.people("org", CALL)).toBe(2);
  expect(await serviceAnswering(404, { error: "no such call" })?.people("org", CALL)).toBe(0);
  // An older service with no such route, or one that answers without a count.
  expect(await serviceAnswering(405)?.people("org", CALL)).toBeNull();
  expect(await serviceAnswering(200, {})?.people("org", CALL)).toBeNull();
});
