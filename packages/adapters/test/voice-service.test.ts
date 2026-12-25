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

test("a step with an offer waits out a slow media server instead of giving up on an answer it may already have", async () => {
  const voice = createVoiceService({
    url: "http://voice.example.com/",
    token: "voice-test-token",
    fetch: ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const answered = setTimeout(() => resolve(Response.json({ op: "open", sessionId: "s1" })), 5_600);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(answered);
          reject(init.signal?.reason);
        });
      })) as typeof fetch,
  });
  const opened = await voice?.media("o", "c", step({ op: "open" }));
  expect(opened).toMatchObject({ op: "open", sessionId: "s1" });
}, 10_000);

test("a seat in an outside meeting: a service without the route offers none, and nobody knocks twice", async () => {
  const seat = {
    seatId: "m1",
    link: "https://meet.google.com/abc-defg-hij",
    key: "meet:/abc-defg-hij",
    platform: "meet" as const,
    name: "Lodi AI",
    viewUrl: "https://app.example.com/meeting/m1",
    token: "t",
    maxMs: 1000,
    hello: "Hi, I'm Lodi, an AI.",
    people: true as const,
  };
  const older = service(() => new Response("no route", { status: 404 }));
  expect(await older.voice.startSeat("o", "c", seat)).toBe("off");
  expect(await older.voice.endSeat("o", "c", "m1")).toBe("gone");
  expect(older.asked).toEqual(["/v1/calls/c/seat", "/v1/calls/c/seat/m1"]);
  const down = service(() => new Response("down", { status: 503 }));
  const failed = await down.voice.startSeat("o", "c", seat).catch((e: unknown) => String(e));
  expect(failed).not.toContain("abc-defg-hij");
  expect(down.asked).toHaveLength(1);
});

test("a line for a meeting's chat: written, or why it wasn't", async () => {
  const write = (status: number) =>
    service(() => new Response("{}", { status })).voice.writeInMeeting("o", "c", "m1", "x");
  expect([await write(202), await write(409), await write(404)]).toEqual(["written", "closed", "gone"]);
  await expect(write(503)).rejects.toThrow();
});

test("a seat refused: each cause is told apart, and a refusal with none is a full house", async () => {
  const seat = {
    seatId: "m1",
    link: "https://meet.google.com/abc-defg-hij",
    key: "meet:/abc-defg-hij",
    platform: "meet" as const,
    name: "Lodi AI",
    viewUrl: "https://app.example.com/meeting/m1",
    token: "t",
    maxMs: 1000,
    hello: "Hi, I'm Lodi, an AI.",
    people: true as const,
  };
  const said = (body: string) => service(() => new Response(body, { status: 409 })).voice.startSeat("o", "c", seat);
  for (const code of ["seats_busy", "workspace_busy", "capped", "already_there"]) {
    expect(await said(JSON.stringify({ code }))).toBe(code as never);
  }
  for (const other of ["busy", "null", '{"code":"new_cause"}']) expect(await said(other)).toBe("seats_busy");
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
  await voice.preview(ORG, "v1", "pt", "normal");
  await voice.preview(ORG, "v1", "pt", "faster");
  expect(seen).toEqual([
    { url: "http://voice.example.com:7890/v1/voices", org: ORG },
    { url: "http://voice.example.com:7890/v1/voices/v1/preview?lang=pt", org: ORG },
    { url: "http://voice.example.com:7890/v1/voices/v1/preview?lang=pt", org: ORG },
    { url: "http://voice.example.com:7890/v1/voices/v1/preview?lang=pt&pace=faster", org: ORG },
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

test("what an agent's work is on goes to its seat in the call; a service that doesn't know the route changes nothing", async () => {
  const asked: { url: string; body: unknown }[] = [];
  const voice = createVoiceService({
    url: "https://voice.example.com/",
    token: "test-token-not-real",
    fetch: (async (url: string, init: RequestInit) => {
      asked.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ error: "no such route" }, { status: 404 });
    }) as unknown as typeof fetch,
  });
  await voice?.agentNow("org", CALL, "agent", { step: null, page: { title: "Dashboard", host: "example.com" } });
  expect(asked).toEqual([
    {
      url: `https://voice.example.com/v1/calls/${CALL}/agents/agent/now`,
      body: { step: null, page: { title: "Dashboard", host: "example.com" } },
    },
  ]);
  await expect(serviceAnswering(400)?.agentNow("org", CALL, "agent", { step: null })).rejects.toThrow();
});

test("people: the room's count; no room is nobody; anything unclear is null, never 0", async () => {
  expect(await serviceAnswering(200, { people: 2 })?.people("org", CALL)).toBe(2);
  expect(await serviceAnswering(404, { error: "no such call" })?.people("org", CALL)).toBe(0);
  // An older service with no such route, or one that answers without a count.
  expect(await serviceAnswering(405)?.people("org", CALL)).toBeNull();
  expect(await serviceAnswering(200, {})?.people("org", CALL)).toBeNull();
});

test("say: the words, and whose ask they answer when core knows", async () => {
  const bodies: unknown[] = [];
  const voice = createVoiceService({
    url: "https://voice.example.com/",
    token: "test-token-not-real",
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({});
    }) as unknown as typeof fetch,
  });
  await voice?.say("org", CALL, "agent", "It is done.", "v1", { unposted: true, askedBy: "u:abc" });
  await voice?.say("org", CALL, "agent", "It is done.");
  expect(bodies).toEqual([
    { text: "It is done.", voiceId: "v1", unposted: true, askedBy: "u:abc" },
    { text: "It is done." },
  ]);
});
