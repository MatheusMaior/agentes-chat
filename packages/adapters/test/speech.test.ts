import { describe, expect, test } from "bun:test";
import {
  cleanTerms,
  createSpeechEngine,
  firstWords,
  SpeechError,
  type SpeechFetch,
  silentWav,
  speechFailureOf,
} from "../src/speech";

type Call = { url: string; init?: RequestInit };

/** A fake provider: each call takes the next answer, and is recorded. */
function fake(...answers: Response[]) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return answers.shift() ?? Response.json({});
  }) as unknown as SpeechFetch;
  return { fetch, calls };
}

const options = (f: { fetch: SpeechFetch }) => ({ fetch: f.fetch, sleep: async () => {} });
const input = { audio: silentWav(), contentType: "audio/mp4", language: "pt", terms: ["Ada", "Theo"] };
const form = (call: Call | undefined) => call?.init?.body as FormData;
const json = (call: Call | undefined) => JSON.parse(String(call?.init?.body));

describe("providers", () => {
  test("AssemblyAI uploads, asks and polls until it is done", async () => {
    const f = fake(
      Response.json({ upload_url: "https://cdn.example/a" }),
      Response.json({ id: "t1" }),
      Response.json({ status: "processing" }),
      Response.json({ status: "completed", text: "Ada, oi" }),
    );
    const engine = createSpeechEngine("assemblyai", { apiKey: "key" }, options(f));
    expect(await engine?.file(input)).toEqual({ text: "Ada, oi" });
    expect(f.calls.map((c) => c.url)).toEqual([
      "https://api.assemblyai.com/v2/upload",
      "https://api.assemblyai.com/v2/transcript",
      "https://api.assemblyai.com/v2/transcript/t1",
      "https://api.assemblyai.com/v2/transcript/t1",
    ]);
    expect(json(f.calls[1])).toMatchObject({ keyterms_prompt: ["Ada", "Theo"] });
  });

  test("AssemblyAI reads no speech and completed null text as an empty answer", async () => {
    const f = fake(
      Response.json({ upload_url: "u" }),
      Response.json({ id: "t1" }),
      Response.json({ status: "error", error: "language_detection cannot be performed: no spoken audio" }),
    );
    expect(await createSpeechEngine("assemblyai", { apiKey: "key" }, options(f))?.file(input)).toEqual({ text: "" });

    const nullText = fake(
      Response.json({ upload_url: "u" }),
      Response.json({ id: "t2" }),
      Response.json({ status: "completed", text: null }),
    );
    expect(await createSpeechEngine("assemblyai", { apiKey: "key" }, options(nullText))?.file(input)).toEqual({
      text: "",
    });
  });

  test("ElevenLabs sends the terms one by one", async () => {
    const f = fake(Response.json({ text: "oi" }));
    expect(await createSpeechEngine("elevenlabs", { apiKey: "key" }, options(f))?.file(input)).toEqual({ text: "oi" });
    expect(f.calls[0]?.url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect(form(f.calls[0]).getAll("keyterms")).toEqual(["Ada", "Theo"]);
    expect(form(f.calls[0]).get("model_id")).toBe("scribe_v2");
  });

  test("Soniox leaves nothing behind at the provider", async () => {
    const f = fake(
      Response.json({ id: "f1" }),
      Response.json({ id: "t1" }),
      Response.json({ status: "completed" }),
      Response.json({ text: "oi" }),
    );
    expect(await createSpeechEngine("soniox", { apiKey: "key" }, options(f))?.file(input)).toEqual({ text: "oi" });
    const deleted = f.calls.filter((c) => c.init?.method === "DELETE").map((c) => c.url);
    expect(deleted).toEqual(["https://api.soniox.com/v1/transcriptions/t1", "https://api.soniox.com/v1/files/f1"]);
  });

  test("Groq, OpenAI, DeepInfra and a local server speak the same format", async () => {
    for (const [provider, credentials, url] of [
      ["groq", { apiKey: "key" }, "https://api.groq.com/openai/v1/audio/transcriptions"],
      ["openai", { apiKey: "key" }, "https://api.openai.com/v1/audio/transcriptions"],
      ["deepinfra", { apiKey: "key" }, "https://api.deepinfra.com/v1/openai/audio/transcriptions"],
      ["local", { baseUrl: "http://whisper:8000/v1/" }, "http://whisper:8000/v1/audio/transcriptions"],
    ] as const) {
      const f = fake(Response.json({ text: "oi" }));
      expect(await createSpeechEngine(provider, credentials, options(f))?.file(input)).toEqual({ text: "oi" });
      expect(f.calls[0]?.url).toBe(url);
      expect(form(f.calls[0]).get("prompt")).toBe("Ada, Theo");
    }
  });

  test("DeepInfra gets Whisper large v3 turbo and its key, never the app's language or the workspace", async () => {
    const f = fake(Response.json({ text: "Oi, tudo bem?" }));
    const engine = createSpeechEngine("deepinfra", { apiKey: "fake-deepinfra-key" }, options(f));
    expect(await engine?.file({ ...input, orgId: "org-1" })).toEqual({ text: "Oi, tudo bem?" });
    const [call] = f.calls;
    expect(call?.url).toBe("https://api.deepinfra.com/v1/openai/audio/transcriptions");
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.headers).toEqual({ authorization: "Bearer fake-deepinfra-key" });
    expect(form(call).get("model")).toBe("openai/whisper-large-v3-turbo");
    expect(form(call).get("file")).toBeInstanceOf(File);
    expect(form(call).get("language")).toBeNull();
  });

  test("the app's language goes only where it is a hint: every other engine hears the language in the audio", async () => {
    // Someone with the app in English may speak Portuguese, and Whisper takes `language` as an order.
    for (const [provider, credentials, field] of [
      ["groq", { apiKey: "key" }, "language"],
      ["openai", { apiKey: "key" }, "language"],
      ["local", { baseUrl: "http://speech/v1" }, "language"],
      ["elevenlabs", { apiKey: "key" }, "language_code"],
    ] as const) {
      const f = fake(Response.json({ text: "oi" }));
      await createSpeechEngine(provider, credentials, options(f))?.file(input);
      expect(form(f.calls[0]).get(field)).toBeNull();
    }
    const assembly = fake(
      Response.json({ upload_url: "u" }),
      Response.json({ id: "t1" }),
      Response.json({ status: "completed", text: "" }),
    );
    await createSpeechEngine("assemblyai", { apiKey: "key" }, options(assembly))?.file(input);
    expect(json(assembly.calls[1]).language_code).toBeUndefined();
    const soniox = fake(
      Response.json({ id: "f1" }),
      Response.json({ id: "t1" }),
      Response.json({ status: "completed" }),
      Response.json({ text: "" }),
    );
    await createSpeechEngine("soniox", { apiKey: "key" }, options(soniox))?.file(input);
    expect(json(soniox.calls[1]).language_hints).toEqual(["pt"]);
  });

  test("a server of one's own that says a language isn't for it is refused at once, so the next engine tries", async () => {
    const notForMe = Response.json(
      { error: { message: "Parakeet doesn't know this language (it heard ja)", code: "unsupported_language" } },
      { status: 422 },
    );
    const f = fake(notForMe);
    const error = await createSpeechEngine("local", { baseUrl: "http://speech/v1" }, options(f))
      ?.file(input)
      .catch((e: unknown) => e);
    expect((error as SpeechError).reason).toBe("refused");
    expect(f.calls).toHaveLength(1);
  });

  test("a server of one's own is told the workspace and its key; a provider is never told the workspace", async () => {
    const local = fake(Response.json({ text: "oi" }));
    await createSpeechEngine("local", { baseUrl: "http://speech/v1", apiKey: "own-key" }, options(local))?.file({
      ...input,
      orgId: "org-1",
    });
    expect(local.calls[0]?.init?.headers).toEqual({ authorization: "Bearer own-key", "x-agentes-org": "org-1" });
    for (const provider of ["groq", "openai"] as const) {
      const f = fake(Response.json({ text: "oi" }));
      await createSpeechEngine(provider, { apiKey: "key" }, options(f))?.file({ ...input, orgId: "org-1" });
      expect(f.calls[0]?.init?.headers).toEqual({ authorization: "Bearer key" });
    }
  });

  test("a server that gives no answer in time is busy, so the next engine tries", async () => {
    const hanging = (async (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as SpeechFetch;
    const error = await createSpeechEngine("local", { baseUrl: "http://speech/v1" }, { fetch: hanging, timeoutMs: 20 })
      ?.file(input)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SpeechError);
    expect((error as SpeechError).reason).toBe("busy");
  });

  test("a warm-up goes to a server of one's own only where asked for, and never throws", async () => {
    const warm = fake(new Response(null, { status: 202 }));
    const engine = createSpeechEngine("local", { baseUrl: "http://speech/v1/", warm: true }, options(warm));
    engine?.warm?.("org-1");
    await Bun.sleep(1);
    expect(warm.calls.map((call) => [call.url, call.init?.method, call.init?.headers])).toEqual([
      ["http://speech/v1/warm", "POST", { "x-agentes-org": "org-1" }],
    ]);
    expect(createSpeechEngine("local", { baseUrl: "http://speech/v1" })?.warm).toBeUndefined();
    expect(createSpeechEngine("groq", { apiKey: "key" })?.warm).toBeUndefined();
    const failing = (async () => {
      throw new Error("down");
    }) as unknown as SpeechFetch;
    expect(() =>
      createSpeechEngine("local", { baseUrl: "http://speech/v1", warm: true }, { fetch: failing })?.warm?.("org-1"),
    ).not.toThrow();
  });

  test("what a provider needs is required", () => {
    expect(createSpeechEngine("groq", {})).toBeNull();
    expect(createSpeechEngine("deepinfra", {})).toBeNull();
    expect(createSpeechEngine("local", {})).toBeNull();
  });
});

describe("errors", () => {
  test("say whether another try can work, and never carry the key or raw body", async () => {
    for (const provider of ["elevenlabs", "deepinfra"] as const) {
      for (const [status, reason] of [
        [401, "auth"],
        [429, "busy"],
        [500, "busy"],
        [503, "busy"],
        [400, "refused"],
      ] as const) {
        const f = fake(new Response("raw-secret-payload-secret-key", { status }));
        const error = await createSpeechEngine(provider, { apiKey: "secret-key" }, options(f))
          ?.file(input)
          .catch((e) => e);
        expect(error).toBeInstanceOf(SpeechError);
        expect((error as SpeechError).reason).toBe(reason);
        expect((error as SpeechError).provider).toBe(provider);
        expect((error as SpeechError).message).not.toContain("secret-key");
        expect((error as SpeechError).message).not.toContain("raw-secret-payload");
      }
    }
  });

  test("classifies structured invalid_api_key as auth even on HTTP 400, while keeping non-auth 400 refused", async () => {
    const elevenAuth = fake(
      Response.json(
        { detail: { status: "invalid_api_key", message: "Invalid API key secret-key-999" } },
        { status: 400 },
      ),
    );
    const err1 = await createSpeechEngine("elevenlabs", { apiKey: "secret-key-999" }, options(elevenAuth))
      ?.file(input)
      .catch((e) => e);
    expect(err1).toBeInstanceOf(SpeechError);
    expect((err1 as SpeechError).reason).toBe("auth");
    expect((err1 as SpeechError).provider).toBe("elevenlabs");
    expect(speechFailureOf(err1)).toEqual({ provider: "elevenlabs", category: "auth" });
    expect((err1 as SpeechError).message).not.toContain("secret-key-999");

    const groqAuth = fake(Response.json({ error: { code: "invalid_api_key", message: "bad key" } }, { status: 400 }));
    const err2 = await createSpeechEngine("groq", { apiKey: "secret-key-999" }, options(groqAuth))
      ?.file(input)
      .catch((e) => e);
    expect(err2).toBeInstanceOf(SpeechError);
    expect((err2 as SpeechError).reason).toBe("auth");
    expect(speechFailureOf(err2)).toEqual({ provider: "groq", category: "auth" });

    const elevenRefused = fake(
      Response.json({ detail: { status: "invalid_audio", message: "corrupted m4a" } }, { status: 400 }),
    );
    const err3 = await createSpeechEngine("elevenlabs", { apiKey: "good-key" }, options(elevenRefused))
      ?.file(input)
      .catch((e) => e);
    expect(err3).toBeInstanceOf(SpeechError);
    expect((err3 as SpeechError).reason).toBe("refused");
    expect(speechFailureOf(err3)).toEqual({ provider: "elevenlabs", category: "refused" });
    expect((err3 as SpeechError).message).not.toContain("corrupted m4a");
  });

  test("firstWords preserves provider and category on terminal failure instead of returning null", async () => {
    const authFetch = fake(Response.json({ detail: { status: "invalid_api_key", message: "nope" } }, { status: 400 }));
    const authEngine = createSpeechEngine("elevenlabs", { apiKey: "bad-key" }, options(authFetch));
    if (!authEngine) throw new Error("expected engine");
    const authErr = await firstWords([authEngine], input, 100).catch((e) => e);
    expect(authErr).toBeInstanceOf(SpeechError);
    expect(speechFailureOf(authErr)).toEqual({ provider: "elevenlabs", category: "auth" });

    const refusedFetch = fake(
      Response.json({ detail: { status: "invalid_audio", message: "bad audio" } }, { status: 400 }),
    );
    const refusedEngine = createSpeechEngine("elevenlabs", { apiKey: "good-key" }, options(refusedFetch));
    if (!refusedEngine) throw new Error("expected engine");
    const refusedErr = await firstWords([refusedEngine], input, 100).catch((e) => e);
    expect(refusedErr).toBeInstanceOf(SpeechError);
    expect(speechFailureOf(refusedErr)).toEqual({ provider: "elevenlabs", category: "refused" });
  });

  test("HTTP 200 without a string text field is rejected with sanitized diagnostics, while empty string stays silence", async () => {
    const okSilence = fake(Response.json({ text: "" }));
    expect(await createSpeechEngine("elevenlabs", { apiKey: "good-key" }, options(okSilence))?.file(input)).toEqual({
      text: "",
    });

    for (const body of [{}, { ok: true, secret: "raw-secret-777" }, { text: null }, { text: 123 }]) {
      const missingText = fake(Response.json(body, { status: 200 }));
      const err = await createSpeechEngine("elevenlabs", { apiKey: "good-key" }, options(missingText))
        ?.file(input)
        .catch((e) => e);
      expect(err).toBeInstanceOf(SpeechError);
      expect(speechFailureOf(err)).toEqual({ provider: "elevenlabs", category: "unavailable" });
      expect((err as SpeechError).message).not.toContain("raw-secret-777");
      expect((err as SpeechError).message).not.toContain("good-key");
    }

    const authIn200 = fake(Response.json({ detail: { status: "invalid_api_key", message: "raw-secret-777" } }));
    const authErr = await createSpeechEngine("elevenlabs", { apiKey: "bad-key" }, options(authIn200))
      ?.file(input)
      .catch((e) => e);
    expect(authErr).toBeInstanceOf(SpeechError);
    expect(speechFailureOf(authErr)).toEqual({ provider: "elevenlabs", category: "auth" });
    expect((authErr as SpeechError).message).not.toContain("raw-secret-777");
  });
});

test("cleanTerms drops repeats, long phrases and refused characters", () => {
  expect(cleanTerms(["Ada", "ada", "x", "a b c d e f g", "<Theo>"], 10, 6)).toEqual(["Ada", "Theo"]);
  expect(cleanTerms(["Ada", "Theo", "Lia"], 2, 6)).toEqual(["Ada", "Theo"]);
});
