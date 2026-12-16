import { expect, test } from "bun:test";
import { createVoiceService } from "../src/voice-service";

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
