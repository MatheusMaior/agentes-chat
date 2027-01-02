import { afterEach, describe, expect, test } from "bun:test";
import {
  channelTopic,
  createMemoryBlobStore,
  createSpeechEngine,
  type RealtimeEvent,
  type SpeechEngine,
  SpeechError,
  type SpeechProviderId,
  typingTopic,
} from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  acceptVoiceClip,
  attachedLine,
  createChannel,
  createFileArtifact,
  createLiveFile,
  createLocalKeyWrapper,
  createSpeechSettings,
  deleteMessage,
  envSpeechEngines,
  fileBytesOf,
  MAX_MESSAGE_LENGTH,
  openFileConversation,
  previewMediaKind,
  previewMeta,
  pruneMessageVersions,
  publishTyping,
  readableBody,
  renderPush,
  replyExcerpt,
  restoreMessage,
  shareArtifact,
  storedBytes,
  storedFileById,
  storedFileOfArtifact,
  sweepExpiredVoice,
  transcribeVoiceClip,
  VOICE_NO_ENGINE_BODY,
  type VoiceDeps,
  type VoiceLimits,
  voiceAllowed,
  voiceClipAudio,
  voiceFailureBody,
  voiceOf,
  voiceStatusText,
} from "../src";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";
import { until } from "./stream-fixtures";

const { voiceClips, messages } = schema;

let f: Fixture;
afterEach(async () => {
  // Tests with no database of their own must not close the last one again.
  await f?.close();
  f = undefined as unknown as Fixture;
});

const DAY = 24 * 3600_000;

/** A fake engine: each call takes the next answer; an Error is thrown. */
function engine(
  ...answers: (string | Error)[]
): SpeechEngine & { terms: string[][]; sent: { orgId?: string; durationMs?: number }[] } {
  const terms: string[][] = [];
  const sent: { orgId?: string; durationMs?: number }[] = [];
  return {
    id: "groq" as SpeechProviderId,
    model: "fake",
    nanoUsdPerHour: 3_600_000_000,
    minBilledSeconds: 0,
    terms,
    sent,
    async file(input) {
      terms.push(input.terms);
      sent.push({ orgId: input.orgId, durationMs: input.durationMs });
      const next = answers.shift() ?? "";
      if (next instanceof Error) throw next;
      return { text: next };
    },
  };
}

const voiceDeps = (engines: SpeechEngine[], over: Partial<VoiceDeps> = {}): VoiceDeps => ({
  db: f.db,
  pubsub: f.pubsub,
  blobs: f.artifactDeps.blobs,
  engines: () => engines,
  limits: null,
  retentionDays: 90,
  ...over,
});

const recording = (over: Partial<Parameters<typeof acceptVoiceClip>[4]> = {}) => ({
  audio: new Uint8Array([1, 2, 3, 4]),
  contentType: "audio/mp4",
  durationMs: 3000,
  peaks: [0.1, 2, -1, "x"],
  clientId: crypto.randomUUID(),
  ...over,
});

const accept = (deps: VoiceDeps, over: Parameters<typeof recording>[0] = {}) =>
  acceptVoiceClip(deps, f.owner.id, f.org.id, f.general.id, recording(over));

const clipOf = async (id: string) => {
  const [clip] = await f.db.select().from(voiceClips).where(eq(voiceClips.id, id));
  if (!clip) throw new Error("no clip");
  return clip;
};

const age = (id: string, days: number) =>
  f.db
    .update(voiceClips)
    .set({ createdAt: new Date(Date.now() - days * DAY) })
    .where(eq(voiceClips.id, id));

const messageOf = async (clipId: string) => {
  const clip = await clipOf(clipId);
  if (!clip.messageId) return null;
  const [m] = await f.db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.id, clip.messageId)));
  return m ?? null;
};

describe("agents use the recording itself", () => {
  const agentIn = (channelId: string, runId: string | null = null) => ({
    type: "agent" as const,
    agentId: f.agent.id,
    channelId,
    runId,
  });

  const posted = async (deps: VoiceDeps, channelId = f.general.id) => {
    const { clipId } = await acceptVoiceClip(deps, f.owner.id, f.org.id, channelId, recording());
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    return { clipId, message: await messageOf(clipId) };
  };

  test("the context names the voice clip, and every file path resolves it to the same bytes, with no file made", async () => {
    f = await setup();
    const { clipId, message } = await posted(voiceDeps([engine("faz um vídeo com a minha voz")]));
    expect(attachedLine({ meta: message?.meta ?? {} })).toContain(`voice clip ${clipId}`);
    // Written by speech to text: the agent is told, and not of a take with no words heard.
    expect(attachedLine({ meta: message?.meta ?? {} })).toContain("a name may be misheard");
    const take = { clipId, durationMs: 4200, peaks: [] };
    expect(attachedLine({ meta: { voice: { ...take, noWords: true } } })).not.toContain("misheard");
    expect(await f.db.select().from(schema.artifacts)).toEqual([]);
    const agent = agentIn(f.general.id);
    const file = await fileBytesOf(f.artifactDeps, agent, f.org.id, clipId);
    expect(file).toMatchObject({ contentType: "audio/mp4", bytes: new Uint8Array([1, 2, 3, 4]) });
    expect(file.name).toMatch(/^voice-message-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.m4a$/);
    expect((await fileBytesOf(f.artifactDeps, agent, f.org.id, `${clipId}.m4a`)).name).toBe(file.name);
    await expect(fileBytesOf(f.artifactDeps, agent, f.org.id, clipId, 3)).rejects.toThrow("too large");
    expect(await storedFileOfArtifact(f.artifactDeps, agent, f.org.id, clipId)).toMatchObject({ size: 4 });
    // A link this server signed for a vendor (ADR 0170 §4) opens it too.
    expect(await storedFileById(f.artifactDeps, f.org.id, clipId)).toMatchObject({ contentType: "audio/mp4", size: 4 });
    // A person's own paths (a thumbnail, the Drive) never take a clip's id.
    const person = { type: "person" as const, userId: f.owner.id };
    await expect(fileBytesOf(f.artifactDeps, person, f.org.id, clipId)).rejects.toThrow();
  });

  test("a run that doesn't read the conversation is refused", async () => {
    f = await setup();
    const notes = await createChannel(f.db, f.owner.id, f.org.id, { name: "private-notes", visibility: "private" });
    const { clipId } = await posted(voiceDeps([engine("o plano")]), notes.id);
    await expect(fileBytesOf(f.artifactDeps, agentIn(f.general.id), f.org.id, clipId)).rejects.toThrow(
      "in a conversation you don't read",
    );
  });

  test("past its retention the reference says only the words remain", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    const { clipId } = await accept(deps);
    await age(clipId, 91);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const message = await messageOf(clipId);
    expect(attachedLine({ meta: message?.meta ?? {} })).toContain("its recording is no longer kept");
    await expect(fileBytesOf(f.artifactDeps, agentIn(f.general.id), f.org.id, clipId)).rejects.toThrow(
      "only its words remain",
    );
  });

  test("a confidential thread's clip resolves only for a run of that thread, and not once its prune took it", async () => {
    f = await setup();
    const { clipId, message } = await posted(voiceDeps([engine("o plano secreto")]));
    const root = message?.id ?? "";
    await f.db
      .insert(schema.confidentialThreads)
      .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root, markedAt: new Date() });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: root,
        triggerMessageId: root,
        trigger: "mention",
        hop: 1,
        brain: "claude_code",
      })
      .returning();
    await expect(fileBytesOf(f.artifactDeps, agentIn(f.general.id), f.org.id, clipId)).rejects.toThrow("confidential");
    const inThread = agentIn(f.general.id, run?.id ?? null);
    // A program on a computer reads the thread's words as the stub: not their audio either.
    await expect(fileBytesOf(f.artifactDeps, inThread, f.org.id, clipId)).rejects.toThrow("confidential");
    await f.db
      .update(schema.agentRuns)
      .set({ brain: "model" })
      .where(eq(schema.agentRuns.id, run?.id ?? ""));
    expect((await fileBytesOf(f.artifactDeps, inThread, f.org.id, clipId)).bytes).toEqual(new Uint8Array([1, 2, 3, 4]));
    await f.db.update(voiceClips).set({ audioDeletedAt: new Date() }).where(eq(voiceClips.id, clipId));
    await expect(fileBytesOf(f.artifactDeps, inThread, f.org.id, clipId)).rejects.toThrow("no longer kept");
  });

  test("kept as a file only when asked: share_artifact makes one normal file of it", async () => {
    f = await setup();
    const { clipId } = await posted(voiceDeps([engine("salva esse áudio")]));
    const shared = await shareArtifact(f.artifactDeps, agentIn(f.general.id), f.org.id, clipId, {
      requesterUserId: f.owner.id,
    });
    expect(shared).toMatchObject({ copied: true, from: { kind: "voice" } });
    const person = { type: "person" as const, userId: f.owner.id };
    const file = await fileBytesOf(f.artifactDeps, person, f.org.id, shared.artifact.id);
    expect(file).toMatchObject({ contentType: "audio/mp4", bytes: new Uint8Array([1, 2, 3, 4]) });
    expect((await f.db.select().from(schema.artifacts)).map((a) => a.id)).toEqual([shared.artifact.id]);
  });
});

describe("sending", () => {
  test("the recording becomes a message whose words are in its body", async () => {
    f = await setup();
    const fake = engine("Ada, puxa as vendas");
    const deps = voiceDeps([fake]);
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const message = await messageOf(clipId);
    expect(message?.body).toBe("Ada, puxa as vendas");
    const voice = voiceOf(message?.meta);
    expect(voice).toMatchObject({ clipId, durationMs: 3000, peaks: [0.1, 1, 0, 0] });
    expect(voice?.noWords).toBeUndefined();
    expect(fake.terms[0]).toContain(f.agent.name);
    // The engine knows whose recording it is and how long: a server of one's own routes and times by them.
    expect(fake.sent[0]).toEqual({ orgId: f.org.id, durationMs: 3000 });
    expect((await clipOf(clipId)).status).toBe("sent");
    expect((await clipOf(clipId)).costNanoUsd).toBe(3_000_000);
  });

  test("a resend finds what the first send stored, and a second run posts nothing new", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    const clientId = "same";
    const first = await accept(deps, { clientId });
    expect(await accept(deps, { clientId })).toEqual(first);
    await transcribeVoiceClip(deps, first.clipId, { finalAttempt: false });
    await transcribeVoiceClip(deps, first.clipId, { finalAttempt: false });
    const rows = await f.db.select().from(messages).where(eq(messages.channelId, f.general.id));
    expect(rows.filter((m) => voiceOf(m.meta))).toHaveLength(1);
  });

  test("a recording whose workspace began being deleted before its words came is dropped, never sent", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    const { clipId } = await accept(deps);
    await f.db
      .update(schema.organizations)
      .set({ deletionDueAt: new Date(Date.now() + 7 * DAY) })
      .where(eq(schema.organizations.id, f.org.id));
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    expect((await clipOf(clipId)).status).toBe("dropped");
    expect(await messageOf(clipId)).toBeNull();
  });

  test("only audio is taken, within its limits, and only where the workspace has voice messages", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    await expect(accept(deps, { contentType: "text/html" })).rejects.toMatchObject({ code: "voice.bad_type" });
    await expect(accept(deps, { durationMs: 6 * 60_000 })).rejects.toMatchObject({ code: "voice.bad_duration" });
    await f.db
      .insert(schema.organizationSettings)
      .values({ orgId: f.org.id, voiceMessages: false })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { voiceMessages: false } });
    await expect(accept(deps)).rejects.toMatchObject({ code: "voice.unavailable" });
  });

  test("with no engine on the server a recording still goes at once, as audio the agent is told it can't hear", async () => {
    f = await setup();
    const deps = voiceDeps([]);
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const message = await messageOf(clipId);
    expect(message?.body).toBe(VOICE_NO_ENGINE_BODY);
    expect(voiceOf(message?.meta)?.noWords).toBe(true);
    expect((await clipOf(clipId)).status).toBe("sent");
  });

  test("the next engine takes over from one that fails", async () => {
    f = await setup();
    const deps = voiceDeps([engine(new SpeechError("busy", "down")), engine("oi")]);
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    expect((await messageOf(clipId))?.body).toBe("oi");
  });

  test("a slow engine gets the next one beside it after its time alone, and the first words win", async () => {
    f = await setup();
    let late: (value: { text: string }) => void = () => {};
    const slow: SpeechEngine = {
      ...engine(),
      id: "local" as SpeechProviderId,
      file: () => new Promise((resolve) => (late = resolve)),
    };
    const fast = { ...engine("oi, tudo certo"), id: "deepinfra" as SpeechProviderId };
    const deps = voiceDeps([slow, fast], { hedgeAfterMs: () => 10 });
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    expect((await messageOf(clipId))?.body).toBe("oi, tudo certo");
    expect((await clipOf(clipId)).engine).toBe("deepinfra");
    // The slow one's answer arriving afterwards changes nothing.
    late({ text: "tarde demais" });
    await Bun.sleep(5);
    expect((await messageOf(clipId))?.body).toBe("oi, tudo certo");
  });

  test("an engine that answers in time never wakes the next one", async () => {
    f = await setup();
    const first = engine("rápido");
    const second = engine("nunca");
    const deps = voiceDeps([first, second], { hedgeAfterMs: () => 50 });
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    await Bun.sleep(80);
    expect((await messageOf(clipId))?.body).toBe("rápido");
    expect(second.sent).toHaveLength(0);
  });

  test("a server of one's own that says the language isn't for it hands over at once, with no retry", async () => {
    f = await setup();
    // The speech service answers 422 for a language Parakeet doesn't know, which the adapter reads as refused.
    const own = engine(new SpeechError("refused", "The speech server answered 422: unsupported_language"));
    const next = engine("こんにちは");
    const deps = voiceDeps([own, next]);
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    expect((await messageOf(clipId))?.body).toBe("こんにちは");
    expect([own.sent.length, next.sent.length]).toEqual([1, 1]);
  });

  test("when the next engine fails too, the recording waits for a retry as before", async () => {
    f = await setup();
    const notForMe = () => new SpeechError("refused", "The speech server answered 422: unsupported_language");
    const busy = () => new SpeechError("busy", "Groq answered 503");
    const deps = voiceDeps([engine(notForMe(), notForMe()), engine(busy(), busy())]);
    const { clipId } = await accept(deps);
    await expect(transcribeVoiceClip(deps, clipId, { finalAttempt: false })).rejects.toBeInstanceOf(SpeechError);
    expect((await clipOf(clipId)).status).toBe("pending");
    await transcribeVoiceClip(deps, clipId, { finalAttempt: true });
    expect(voiceOf((await messageOf(clipId))?.meta)?.noWords).toBe(true);
  });

  test("a refusal after a busy engine still leaves the recording for a retry, in any order", async () => {
    f = await setup();
    // SPEECH_ENGINES=groq,local: Groq busy for a moment, then our server's "not for me".
    const busy = new SpeechError("busy", "Groq answered 503");
    const notForMe = new SpeechError("refused", "The speech server answered 422: unsupported_language");
    const deps = voiceDeps([engine(busy, "oi"), engine(notForMe)]);
    const { clipId } = await accept(deps);
    await expect(transcribeVoiceClip(deps, clipId, { finalAttempt: false })).rejects.toBe(busy);
    expect((await clipOf(clipId)).status).toBe("pending");
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    expect((await messageOf(clipId))?.body).toBe("oi");
  });

  test("SPEECH_ENGINES=local,deepinfra: DeepInfra takes what our server is too busy for or doesn't know", async () => {
    f = await setup();
    for (const status of [503, 422]) {
      const urls: string[] = [];
      const fetch = (async (url: string | URL | Request) => {
        urls.push(String(url));
        return String(url).startsWith("http://speech:8000/")
          ? Response.json({ error: { message: "not now" } }, { status })
          : Response.json({ text: "Oi, tudo bem?" });
      }) as unknown as typeof globalThis.fetch;
      const engines = envSpeechEngines(
        "local,deepinfra",
        { local: { baseUrl: "http://speech:8000/v1" }, deepinfra: { apiKey: "fake-deepinfra-key" } },
        { fetch },
      );
      const deps = voiceDeps(engines);
      const { clipId } = await accept(deps);
      await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
      expect((await messageOf(clipId))?.body).toBe("Oi, tudo bem?");
      expect(urls).toEqual([
        "http://speech:8000/v1/audio/transcriptions",
        "https://api.deepinfra.com/v1/openai/audio/transcriptions",
      ]);
      // 3 s at $0.012 an hour, with no minimum.
      expect(await clipOf(clipId)).toMatchObject({ status: "sent", engine: "deepinfra", costNanoUsd: 10_000 });
    }
  });
});

describe("“gravando áudio…” while the words are made out", () => {
  /** A slow engine and what the conversation and the agents' quiet window hear meanwhile. */
  const listening = async () => {
    f = await setup();
    let answer: (words: { text: string }) => void = () => {};
    const slow: SpeechEngine = { ...engine(), file: () => new Promise((resolve) => (answer = resolve)) };
    const deps = voiceDeps([slow], { beatMs: 20 });
    const { clipId } = await accept(deps);
    const heard: { topic: string; e: RealtimeEvent }[] = [];
    for (const topic of [channelTopic(f.general.id), typingTopic])
      f.pubsub.subscribe(topic, (e) => {
        if (e.type === "user.typing" || e.type === "message.created") heard.push({ topic, e });
      });
    const done = transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const beats = () => heard.filter((h) => h.e.type === "user.typing" && h.e.kind === "voice");
    return { done, answer: (text: string) => answer({ text }), heard, beats };
  };

  test("the others keep seeing it from the upload to the message, which ends it: none comes after it", async () => {
    const { done, answer, heard, beats } = await listening();
    // At once, then every beat, to the conversation and to the agents' quiet window alike.
    await until(() => beats().length >= 6, "three beats");
    expect(beats()[0]?.e).toEqual({
      type: "user.typing",
      channelId: f.general.id,
      threadId: null,
      userId: f.owner.id,
      ttlMs: 5000,
      kind: "voice",
    });
    expect(new Set(beats().map((b) => b.topic))).toEqual(new Set([channelTopic(f.general.id), typingTopic]));
    answer("subiu o deploy");
    await done;
    const message = heard.findIndex((h) => h.e.type === "message.created");
    expect(message).toBeGreaterThan(heard.map((h) => h.e.type).lastIndexOf("user.typing"));
    const count = heard.length;
    await Bun.sleep(60);
    expect(heard.length).toBe(count);
  });

  test("a long one, too big for its event, still names who sent it, so the line ends with it all the same", async () => {
    const { done, answer, heard } = await listening();
    await Bun.sleep(30);
    // About five minutes of speech: more than the event carries.
    answer("e depois a gente revisa o relatório de ontem ".repeat(160));
    await done;
    const created = heard.find((h) => h.e.type === "message.created")?.e;
    expect(created).toMatchObject({ threadId: null, agentRunId: null, authorUserId: f.owner.id });
    expect(created && "message" in created).toBe(false);
  });

  test("writing takes over: her typing in the channel ends it while the words are still on their way", async () => {
    const { done, answer, beats } = await listening();
    await Bun.sleep(30);
    await publishTyping(f.pubsub, { channelId: f.general.id, threadId: null, userId: f.owner.id });
    const count = beats().length;
    await Bun.sleep(60);
    expect(beats().length).toBe(count);
    answer("e mais uma coisa");
    await done;
  });
});

describe("when there are no words", () => {
  test("nothing said drops the recording and tells its sender", async () => {
    f = await setup();
    const deps = voiceDeps([engine("  ")]);
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const clip = await clipOf(clipId);
    expect(clip.status).toBe("dropped");
    expect(clip.audioDeletedAt).not.toBeNull();
    expect(await messageOf(clipId)).toBeNull();
  });

  test("a failing engine retries, and the last try still sends the audio, marked as having no words", async () => {
    f = await setup();
    const down = () => new SpeechError("busy", "down");
    const deps = voiceDeps([engine(down(), down())]);
    const { clipId } = await accept(deps);
    await expect(transcribeVoiceClip(deps, clipId, { finalAttempt: false })).rejects.toBeInstanceOf(SpeechError);
    expect((await clipOf(clipId)).status).toBe("pending");
    await transcribeVoiceClip(deps, clipId, { finalAttempt: true });
    const message = await messageOf(clipId);
    expect(message?.body).toBe(voiceFailureBody({ provider: "groq", category: "unavailable" }));
    expect(voiceOf(message?.meta)?.noWords).toBe(true);
  });

  test("HTTP 400 invalid_api_key and refused audio produce sanitized diagnostics without raw body, key or terms", async () => {
    f = await setup();
    const rawSecret = "raw-provider-secret-999";
    const apiKey = "xi-secret-key-888";
    const authFetch = (async () =>
      Response.json(
        { detail: { status: "invalid_api_key", message: `Invalid key ${apiKey} ${rawSecret}` } },
        { status: 400 },
      )) as unknown as typeof globalThis.fetch;
    const authEngine = createSpeechEngine("elevenlabs", { apiKey }, { fetch: authFetch });
    if (!authEngine) throw new Error("expected engine");
    const authDeps = voiceDeps([authEngine]);
    const authClip = await accept(authDeps);
    await transcribeVoiceClip(authDeps, authClip.clipId, { finalAttempt: false });
    const authMsg = await messageOf(authClip.clipId);
    expect(authMsg?.body).toBe(voiceFailureBody({ provider: "elevenlabs", category: "auth" }));
    expect(authMsg?.body).not.toContain(rawSecret);
    expect(authMsg?.body).not.toContain(apiKey);
    expect(authMsg?.body).not.toContain(f.agent.name);
    expect(voiceOf(authMsg?.meta)?.noWords).toBe(true);

    const refusedFetch = (async () =>
      Response.json(
        { detail: { status: "invalid_audio", message: `Bad clip ${rawSecret}` } },
        { status: 400 },
      )) as unknown as typeof globalThis.fetch;
    const refusedEngine = createSpeechEngine("elevenlabs", { apiKey }, { fetch: refusedFetch });
    if (!refusedEngine) throw new Error("expected engine");
    const refusedDeps = voiceDeps([refusedEngine]);
    const refusedClip = await accept(refusedDeps);
    await transcribeVoiceClip(refusedDeps, refusedClip.clipId, { finalAttempt: false });
    const refusedMsg = await messageOf(refusedClip.clipId);
    expect(refusedMsg?.body).toBe(voiceFailureBody({ provider: "elevenlabs", category: "refused" }));
    expect(refusedMsg?.body).not.toContain(rawSecret);
    expect(refusedMsg?.body).not.toContain(apiKey);
    expect(voiceOf(refusedMsg?.meta)?.noWords).toBe(true);
  });

  test("an auth failure on the first provider falls back to a working second provider", async () => {
    f = await setup();
    const badFetch = (async () =>
      Response.json({ detail: { status: "invalid_api_key" } }, { status: 400 })) as unknown as typeof globalThis.fetch;
    const okFetch = (async () => Response.json({ text: "bom dia" })) as unknown as typeof globalThis.fetch;
    const first = createSpeechEngine("elevenlabs", { apiKey: "bad-key" }, { fetch: badFetch });
    const second = createSpeechEngine("groq", { apiKey: "good-key" }, { fetch: okFetch });
    if (!first || !second) throw new Error("expected engines");
    const deps = voiceDeps([first, second]);
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    expect((await messageOf(clipId))?.body).toBe("bom dia");
    expect((await clipOf(clipId)).engine).toBe("groq");
  });
});

describe("typed text and files beside the take", () => {
  const upload = (userId: string, title: string, channelId?: string) =>
    createFileArtifact(f.artifactDeps, { type: "person", userId }, f.org.id, {
      title,
      name: title,
      bytes: new TextEncoder().encode("x"),
      ...(channelId ? { channelId } : {}),
    });

  test("one message carries them: typed text first, a blank line, the words, and the files", async () => {
    f = await setup();
    const deps = voiceDeps([engine("e o deploy de ontem")]);
    const shot = await upload(f.owner.id, "tela.png");
    const typed = "@dev olha isto\n\nsegunda linha";
    const { clipId } = await accept(deps, { text: `  ${typed}  `, attachments: [shot.id] });
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const message = await messageOf(clipId);
    expect(message?.body).toBe(`${typed}\n\ne o deploy de ontem`);
    expect(voiceOf(message?.meta)?.text).toBe(typed);
    expect(message?.meta.artifacts).toEqual([
      expect.objectContaining({
        id: shot.id,
        version: 1,
        title: "tela.png",
        name: "tela.png",
        contentType: "image/png",
      }),
    ]);
    // The typed mention wakes the agent, as a typed message's does.
    expect(message?.mentionedAgentIds).toEqual([f.agent.id]);
    const rows = await f.db.select().from(messages).where(eq(messages.channelId, f.general.id));
    expect(rows.filter((m) => m.authorUserId === f.owner.id)).toHaveLength(1);
  });

  test("a take with no words still posts the typed text and the files; one with neither is dropped", async () => {
    f = await setup();
    const deps = voiceDeps([engine("  ", "  ")]);
    const shot = await upload(f.owner.id, "tela.png");
    const withText = await accept(deps, { text: "só o texto" });
    await transcribeVoiceClip(deps, withText.clipId, { finalAttempt: false });
    const posted = await messageOf(withText.clipId);
    expect(posted?.body).toBe("só o texto");
    expect(voiceOf(posted?.meta)?.text).toBe("só o texto");
    const filesOnly = await accept(deps, { attachments: [shot.id] });
    await transcribeVoiceClip(deps, filesOnly.clipId, { finalAttempt: false });
    const files = await messageOf(filesOnly.clipId);
    expect(files?.body).toBe("");
    expect(files?.meta.artifacts).toHaveLength(1);
  });

  test("when no engine could make out the words, the agent reads the typed text and the placeholder", async () => {
    f = await setup();
    const deps = voiceDeps([engine(new SpeechError("busy", "down"))]);
    const { clipId } = await accept(deps, { text: "veja a tela" });
    await transcribeVoiceClip(deps, clipId, { finalAttempt: true });
    const message = await messageOf(clipId);
    expect(message?.body).toBe(`veja a tela\n\n${voiceFailureBody({ provider: "groq", category: "unavailable" })}`);
    expect(voiceOf(message?.meta)).toMatchObject({ text: "veja a tela", noWords: true });
    // Apps that predate the typed text hide a `noWords` body: this one holds the typed text, so they show it whole.
    expect(message?.meta.voice).not.toHaveProperty("noWords");
  });

  test("typed text up to a message's limit still posts, with the words in what is left", async () => {
    f = await setup();
    const deps = voiceDeps([engine("e o deploy de ontem")]);
    const typed = "x".repeat(MAX_MESSAGE_LENGTH - 7);
    const { clipId } = await accept(deps, { text: typed });
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const message = await messageOf(clipId);
    expect(message?.body).toBe(`${typed}\n\ne o d`);
    expect(voiceOf(message?.meta)?.text).toBe(typed);
  });

  test("the text has a typed message's limit and the files a typed message's checks, before anything is stored", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    await expect(accept(deps, { text: "x".repeat(MAX_MESSAGE_LENGTH + 1) })).rejects.toMatchObject({
      code: "message.too_long",
    });
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const hers = await upload(bia.id, "dela.txt");
    await expect(accept(deps, { attachments: [hers.id] })).rejects.toMatchObject({
      code: "message.attachment_not_found",
    });
    await expect(accept(deps, { attachments: [crypto.randomUUID()] })).rejects.toMatchObject({
      code: "message.attachment_not_found",
    });
    // A file of this channel may go, whoever uploaded it.
    const shared = await upload(bia.id, "do-canal.txt", f.general.id);
    await expect(accept(deps, { attachments: [shared.id] })).resolves.toMatchObject({ clipId: expect.any(String) });
    expect((await f.db.select().from(voiceClips)).map((c) => c.attachments)).toEqual([[shared.id]]);
  });
});

describe("in a live file's conversation (ADR 0199)", () => {
  test("a take keeps what was selected in the file and its thread panel's reply, as a typed message does", async () => {
    f = await setup();
    const deps = voiceDeps([engine("muda este valor")]);
    const byDev = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, threadId: null };
    const sheet = await createLiveFile(f.artifactDeps, byDev, f.org.id, { kind: "canvas", title: "Plano" });
    const at = await openFileConversation(f.artifactDeps, f.owner.id, f.org.id, sheet.id);
    const selection = { label: "1 imagem", shapes: ["img_1"] };
    const { clipId } = await acceptVoiceClip(deps, f.owner.id, f.org.id, at.channelId, {
      ...recording(),
      threadId: at.rootId,
      liveRef: { artifactId: sheet.id, selection },
      openThread: true,
    });
    expect((await clipOf(clipId)).openThread).toBe(true);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const message = await messageOf(clipId);
    expect(message?.meta.liveRef).toEqual({ artifactId: sheet.id, kind: "canvas", title: "Plano", selection });
    const [thread] = await f.db.select().from(schema.threads).where(eq(schema.threads.rootMessageId, at.rootId));
    expect(thread?.openedByReplyAt).toBeInstanceOf(Date);
    // Another file, or a channel that isn't a file's conversation, is refused before anything is stored.
    const other = await createLiveFile(f.artifactDeps, byDev, f.org.id, { kind: "canvas", title: "Outro" });
    await expect(
      acceptVoiceClip(deps, f.owner.id, f.org.id, at.channelId, {
        ...recording(),
        threadId: at.rootId,
        liveRef: { artifactId: other.id },
      }),
    ).rejects.toMatchObject({ code: "message.live_ref" });
    await expect(accept(deps, { liveRef: { artifactId: sheet.id } })).rejects.toMatchObject({
      code: "message.live_ref",
    });
    expect(await f.db.select().from(voiceClips)).toHaveLength(1);
  });
});

describe("fair use", () => {
  const limits: VoiceLimits = { personMinutesPerDay: 1, orgMinutesPerMember: 0, orgMinMinutesPerDay: 0 };

  test("stops a person over the limit, never one recording short", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")], { limits });
    expect(await voiceAllowed(deps, f.owner.id, f.org.id)).toBe(true);
    await accept(deps, { durationMs: 90_000 });
    expect(await voiceAllowed(deps, f.owner.id, f.org.id)).toBe(false);
    await expect(accept(deps)).rejects.toMatchObject({ code: "voice.limit" });
  });

  test("a day later the minutes are back, and a recording's expiry doesn't give them back early", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")], { limits });
    const { clipId } = await accept(deps, { durationMs: 90_000 });
    await f.db.update(voiceClips).set({ audioDeletedAt: new Date() }).where(eq(voiceClips.id, clipId));
    expect(await voiceAllowed(deps, f.owner.id, f.org.id)).toBe(false);
    await age(clipId, 1.1);
    expect(await voiceAllowed(deps, f.owner.id, f.org.id)).toBe(true);
  });

  test("the workspace's cap is never below its minimum", async () => {
    f = await setup();
    const cap = { personMinutesPerDay: 0, orgMinutesPerMember: 1, orgMinMinutesPerDay: 2 };
    const deps = voiceDeps([engine("oi")], { limits: cap });
    await accept(deps, { durationMs: 90_000 });
    expect(await voiceAllowed(deps, f.owner.id, f.org.id)).toBe(true);
    await accept(deps, { durationMs: 90_000 });
    expect(await voiceAllowed(deps, f.owner.id, f.org.id)).toBe(false);
  });

  test("no limits, as on any self-hosted server", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    await accept(deps, { durationMs: 300_000 });
    expect(await voiceAllowed(deps, f.owner.id, f.org.id)).toBe(true);
  });
});

describe("retention", () => {
  const sent = async (deps: VoiceDeps) => {
    const { clipId } = await accept(deps);
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    return clipId;
  };

  test("the message says when the recording goes; with retention off, it doesn't", async () => {
    f = await setup();
    const clipId = await sent(voiceDeps([engine("oi")]));
    const clip = await clipOf(clipId);
    const voice = voiceOf((await messageOf(clipId))?.meta);
    expect(voice?.expiresAt).toBe(new Date(clip.createdAt.getTime() + 90 * DAY).toISOString());
    const forever = await sent(voiceDeps([engine("oi")], { retentionDays: 0 }));
    expect(voiceOf((await messageOf(forever))?.meta)?.expiresAt).toBeUndefined();
  });

  test("the sweep takes the audio; the row and the words stay", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi", "tchau")]);
    const old = await sent(deps);
    const fresh = await sent(deps);
    await age(old, 91);
    expect(await sweepExpiredVoice(deps, { pageSize: 1 })).toEqual({ swept: 1, failed: 0 });
    const clip = await clipOf(old);
    expect(clip.audioDeletedAt).not.toBeNull();
    const store = await deps.blobs.forConfig(f.org.id, clip.storageConfigId);
    expect(await store.get(clip.blobKey)).toBeNull();
    expect((await messageOf(old))?.body).toBe("oi");
    expect((await clipOf(fresh)).audioDeletedAt).toBeNull();
    expect(await sweepExpiredVoice(deps)).toEqual({ swept: 0, failed: 0 });
  });

  test("a deleted message's recording is heard by nobody, waits for Undo, and leaves storage when its words are erased", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    const clipId = await sent(deps);
    const message = await messageOf(clipId);
    if (!message) throw new Error("no message");
    const change = { db: f.db, pubsub: f.pubsub };
    await deleteMessage(change, f.owner.id, f.org.id, message.id);
    await expect(voiceClipAudio(deps, f.owner.id, f.org.id, clipId)).rejects.toMatchObject({ code: "not_found" });
    await restoreMessage(change, f.owner.id, f.org.id, message.id);
    expect(await voiceClipAudio(deps, f.owner.id, f.org.id, clipId)).not.toHaveProperty("expired");
    await deleteMessage(change, f.owner.id, f.org.id, message.id);
    await pruneMessageVersions({ db: f.db, blobs: deps.blobs }, new Date(Date.now() + 31 * DAY));
    const clip = await clipOf(clipId);
    expect(clip.audioDeletedAt).not.toBeNull();
    expect(await (await deps.blobs.forConfig(f.org.id, clip.storageConfigId)).get(clip.blobKey)).toBeNull();
  });

  test("goes through every page", async () => {
    f = await setup();
    const deps = voiceDeps([engine("a", "b", "c")]);
    const ids = [await sent(deps), await sent(deps), await sent(deps)];
    for (const id of ids) await age(id, 91);
    expect((await sweepExpiredVoice(deps, { pageSize: 2 })).swept).toBe(3);
  });

  test("a recording waiting for its words never expires", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    const { clipId } = await accept(deps);
    await age(clipId, 200);
    expect((await sweepExpiredVoice(deps)).swept).toBe(0);
    expect((await clipOf(clipId)).audioDeletedAt).toBeNull();
    expect(await voiceClipAudio(deps, f.owner.id, f.org.id, clipId)).not.toHaveProperty("expired");
  });

  test("retention 0 keeps everything", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")], { retentionDays: 0 });
    const clipId = await sent(deps);
    await age(clipId, 5000);
    expect((await sweepExpiredVoice(deps)).swept).toBe(0);
    expect(await voiceClipAudio(deps, f.owner.id, f.org.id, clipId)).not.toHaveProperty("expired");
  });

  test("playing answers expired once swept, and past its date before the sweep came", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi", "tchau")]);
    const swept = await sent(deps);
    await age(swept, 91);
    await sweepExpiredVoice(deps);
    expect(await voiceClipAudio(deps, f.owner.id, f.org.id, swept)).toEqual({ expired: true });
    const late = await sent(deps);
    await age(late, 91);
    expect(await voiceClipAudio(deps, f.owner.id, f.org.id, late)).toEqual({ expired: true });
  });

  test("a swept recording leaves what the workspace stores", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    const clipId = await sent(deps);
    expect((await storedBytes(f.db, f.org.id)).platformBytes).toBeGreaterThanOrEqual(4);
    const before = (await storedBytes(f.db, f.org.id)).platformBytes;
    await age(clipId, 91);
    await sweepExpiredVoice(deps);
    expect((await storedBytes(f.db, f.org.id)).platformBytes).toBe(before - 4);
  });

  test("a recording that can't be deleted stays for the next sweep", async () => {
    f = await setup();
    const deps = voiceDeps([engine("oi")]);
    const clipId = await sent(deps);
    await age(clipId, 91);
    const broken = createMemoryBlobStore();
    broken.delete = async () => {
      throw new Error("down");
    };
    const failing = { ...deps, blobs: { ...deps.blobs, forConfig: async () => broken } };
    expect(await sweepExpiredVoice(failing)).toEqual({ swept: 0, failed: 1 });
    expect((await clipOf(clipId)).audioDeletedAt).toBeNull();
    expect((await sweepExpiredVoice(deps)).swept).toBe(1);
  });
});

describe("the words stay out of what lists a message", () => {
  const meta = { voice: { clipId: "c1", durationMs: 4000, peaks: [] } };

  test("previews say what it is, with no text", () => {
    expect(previewMediaKind("segredo", meta)).toBe("voice");
    expect(previewMeta(meta)?.voice).toEqual({ durationMs: 4000 });
    expect(JSON.stringify(previewMeta(meta))).not.toContain("segredo");
    expect(readableBody("segredo", meta)).toBe("");
    expect(readableBody("segredo", {})).toBe("segredo");
    expect(replyExcerpt(readableBody("segredo", meta))).toBe("");
  });

  test("with typed text beside it, lists show that text and never the words, in apps that predate it too", () => {
    const typed = { voice: { ...meta.voice, text: "olha a tela" } };
    const body = "olha a tela\n\nsegredo";
    expect(readableBody(body, typed)).toBe("olha a tela");
    expect(previewMediaKind(body, typed)).toBeNull();
    // No `voice` in the preview's meta: an older app would name it a voice message and hide the text.
    expect(previewMeta(typed)).toBeNull();
    expect(replyExcerpt(readableBody(body, typed))).toBe("olha a tela");
  });

  test("push says a voice message was sent", () => {
    const out = renderPush("pt-BR", { kind: "dm", waiting: false, actorName: "Ada", media: "voice" });
    expect(out.body).toContain("mensagem de voz");
  });
});

describe("the owner's provider", () => {
  const settings = (fetch: typeof globalThis.fetch, envEngines: SpeechEngine[] = []) => {
    const keyWrapper = createLocalKeyWrapper(SECRET);
    return createSpeechSettings({ db: f.db, keyWrapper, keyWrappers: [keyWrapper], envEngines, fetch });
  };

  test("a refused key is never kept (401, 400 invalid_api_key, 400 refused, 503); only a 200 probe saves as ok", async () => {
    f = await setup();
    let answer: () => Response = () => new Response("no", { status: 401 });
    const fetch = (async () => answer()) as unknown as typeof globalThis.fetch;
    const speech = settings(fetch, [engine("oi")]);
    await speech.ready();

    // 401 unauthorized: rejected, nothing written to DB.
    await expect(speech.save({ provider: "elevenlabs", apiKey: "bad-key-401" }, f.owner.id)).rejects.toMatchObject({
      code: "speech_key_invalid",
    });
    expect((await speech.view()).state).toBe("off");
    expect(await f.db.select().from(schema.instanceSecrets)).toHaveLength(0);

    // HTTP 400 with ElevenLabs structured invalid_api_key: rejected, nothing written to DB.
    answer = () =>
      Response.json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, { status: 400 });
    await expect(speech.save({ provider: "elevenlabs", apiKey: "bad-key-400" }, f.owner.id)).rejects.toMatchObject({
      code: "speech_key_invalid",
    });
    expect((await speech.view()).state).toBe("off");
    expect(await f.db.select().from(schema.instanceSecrets)).toHaveLength(0);

    // HTTP 400 non-auth refusal on remote provider: no proof of valid key, must not save.
    answer = () => Response.json({ detail: { status: "invalid_audio", message: "bad audio" } }, { status: 400 });
    await expect(speech.save({ provider: "elevenlabs", apiKey: "unverified-400" }, f.owner.id)).rejects.toMatchObject({
      code: "speech_key_invalid",
    });
    expect((await speech.view()).state).toBe("off");
    expect(await f.db.select().from(schema.instanceSecrets)).toHaveLength(0);

    // HTTP 503 unavailable on remote provider: no proof of valid key, must not save.
    answer = () => new Response("service unavailable", { status: 503 });
    await expect(speech.save({ provider: "elevenlabs", apiKey: "unverified-503" }, f.owner.id)).rejects.toMatchObject({
      code: "speech_key_invalid",
    });
    expect((await speech.view()).state).toBe("off");
    expect(await f.db.select().from(schema.instanceSecrets)).toHaveLength(0);

    // HTTP 200 JSON without a string `text` field: invalid response, must not save.
    answer = () => Response.json({ ok: true });
    await expect(
      speech.save({ provider: "elevenlabs", apiKey: "unverified-200-no-text" }, f.owner.id),
    ).rejects.toMatchObject({
      code: "speech_key_invalid",
    });
    expect((await speech.view()).state).toBe("off");
    expect(await f.db.select().from(schema.instanceSecrets)).toHaveLength(0);

    // HTTP 200 JSON with non-string `text` field: invalid response, must not save.
    answer = () => Response.json({ text: null });
    await expect(
      speech.save({ provider: "elevenlabs", apiKey: "unverified-200-null-text" }, f.owner.id),
    ).rejects.toMatchObject({
      code: "speech_key_invalid",
    });
    expect((await speech.view()).state).toBe("off");
    expect(await f.db.select().from(schema.instanceSecrets)).toHaveLength(0);

    // HTTP 200 silence probe (`text: ""`): accepted and saved.
    answer = () => Response.json({ text: "" });
    const view = await speech.save({ provider: "elevenlabs", apiKey: "good-key-1234" }, f.owner.id);
    expect(view).toMatchObject({ provider: "elevenlabs", hint: "1234", state: "ok" });
    expect(JSON.stringify(view)).not.toContain("good-key");
    expect(await f.db.select().from(schema.instanceSecrets)).toHaveLength(1);
    expect(speech.chain().map((e) => e.id)).toEqual(["elevenlabs", "groq"]);
    expect((await speech.remove()).state).toBe("off");
    expect(speech.chain().map((e) => e.id)).toEqual(["groq"]);
  });
});

describe("what agents know of voice here", () => {
  test("a line while voice doesn't become text, naming who turns it on; nothing once it does", () => {
    expect(voiceStatusText({ state: "ready", owner: "Walter" })).toBe("");
    const none = voiceStatusText({ state: "none", owner: "Walter" });
    expect(none).toContain("nothing on this server turns voice into text yet");
    expect(none).toContain("Walter (who runs this server) turns it on in Settings › Workspace › Voice");
    expect(voiceStatusText({ state: "failed", owner: null })).toContain("Whoever runs this server");
    const installing = voiceStatusText({ state: "installing", owner: null });
    expect(installing).toContain("getting ready");
    // Recorded meanwhile, a note goes as audio (`VOICE_NO_ENGINE_BODY`): its words never come later.
    expect(installing).toContain("can't hear it");
    expect(installing).not.toContain("with their words");
  });
});
