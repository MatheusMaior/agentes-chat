import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createFakePushSender,
  createMemoryRateLimiter,
  createPhonePushSender,
  type KeyWrapper,
  type LiveActivityMessage,
  PushError,
  type PushMessage,
  type PushSender,
} from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { createLocalKeyWrapper, sha256 } from "../src/crypto";
import { ValidationError } from "../src/errors";
import {
  authenticateRelayInstance,
  PUSH_RELAY_LIMITS,
  type RelayInstance,
  RelayRateLimitError,
  registerRelayInstance,
  relayCloseLiveActivityChannel,
  relayLiveActivities,
  relayOpenLiveActivityChannel,
  relaySend,
} from "../src/push-relay";
import { relayCredentials } from "../src/push-relay-client";

const { pushRelayInstances, instancePush, liveActivityChannels } = schema;

let db: Database;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
});
afterEach(async () => {
  await close();
});

/** An Android phone's FCM token. */
const token = (n: number) => `phone-${String(n).padStart(4, "0")}:APA91b${"x".repeat(140)}`;

const msg = (n: number, extra: Partial<PushMessage> = {}): PushMessage => ({
  to: token(n),
  platform: "android",
  title: "Acme",
  body: "Dev asked for your approval",
  data: { orgId: "o", kind: "approval", notificationId: `n${n}` },
  ...extra,
});

/** An iPhone's APNs device token. */
const iphoneToken = (n: number) => String(n).padStart(64, "c");

const iphone = (n: number, extra: Partial<PushMessage> = {}): PushMessage => ({
  to: iphoneToken(n),
  platform: "ios",
  title: "Acme",
  body: "Dev asked for your approval",
  data: { orgId: "o", kind: "approval", notificationId: `n${n}` },
  ...extra,
});

async function registered() {
  const creds = await registerRelayInstance(db);
  const who = await authenticateRelayInstance(db, `Bearer ${creds.instanceId}.${creds.secret}`);
  if (typeof who === "string") throw new Error(who);
  return { creds, instance: who };
}

describe("relay registration and authentication", () => {
  test("registering stores only the secret's hash; the bearer authenticates", async () => {
    const { instanceId, secret } = await registerRelayInstance(db);
    const [row] = await db.select().from(pushRelayInstances).where(eq(pushRelayInstances.id, instanceId));
    expect(row?.secretHash).toBe(sha256(secret));
    expect(row?.secretHash).not.toContain(secret);
    expect(secret.length).toBeGreaterThanOrEqual(40);

    const who = await authenticateRelayInstance(db, `Bearer ${instanceId}.${secret}`);
    expect((who as RelayInstance).id).toBe(instanceId);
    // The token alone works too.
    expect(((await authenticateRelayInstance(db, `${instanceId}.${secret}`)) as RelayInstance).id).toBe(instanceId);
  });

  test("wrong secret, unknown id, junk and nothing are unauthorized; blocked is blocked", async () => {
    const { instanceId, secret } = await registerRelayInstance(db);
    expect(await authenticateRelayInstance(db, `Bearer ${instanceId}.${secret}x`)).toBe("unauthorized");
    expect(await authenticateRelayInstance(db, `Bearer ${Bun.randomUUIDv7()}.${secret}`)).toBe("unauthorized");
    expect(await authenticateRelayInstance(db, "Bearer not-a-uuid.secret")).toBe("unauthorized");
    expect(await authenticateRelayInstance(db, `Bearer ${instanceId}`)).toBe("unauthorized");
    expect(await authenticateRelayInstance(db, `Bearer ${instanceId}.`)).toBe("unauthorized");
    expect(await authenticateRelayInstance(db, undefined)).toBe("unauthorized");
    await db.update(pushRelayInstances).set({ blockedAt: new Date() }).where(eq(pushRelayInstances.id, instanceId));
    expect(await authenticateRelayInstance(db, `Bearer ${instanceId}.${secret}`)).toBe("blocked");
  });

  test("lastSeenAt moves at most once a minute", async () => {
    const { instanceId, secret } = await registerRelayInstance(db);
    const start = new Date(Date.now() + 5 * 60_000);
    const bearer = `Bearer ${instanceId}.${secret}`;
    const seen = async () =>
      (await db.select().from(pushRelayInstances).where(eq(pushRelayInstances.id, instanceId)))[0]?.lastSeenAt;
    await authenticateRelayInstance(db, bearer, start);
    expect((await seen())?.getTime()).toBe(start.getTime());
    await authenticateRelayInstance(db, bearer, new Date(start.getTime() + 30_000));
    expect((await seen())?.getTime()).toBe(start.getTime());
    const later = new Date(start.getTime() + 61_000);
    await authenticateRelayInstance(db, bearer, later);
    expect((await seen())?.getTime()).toBe(later.getTime());
  });
});

describe("relay sending", () => {
  test("forwards only the known fields, one result per message in order, and counts them", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender({ unregistered: [token(2)] });
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const extra = { ...msg(1, { priority: "high" }), sound: "loud", badge: 9 } as unknown as PushMessage;
    const results = await relaySend(deps, instance, [extra, msg(2), msg(3)]);
    expect(results).toEqual([
      { token: token(1), ok: true, unregistered: false },
      { token: token(2), ok: false, unregistered: true, error: "DeviceNotRegistered" },
      { token: token(3), ok: true, unregistered: false },
    ]);
    expect(sender.sent[0]).toEqual(msg(1, { priority: "high" }));
    const [row] = await db.select().from(pushRelayInstances).where(eq(pushRelayInstances.id, instance.id));
    expect(row?.sent).toBe(3);
  });

  test("an iPhone's message keeps its app, its environment, its buttons and how it rings and groups, nothing else", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const full = {
      ...iphone(1, { apns: { topic: "chat.agentes.app.preview", sandbox: true }, category: "device.join" }),
      badge: 9,
    } as unknown as PushMessage;
    const plain = { ...iphone(2), apns: { sandbox: false, extra: "x" } } as unknown as PushMessage;
    // An Android message's `apns` and `category` are dropped: Firebase gets neither.
    const android = msg(3, { apns: { topic: "chat.agentes.app" }, category: "device.join" });
    // How it presents and groups on the iPhone (ADR 0071, addendum of 2026-12-07); Android takes none of it.
    const grouped = iphone(5, { quiet: true, thread: "c:channel-1", collapseId: "reply:channel-1" });
    const androidGrouped = msg(6, { quiet: true, thread: "c:channel-1", collapseId: "n6" });
    const results = await relaySend(deps, instance, [full, plain, iphone(4), android, grouped, androidGrouped]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, true, true]);
    expect(sender.sent).toEqual([
      iphone(1, { apns: { topic: "chat.agentes.app.preview", sandbox: true }, category: "device.join" }),
      iphone(2, { apns: {} }),
      iphone(4),
      msg(3),
      grouped,
      msg(6),
    ]);
  });

  test("a call that rings stays one on Android; an iPhone's ring is its category, not the flag", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const results = await relaySend(deps, instance, [msg(1, { ring: true }), iphone(2, { ring: true }), msg(3)]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(sender.sent).toEqual([msg(1, { ring: true }), iphone(2), msg(3)]);
    await expect(
      relaySend(deps, instance, [msg(4, { ring: "yes" } as unknown as Partial<PushMessage>)]),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  test("how long a message is kept goes on to both phones, a day at most; one from an older server says nothing", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    await relaySend(deps, instance, [msg(1, { ring: true, ttlSeconds: 45 }), iphone(2, { ttlSeconds: 40 }), msg(3)]);
    expect(sender.sent).toEqual([msg(1, { ring: true, ttlSeconds: 45 }), iphone(2, { ttlSeconds: 40 }), msg(3)]);
    // The end of a ring shows nothing: all it says is in its data.
    const over = msg(5, { title: "", body: "", data: { kind: "call_ring_over", ringId: "r1" }, ttlSeconds: 1 });
    await relaySend(deps, instance, [over]);
    expect(sender.sent.at(-1)).toEqual(over);
    for (const ttlSeconds of [0, 1.5, 86_401, "45" as unknown as number]) {
      await expect(relaySend(deps, instance, [msg(4, { ttlSeconds })])).rejects.toMatchObject({
        code: "invalid_request",
      });
    }
  });

  test("who a push is from goes on to both phones; one that doesn't check out or doesn't fit is dropped, never the push", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const from = { id: "agent-1", kind: "agent" as const, name: "Dev", line: "Pediu sua aprovação" };
    const person = { id: "user-1", kind: "person" as const, name: "Ana", photo: "https://photos.example.com/ana.png" };
    const odd = { ...from, kind: "bot", extra: "x" } as unknown as PushMessage["from"];
    const local = { ...person, photo: "http://photos.example.com/ana.png" };
    // A message 20 bytes short of the whole: too little left for who it is from.
    const body = "é".repeat(PUSH_RELAY_LIMITS.body);
    const used = Buffer.byteLength(`Acme${body}`) + Buffer.byteLength(JSON.stringify({ ...msg(5).data, pad: "" }));
    const data = { ...msg(5).data, pad: "x".repeat(PUSH_RELAY_LIMITS.totalBytes - used - 20) };
    const full = msg(5, { body, data, from });
    const results = await relaySend(deps, instance, [
      msg(1, { from }),
      iphone(2, { from: person }),
      msg(3, { from: odd }),
      iphone(4, { from: local }),
      full,
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, true]);
    const sent = new Map(sender.sent.map((m) => [m.to, m]));
    expect(sent.get(token(1))?.from).toEqual(from);
    expect(sent.get(iphoneToken(2))?.from).toEqual(person);
    expect(sent.get(token(3))).toEqual(msg(3));
    expect(sent.get(iphoneToken(4))).toEqual(iphone(4));
    expect(sent.get(token(5))).not.toHaveProperty("from");
    expect(sent.get(token(5))?.data).toEqual(data);
  });

  test("the workspace's name goes on to both phones; one that doesn't check out is dropped, never the push", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const odd = msg(3, { workspace: { name: "Acme" } as unknown as string });
    const results = await relaySend(deps, instance, [
      msg(1, { workspace: "Acme" }),
      iphone(2, { workspace: "Acme" }),
      odd,
      msg(4, { workspace: "x".repeat(200) }),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true]);
    const sent = new Map(sender.sent.map((m) => [m.to, m]));
    expect(sent.get(token(1))?.workspace).toBe("Acme");
    expect(sent.get(iphoneToken(2))?.workspace).toBe("Acme");
    expect(sent.get(token(3))).toEqual(msg(3));
    expect(sent.get(token(4))).toEqual(msg(4));
  });

  test("a platform the relay sends nothing to comes back skipped", async () => {
    const { instance } = await registered();
    const sender = createPhonePushSender({ android: createFakePushSender(), ios: null });
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const results = await relaySend(deps, instance, [msg(1), iphone(2)]);
    expect(results[0]).toEqual({ token: token(1), ok: true, unregistered: false });
    expect(results[1]).toMatchObject({ token: iphoneToken(2), ok: false, unregistered: false, skipped: true });
  });

  test("a malformed message refuses the whole request", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const bad: unknown[] = [
      msg(1, { to: "not-a-token" }),
      msg(1, { to: "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]" }),
      // An FCM token isn't an iPhone's.
      msg(1, { platform: "ios" }),
      iphone(1, { to: "0".repeat(63) }),
      iphone(1, { apns: { topic: "not a bundle id" } }),
      iphone(1, { apns: { topic: 7 as never } }),
      iphone(1, { apns: { sandbox: "yes" as never } }),
      iphone(1, { apns: "chat.agentes.app" as never }),
      iphone(1, { category: "has spaces" }),
      iphone(1, { category: "x".repeat(65) }),
      iphone(1, { quiet: "yes" as never }),
      iphone(1, { thread: "has spaces" }),
      iphone(1, { collapseId: "x".repeat(65) }),
      msg(1, { platform: "web" as never }),
      msg(1, { title: "x".repeat(PUSH_RELAY_LIMITS.title + 1) }),
      msg(1, { body: "x".repeat(PUSH_RELAY_LIMITS.body + 1) }),
      msg(1, { title: 42 as never }),
      msg(1, { body: undefined as never }),
      msg(1, { data: { blob: "x".repeat(PUSH_RELAY_LIMITS.dataBytes) } }),
      // Each within its own limit, too much together for FCM (Japanese text is 3 bytes a character).
      msg(1, { body: "あ".repeat(PUSH_RELAY_LIMITS.body), data: { blob: "x".repeat(1500) } }),
      msg(1, { priority: "urgent" as never }),
      { ...msg(1), data: [1, 2] },
      "text",
      null,
    ];
    for (const m of bad) {
      await expect(relaySend(deps, instance, [msg(0), m])).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(relaySend(deps, instance, [])).rejects.toBeInstanceOf(ValidationError);
    const tooMany = Array.from({ length: PUSH_RELAY_LIMITS.batch + 1 }, (_, i) => msg(i));
    await expect(relaySend(deps, instance, tooMany)).rejects.toBeInstanceOf(ValidationError);
    expect(sender.sent).toHaveLength(0);
  });

  test("a phone over its hourly share gets rate_limited while the others go", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const rateLimiter = createMemoryRateLimiter();
    // Other installations already filled this phone's share.
    for (let i = 0; i < PUSH_RELAY_LIMITS.perToken.limit; i++) {
      await rateLimiter.consume(`push-relay:t:${token(7)}`, PUSH_RELAY_LIMITS.perToken);
    }
    const results = await relaySend({ db, sender, rateLimiter }, instance, [msg(6), msg(7), msg(8)]);
    expect(results.map((r) => [r.token, r.ok, r.unregistered, r.error ?? null])).toEqual([
      [token(6), true, false, null],
      [token(7), false, false, "rate_limited"],
      [token(8), true, false, null],
    ]);
    expect(sender.sent.map((m) => m.to)).toEqual([token(6), token(8)]);
    const [row] = await db.select().from(pushRelayInstances).where(eq(pushRelayInstances.id, instance.id));
    expect(row?.sent).toBe(2);
  });

  test("an installation over its hourly share is refused as a whole", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const rateLimiter = createMemoryRateLimiter();
    for (let i = 0; i < PUSH_RELAY_LIMITS.perInstance.limit - 1; i++) {
      await rateLimiter.consume(`push-relay:i:${instance.id}`, PUSH_RELAY_LIMITS.perInstance);
    }
    const error = await relaySend({ db, sender, rateLimiter }, instance, [msg(1), msg(2)]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RelayRateLimitError);
    expect((error as RelayRateLimitError).resetAt).toBeInstanceOf(Date);
    expect(sender.sent).toHaveLength(0);
  });

  test("per-message failures pass through with whether to retry", async () => {
    const { instance } = await registered();
    const sender: PushSender = {
      id: "fcm",
      send: async (messages) =>
        messages.map((m, i) => ({ token: m.to, ok: false, unregistered: false, retryable: i === 0, error: "e" })),
    };
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    expect(await relaySend(deps, instance, [msg(1), msg(2)])).toEqual([
      { token: token(1), ok: false, unregistered: false, retryable: true, error: "e" },
      { token: token(2), ok: false, unregistered: false, retryable: false, error: "e" },
    ]);
  });

  test("a sender that throws passes its PushError on and counts nothing", async () => {
    const { instance } = await registered();
    const sender: PushSender = {
      id: "down",
      send: async () => {
        throw new PushError("push refused the request (503)", true, 503);
      },
    };
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const error = await relaySend(deps, instance, [msg(1)]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PushError);
    expect((error as PushError).retryable).toBe(true);
    const [row] = await db.select().from(pushRelayInstances).where(eq(pushRelayInstances.id, instance.id));
    expect(row?.sent).toBe(0);
  });
});

/** A Live Activity's push token (ADR 0210). */
const activityToken = (n: number) => String(n).padStart(160, "d");

const activity = (n: number, extra: Partial<LiveActivityMessage> = {}): LiveActivityMessage => ({
  to: activityToken(n),
  event: "update",
  contentState: { name: "AgentsActivity", props: '{"v":1,"tone":"working"}' },
  timestamp: 1_800_000_000,
  staleDate: 1_800_001_800,
  priority: 5,
  apns: { topic: "chat.agentes.app", sandbox: true },
  ...extra,
});

describe("relay sending, Live Activities (ADR 0210)", () => {
  test("forwards only the fields Apple gets, in order, counted with the installation's messages", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender({ unregistered: [activityToken(2)] });
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const start = activity(1, {
      event: "start",
      alert: { title: "Iris", body: "Programando" },
      attributesType: "LiveActivityAttributes",
      attributes: { url: "agenteschat://island?org=o&channel=c" },
      inputPushToken: true,
      priority: 10,
    });
    const extra = { ...start, sound: "loud", contentState: { ...start.contentState, x: 1 } } as unknown;
    const results = await relayLiveActivities(deps, instance, [extra, activity(2)]);
    expect(results).toEqual([
      { token: activityToken(1), ok: true, unregistered: false },
      { token: activityToken(2), ok: false, unregistered: true, error: "DeviceNotRegistered" },
    ]);
    expect(sender.liveActivities).toEqual([start]);
    expect(sender.sent).toEqual([]);
    const [row] = await db.select().from(pushRelayInstances).where(eq(pushRelayInstances.id, instance.id));
    expect(row?.sent).toBe(2);
  });

  test("a malformed one refuses the whole request", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const bad: unknown[] = [
      activity(1, { to: "not-a-token" }),
      activity(1, { to: "0".repeat(63) }),
      activity(1, { event: "pause" as never }),
      activity(1, { contentState: { name: "has spaces", props: "{}" } }),
      activity(1, { contentState: { name: "AgentsActivity", props: { v: 1 } as never } }),
      activity(1, { contentState: null as never }),
      activity(1, { timestamp: 1.5 }),
      activity(1, { staleDate: -1 }),
      activity(1, { dismissalDate: "soon" as never }),
      activity(1, { priority: 7 as never }),
      activity(1, { alert: { title: "x".repeat(PUSH_RELAY_LIMITS.title + 1), body: "" } }),
      activity(1, { alert: { title: "Iris" } as never }),
      activity(1, { attributesType: "Live Activity" }),
      activity(1, { attributes: [1] as never }),
      activity(1, { attributes: { blob: "x".repeat(PUSH_RELAY_LIMITS.attributesBytes) } }),
      activity(1, { inputPushToken: 1 as never }),
      activity(1, { apns: { topic: "not a bundle id" } }),
      activity(1, { contentState: { name: "AgentsActivity", props: "x".repeat(PUSH_RELAY_LIMITS.activityBytes) } }),
      "text",
      null,
    ];
    for (const m of bad) {
      await expect(relayLiveActivities(deps, instance, [activity(0), m])).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(relayLiveActivities(deps, instance, [])).rejects.toBeInstanceOf(ValidationError);
    expect(sender.liveActivities).toHaveLength(0);
  });

  test("one activity over its hourly share gets rate_limited; a relay with no APNs key answers skipped", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const rateLimiter = createMemoryRateLimiter();
    for (let i = 0; i < PUSH_RELAY_LIMITS.perActivityToken.limit; i++) {
      await rateLimiter.consume(`push-relay:la:${activityToken(7)}`, PUSH_RELAY_LIMITS.perActivityToken);
    }
    const results = await relayLiveActivities({ db, sender, rateLimiter }, instance, [activity(6), activity(7)]);
    expect(results.map((r) => [r.token, r.ok, r.error ?? null])).toEqual([
      [activityToken(6), true, null],
      [activityToken(7), false, "rate_limited"],
    ]);

    const noKey = createPhonePushSender({ android: createFakePushSender(), ios: null });
    const skipped = await relayLiveActivities({ db, sender: noKey, rateLimiter: createMemoryRateLimiter() }, instance, [
      activity(8),
    ]);
    expect(skipped[0]).toMatchObject({ token: activityToken(8), ok: false, unregistered: false, skipped: true });
  });
});

describe("relay broadcast channels, Live Activities (ADR 0210 addendum of 2026-12-01)", () => {
  const APP = { apns: { topic: "chat.agentes.app", sandbox: true } };

  test("opened at Apple for one installation, which alone may broadcast to, start on and close it", async () => {
    const { instance } = await registered();
    const { instance: other } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const now = new Date("2026-12-01T12:00:00Z");

    const opened = await relayOpenLiveActivityChannel(deps, instance, APP, now);
    expect(opened).toEqual({ ok: true, channel: btoa("channel-1") });
    const channel = btoa("channel-1");
    expect(await db.select().from(liveActivityChannels)).toMatchObject([
      {
        id: channel,
        appId: "chat.agentes.app",
        apnsSandbox: true,
        relayInstanceId: instance.id,
        closeAt: new Date(now.getTime() + 12 * 3600_000),
      },
    ]);

    // Its own: a start listening on it and broadcasts go to Apple; another's channel is answered gone, never sent.
    const start = activity(1, {
      event: "start",
      alert: { title: "Iris", body: "Programando" },
      attributesType: "LiveActivityAttributes",
      attributes: { url: "agenteschat://island?org=o&channel=c" },
      inputPushChannel: channel,
      priority: 10,
    });
    const broadcast = activity(0, { to: channel, channel: true });
    expect(await relayLiveActivities(deps, instance, [start, broadcast])).toEqual([
      { token: activityToken(1), ok: true, unregistered: false },
      { token: channel, ok: true, unregistered: false },
    ]);
    expect(sender.liveActivities).toEqual([start, broadcast]);
    expect(await relayLiveActivities(deps, other, [broadcast, start])).toEqual([
      { token: channel, ok: false, unregistered: true, error: "not a channel of this installation" },
      {
        token: activityToken(1),
        ok: false,
        unregistered: false,
        retryable: false,
        error: "not a channel of this installation",
      },
    ]);
    expect(sender.liveActivities).toHaveLength(2);

    // Closing: another installation's attempt is answered gone and leaves it open; its own closes it at Apple.
    expect(await relayCloseLiveActivityChannel(deps, other, { channel }, now)).toMatchObject({ unregistered: true });
    expect(sender.closed).toEqual([]);
    expect(await relayCloseLiveActivityChannel(deps, instance, { channel, ...APP }, now)).toEqual({
      token: channel,
      ok: true,
      unregistered: false,
    });
    expect(sender.closed).toEqual([channel]);
    expect(await db.select().from(liveActivityChannels)).toEqual([]);
    expect(await relayLiveActivities(deps, instance, [broadcast])).toMatchObject([{ unregistered: true }]);
  });

  test("malformed ones refuse the request; a broadcast never starts; a start listens on a channel or a token", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const deps = { db, sender, rateLimiter: createMemoryRateLimiter() };
    const channel = btoa("channel-1");
    const bad: unknown[] = [
      activity(1, { to: channel }),
      activity(1, { to: "not a channel!", channel: true }),
      activity(1, { to: channel, channel: true, event: "start" }),
      activity(1, { channel: "yes" as never }),
      activity(1, { inputPushChannel: channel }),
      activity(1, { event: "start", inputPushChannel: "not base64!" }),
      activity(1, { event: "start", inputPushChannel: channel, inputPushToken: true }),
    ];
    for (const m of bad) {
      await expect(relayLiveActivities(deps, instance, [m])).rejects.toBeInstanceOf(ValidationError);
    }
    const otherApp = relayOpenLiveActivityChannel(deps, instance, { apns: { topic: "not a bundle id" } });
    await expect(otherApp).rejects.toBeInstanceOf(ValidationError);
    const notAChannel = relayCloseLiveActivityChannel(deps, instance, { channel: "x" });
    await expect(notAChannel).rejects.toBeInstanceOf(ValidationError);
    expect(sender.liveActivities).toEqual([]);
  });

  test("within the installation's hourly opens and channels open at once; Apple's refusal comes back as is", async () => {
    const { instance } = await registered();
    const sender = createFakePushSender();
    const rateLimiter = createMemoryRateLimiter();
    const deps = { db, sender, rateLimiter };
    const now = new Date();
    await db.insert(liveActivityChannels).values(
      Array.from({ length: PUSH_RELAY_LIMITS.openChannels }, (_, i) => ({
        id: btoa(`held-${i}-channel`),
        relayInstanceId: instance.id,
        closeAt: new Date(now.getTime() + 3600_000),
      })),
    );
    const full = relayOpenLiveActivityChannel(deps, instance, APP);
    await expect(full).rejects.toBeInstanceOf(RelayRateLimitError);
    await db.delete(liveActivityChannels);

    sender.refuseChannels = { retryable: false, error: "APNs answered 403 to a new channel" };
    expect(await relayOpenLiveActivityChannel(deps, instance, APP)).toEqual({
      ok: false,
      retryable: false,
      error: "APNs answered 403 to a new channel",
    });
    expect(await db.select().from(liveActivityChannels)).toEqual([]);

    for (let i = 2; i < PUSH_RELAY_LIMITS.channelOpens.limit; i++) {
      await rateLimiter.consume(`push-relay:ch:${instance.id}`, PUSH_RELAY_LIMITS.channelOpens);
    }
    const tooMany = relayOpenLiveActivityChannel(deps, instance, APP);
    await expect(tooMany).rejects.toBeInstanceOf(RelayRateLimitError);
  });
});

describe("relay credentials", () => {
  const SECRET = "test-secret-".padEnd(48, "x");
  const URL_A = "https://relay.example/api/push-relay/v1";
  const URL_B = "https://other-relay.example/api/push-relay/v1";
  const wrappers = () => [createLocalKeyWrapper(SECRET)];

  test("saved credentials come back, the secret sealed at rest; the Web Push keys stay", async () => {
    await db.insert(instancePush).values({ id: 1, vapidPublicKey: "pub", vapidPrivateKey: "priv" });
    const creds = relayCredentials(db, wrappers, URL_A);
    expect(await creds.get()).toBeNull();
    await creds.save({ instanceId: "inst-1", secret: "s3cret-value" });
    expect(await creds.get()).toEqual({ instanceId: "inst-1", secret: "s3cret-value" });
    const [row] = await db.select().from(instancePush).where(eq(instancePush.id, 1));
    expect(row?.relayUrl).toBe(URL_A);
    expect(row?.relaySecret).not.toContain("s3cret-value");
    expect(row?.vapidPrivateKey).toBe("priv");

    await creds.clear();
    expect(await creds.get()).toBeNull();
    const [cleared] = await db.select().from(instancePush).where(eq(instancePush.id, 1));
    expect(cleared?.vapidPublicKey).toBe("pub");
  });

  test("another relay or a changed AGENTES_SECRET reads as none, so the server registers again", async () => {
    await relayCredentials(db, wrappers, URL_A).save({ instanceId: "inst-1", secret: "s" });
    expect(await relayCredentials(db, wrappers, URL_B).get()).toBeNull();
    const rotated = () => [createLocalKeyWrapper("another-secret-".padEnd(48, "y"))];
    expect(await relayCredentials(db, rotated, URL_A).get()).toBeNull();
  });

  test("a key service that doesn't answer is an error to retry, not a reason to register again", async () => {
    await relayCredentials(db, wrappers, URL_A).save({ instanceId: "inst-1", secret: "s" });
    const local = createLocalKeyWrapper(SECRET);
    const down = (): KeyWrapper[] => [
      {
        id: local.id,
        wrap: local.wrap,
        unwrap: async () => {
          throw new Error("timed out");
        },
      },
    ];
    await expect(relayCredentials(db, down, URL_A).get()).rejects.toThrow("timed out");
  });

  test("saving and clearing leave the date of the Web Push pair alone", async () => {
    const made = new Date(Date.now() - 60_000);
    await db.insert(instancePush).values({ id: 1, vapidPublicKey: "pub", vapidPrivateKey: "priv", updatedAt: made });
    const creds = relayCredentials(db, wrappers, URL_A);
    await creds.save({ instanceId: "inst-1", secret: "s" });
    await creds.clear();
    const [row] = await db.select().from(instancePush).where(eq(instancePush.id, 1));
    expect(row?.updatedAt.getTime()).toBe(made.getTime());
  });
});
