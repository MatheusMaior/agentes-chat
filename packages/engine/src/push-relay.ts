import {
  APNS_ACTIVITY_TOKEN,
  APNS_CHANNEL_ID,
  APNS_GROUP_ID,
  type LiveActivityChannelResult,
  type LiveActivityMessage,
  type PushMessage,
  type PushResult,
  type PushSender,
  pushFromOf,
  pushWorkspaceOf,
  type RateLimiter,
} from "@agenteschat/adapters";
import { type Database, eq, schema, sql } from "@agenteschat/db";
import { randomToken, safeEqual, sha256 } from "./crypto";
import { ValidationError } from "./errors";
import {
  closeLiveActivityChannel,
  openLiveActivityChannel,
  relayChannelCount,
  relayChannelsOf,
} from "./live-activity-channels";
import { APNS_CATEGORY, APNS_PUSH_TOKEN, apnsAppIdValid, FCM_PUSH_TOKEN } from "./push";

const { pushRelayInstances } = schema;

/**
 * The push relay's side (ADR 0152, ADR 0178), on the server that holds the phone app's Firebase service
 * account and APNs key (`PUSH_RELAY_SERVE`). Self-hosted installations register on their own (no account)
 * and send their phone pushes here; the relay checks and limits them and passes them to Firebase Cloud
 * Messaging (Android) and to Apple's APNs (iPhone). Message text is never stored or logged: only counts.
 */

export const PUSH_RELAY_LIMITS = {
  /** Messages per request. */
  batch: 100,
  /** Characters; the server's own pushes keep well under (80 and 180). */
  title: 200,
  body: 1000,
  /** `data` as JSON, in bytes. */
  dataBytes: 2048,
  /** Title, text and data together, in bytes: FCM and APNs take 4 KB for the whole message, their own fields included. */
  totalBytes: 3584,
  /** How long a message may be kept for a phone that is away: a day, as one that doesn't say is. */
  ttlSeconds: 86_400,
  /** Messages per installation per hour. */
  perInstance: { limit: 3000, windowMs: 3600_000 },
  /** Messages to one phone per hour, from every installation together. */
  perToken: { limit: 120, windowMs: 3600_000 },
  /**
   * Live Activity pushes (ADR 0210) to one activity or app token per hour: a server sends at most one every few
   * seconds while its person's agents work, and Apple keeps its own budget on top.
   */
  perActivityToken: { limit: 720, windowMs: 3600_000 },
  /** A Live Activity push as JSON, in bytes: APNs takes 4 KB for the whole payload, its own fields included. */
  activityBytes: 3584,
  /** Its content's layout name and attributes' type: identifiers. */
  activityName: 64,
  /** Its attributes as JSON, in bytes. */
  attributesBytes: 1024,
  /**
   * Broadcast channels an installation opens per hour, and holds open at once (ADR 0210 addendum of 2026-12-01): one
   * per activity, closed after its end, and Apple keeps 10,000 for the app across every installation.
   */
  channelOpens: { limit: 600, windowMs: 3600_000 },
  openChannels: 300,
} as const;

/** `lastSeenAt` moves at most this often (one write a minute, not one per request). */
const SEEN_EVERY_MS = 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RelayInstance = typeof pushRelayInstances.$inferSelect;

export interface RelayDeps {
  db: Database;
  /** The relay's own sender: Firebase with the Android app's service account, APNs with the iPhone app's key. */
  sender: PushSender;
  rateLimiter: RateLimiter;
}

/** The installation sent more than its hourly share: the route answers 429. */
export class RelayRateLimitError extends Error {
  constructor(readonly resetAt: Date) {
    super("Too many push messages from this installation; try again later");
    this.name = "RelayRateLimitError";
  }
}

/** A new installation: its id and a secret shown only now (the relay keeps its SHA-256). */
export async function registerRelayInstance(db: Database): Promise<{ instanceId: string; secret: string }> {
  const secret = randomToken(32);
  const [row] = await db
    .insert(pushRelayInstances)
    .values({ secretHash: sha256(secret) })
    .returning({ id: pushRelayInstances.id });
  if (!row) throw new Error("push relay instance was not created");
  return { instanceId: row.id, secret };
}

/**
 * Who is calling, from `Authorization: Bearer <instanceId>.<secret>` (the header's value or just the
 * token). Unknown id or wrong secret: `unauthorized` (the client registers again). Blocked by the
 * relay's operator: `blocked`.
 */
export async function authenticateRelayInstance(
  db: Database,
  bearer: string | null | undefined,
  now = new Date(),
): Promise<RelayInstance | "unauthorized" | "blocked"> {
  const token = (bearer ?? "").replace(/^Bearer\s+/i, "").trim();
  const dot = token.indexOf(".");
  if (dot <= 0) return "unauthorized";
  const id = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(id) || !secret || secret.length > 200) return "unauthorized";
  const [row] = await db.select().from(pushRelayInstances).where(eq(pushRelayInstances.id, id)).limit(1);
  // Hash either way, so a wrong id and a wrong secret take the same work.
  const hash = sha256(secret);
  if (!row || !safeEqual(hash, row.secretHash)) return "unauthorized";
  if (row.blockedAt) return "blocked";
  if (now.getTime() - row.lastSeenAt.getTime() >= SEEN_EVERY_MS) {
    await db.update(pushRelayInstances).set({ lastSeenAt: now }).where(eq(pushRelayInstances.id, row.id));
    row.lastSeenAt = now;
  }
  return row;
}

/**
 * An iPhone message's app and environment (ADR 0178). The relay's APNs sender refuses an app that isn't one
 * of its own (`APNS_APP_IDS`), so here only the shape is checked.
 */
function relayApns(input: unknown, bad: (why: string) => Error): PushMessage["apns"] {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("apns must be an object");
  const { topic, sandbox } = input as Record<string, unknown>;
  if (topic !== undefined && (typeof topic !== "string" || !apnsAppIdValid(topic))) {
    throw bad("apns.topic must be the app's bundle id");
  }
  if (sandbox !== undefined && typeof sandbox !== "boolean") throw bad("apns.sandbox must be true or false");
  return { ...(topic ? { topic } : {}), ...(sandbox ? { sandbox: true } : {}) };
}

/** Checks one message from an installation and keeps only the fields Firebase or Apple get. */
function relayMessage(input: unknown, index: number): PushMessage {
  const bad = (why: string) => new ValidationError(`messages.${index}: ${why}`, "invalid_request", { index });
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("must be an object");
  const m = input as Record<string, unknown>;
  if (m.platform !== "android" && m.platform !== "ios") throw bad("platform must be android or ios");
  const ios = m.platform === "ios";
  if (typeof m.to !== "string" || !(ios ? APNS_PUSH_TOKEN : FCM_PUSH_TOKEN).test(m.to)) {
    throw bad(ios ? "to must be an APNs device token" : "to must be an FCM registration token");
  }
  const title = m.title;
  if (typeof title !== "string" || title.length > PUSH_RELAY_LIMITS.title) {
    throw bad(`title must be text up to ${PUSH_RELAY_LIMITS.title} characters`);
  }
  const body = m.body;
  if (typeof body !== "string" || body.length > PUSH_RELAY_LIMITS.body) {
    throw bad(`body must be text up to ${PUSH_RELAY_LIMITS.body} characters`);
  }
  const data = m.data ?? {};
  if (typeof data !== "object" || Array.isArray(data) || data === null) throw bad("data must be an object");
  const dataBytes = Buffer.byteLength(JSON.stringify(data));
  if (dataBytes > PUSH_RELAY_LIMITS.dataBytes) {
    throw bad(`data must be at most ${PUSH_RELAY_LIMITS.dataBytes} bytes as JSON`);
  }
  if (Buffer.byteLength(title) + Buffer.byteLength(body) + dataBytes > PUSH_RELAY_LIMITS.totalBytes) {
    throw bad(`title, body and data must be at most ${PUSH_RELAY_LIMITS.totalBytes} bytes together`);
  }
  if (m.priority !== undefined && m.priority !== "default" && m.priority !== "high") {
    throw bad("priority must be default or high");
  }
  if (m.ring !== undefined && typeof m.ring !== "boolean") throw bad("ring must be true or false");
  const ttl = m.ttlSeconds;
  if (
    ttl !== undefined &&
    !(Number.isInteger(ttl) && Number(ttl) >= 1 && Number(ttl) <= PUSH_RELAY_LIMITS.ttlSeconds)
  ) {
    throw bad(`ttlSeconds must be a whole number from 1 to ${PUSH_RELAY_LIMITS.ttlSeconds}`);
  }
  // Who it is from (ADR 0071, addendum of 2026-12-10): a face is never worth the push, so one that doesn't check out or
  // doesn't fit in what is left of the message is dropped, and the push goes with the app's icon.
  // The workspace's name (its addendum of 2026-12-23) is kept or dropped the same way, before the face.
  const text = Buffer.byteLength(title) + Buffer.byteLength(body) + dataBytes;
  const named = pushWorkspaceOf(m.workspace);
  const workspace = named && text + Buffer.byteLength(named) <= PUSH_RELAY_LIMITS.totalBytes ? named : null;
  const from = m.from === undefined ? null : pushFromOf(m.from);
  const fits =
    from !== null &&
    text + Buffer.byteLength(workspace ?? "") + Buffer.byteLength(JSON.stringify(from)) <= PUSH_RELAY_LIMITS.totalBytes;
  const message: PushMessage = {
    to: m.to,
    platform: ios ? "ios" : "android",
    title,
    body,
    data: data as Record<string, unknown>,
    ...(m.priority ? { priority: m.priority as "default" | "high" } : {}),
    ...(ttl ? { ttlSeconds: Number(ttl) } : {}),
    ...(from && fits ? { from } : {}),
    ...(workspace ? { workspace } : {}),
  };
  // A call that rings goes on Android's calls channel (ADR 0298); an iPhone's ring is its category's buttons.
  if (!ios) return m.ring === true ? { ...message, ring: true } : message;
  const apns = relayApns(m.apns, bad);
  if (m.category !== undefined && (typeof m.category !== "string" || !APNS_CATEGORY.test(m.category))) {
    throw bad("category must be a notification category's id");
  }
  // How it presents and groups (ADR 0071, addendum of 2026-12-07).
  if (m.quiet !== undefined && typeof m.quiet !== "boolean") throw bad("quiet must be true or false");
  for (const key of ["thread", "collapseId"] as const) {
    if (m[key] !== undefined && (typeof m[key] !== "string" || !APNS_GROUP_ID.test(m[key] as string))) {
      throw bad(`${key} must be an id of up to 64 letters, digits and :._-`);
    }
  }
  return {
    ...message,
    ...(apns ? { apns } : {}),
    ...(m.category ? { category: m.category } : {}),
    ...(m.quiet ? { quiet: true } : {}),
    ...(m.thread ? { thread: m.thread as string } : {}),
    ...(m.collapseId ? { collapseId: m.collapseId as string } : {}),
  };
}

const LIVE_EVENTS = new Set(["start", "update", "end"]);
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const unixSeconds = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e11;

/**
 * Checks one Live Activity push from an installation (ADR 0210) and keeps only the fields Apple gets. A broadcast
 * (`channel`) goes to a channel's id and only updates or ends; a start names the channel it listens on, or asks for a
 * token of its own, not both. Whose channels they are is checked by `relayLiveActivities`.
 */
function relayActivity(input: unknown, index: number): LiveActivityMessage {
  const bad = (why: string) => new ValidationError(`activities.${index}: ${why}`, "invalid_request", { index });
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("must be an object");
  const m = input as Record<string, unknown>;
  if (m.channel !== undefined && typeof m.channel !== "boolean") throw bad("channel must be true or false");
  const channel = m.channel === true;
  if (typeof m.to !== "string" || !(channel ? APNS_CHANNEL_ID : APNS_ACTIVITY_TOKEN).test(m.to)) {
    throw bad(channel ? "to must be an APNs channel id" : "to must be an APNs activity token");
  }
  if (typeof m.event !== "string" || !LIVE_EVENTS.has(m.event)) throw bad("event must be start, update or end");
  if (channel && m.event === "start") throw bad("a broadcast can't start an activity");
  const state = m.contentState as Record<string, unknown> | undefined;
  if (!state || typeof state !== "object" || Array.isArray(state)) throw bad("contentState must be an object");
  const { name, props } = state;
  if (typeof name !== "string" || name.length > PUSH_RELAY_LIMITS.activityName || !IDENTIFIER.test(name)) {
    throw bad("contentState.name must be the layout's name");
  }
  if (typeof props !== "string") throw bad("contentState.props must be a JSON string");
  if (!unixSeconds(m.timestamp)) throw bad("timestamp must be Unix seconds");
  for (const key of ["staleDate", "dismissalDate"] as const) {
    if (m[key] !== undefined && !unixSeconds(m[key])) throw bad(`${key} must be Unix seconds`);
  }
  if (m.priority !== 5 && m.priority !== 10) throw bad("priority must be 5 or 10");
  let alert: LiveActivityMessage["alert"];
  if (m.alert !== undefined) {
    const a = m.alert as Record<string, unknown> | null;
    if (!a || typeof a !== "object" || typeof a.title !== "string" || typeof a.body !== "string") {
      throw bad("alert must have a title and a body");
    }
    if (a.title.length > PUSH_RELAY_LIMITS.title || a.body.length > PUSH_RELAY_LIMITS.body) {
      throw bad(`alert must be up to ${PUSH_RELAY_LIMITS.title} and ${PUSH_RELAY_LIMITS.body} characters`);
    }
    alert = { title: a.title, body: a.body };
  }
  const type = m.attributesType;
  if (
    type !== undefined &&
    (typeof type !== "string" || type.length > PUSH_RELAY_LIMITS.activityName || !IDENTIFIER.test(type))
  ) {
    throw bad("attributesType must be the attributes' type name");
  }
  const attributes = m.attributes;
  if (attributes !== undefined) {
    if (!attributes || typeof attributes !== "object" || Array.isArray(attributes))
      throw bad("attributes must be an object");
    if (Buffer.byteLength(JSON.stringify(attributes)) > PUSH_RELAY_LIMITS.attributesBytes) {
      throw bad(`attributes must be at most ${PUSH_RELAY_LIMITS.attributesBytes} bytes as JSON`);
    }
  }
  if (m.inputPushToken !== undefined && typeof m.inputPushToken !== "boolean") {
    throw bad("inputPushToken must be true or false");
  }
  const listensOn = m.inputPushChannel;
  if (listensOn !== undefined) {
    if (typeof listensOn !== "string" || !APNS_CHANNEL_ID.test(listensOn))
      throw bad("inputPushChannel must be an APNs channel id");
    if (m.event !== "start") throw bad("only a start names the channel it listens on");
    if (m.inputPushToken === true) throw bad("a start listens on a channel or asks for a token, not both");
  }
  const apns = relayApns(m.apns, bad);
  const message: LiveActivityMessage = {
    to: m.to,
    event: m.event as LiveActivityMessage["event"],
    contentState: { name, props },
    timestamp: m.timestamp as number,
    priority: m.priority,
    ...(m.staleDate !== undefined ? { staleDate: m.staleDate as number } : {}),
    ...(m.dismissalDate !== undefined ? { dismissalDate: m.dismissalDate as number } : {}),
    ...(alert ? { alert } : {}),
    ...(typeof type === "string" ? { attributesType: type } : {}),
    ...(attributes ? { attributes: attributes as Record<string, unknown> } : {}),
    ...(m.inputPushToken === true ? { inputPushToken: true } : {}),
    ...(channel ? { channel: true } : {}),
    ...(typeof listensOn === "string" ? { inputPushChannel: listensOn } : {}),
    ...(apns ? { apns } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(message)) > PUSH_RELAY_LIMITS.activityBytes) {
    throw bad(`must be at most ${PUSH_RELAY_LIMITS.activityBytes} bytes as JSON`);
  }
  return message;
}

/**
 * Sends an installation's messages through Firebase and APNs: one result per message, in order. The whole
 * request is refused when a message is malformed (`ValidationError`) or the installation is over its
 * hourly share (`RelayRateLimitError`); a phone over its own hourly share gets a final non-ok result
 * (`rate_limited`, not unregistered) while the others go.
 */
export async function relaySend(deps: RelayDeps, instance: RelayInstance, input: unknown[]): Promise<PushResult[]> {
  if (!Array.isArray(input) || input.length === 0) throw new ValidationError("messages: at least one is needed");
  if (input.length > PUSH_RELAY_LIMITS.batch) {
    throw new ValidationError(`messages: at most ${PUSH_RELAY_LIMITS.batch} per request`, "invalid_request", {
      max: PUSH_RELAY_LIMITS.batch,
    });
  }
  const messages = input.map((m, i) => relayMessage(m, i));

  // The installation's share counts every message it asks for (the limiter counts one per call).
  const shares = await Promise.all(
    messages.map(() => deps.rateLimiter.consume(`push-relay:i:${instance.id}`, PUSH_RELAY_LIMITS.perInstance)),
  );
  const over = shares.find((r) => !r.allowed);
  if (over) throw new RelayRateLimitError(over.resetAt);

  const perPhone = await Promise.all(
    messages.map((m) => deps.rateLimiter.consume(`push-relay:t:${m.to}`, PUSH_RELAY_LIMITS.perToken)),
  );
  const results: (PushResult | null)[] = [];
  const forward: PushMessage[] = [];
  messages.forEach((m, i) => {
    if (perPhone[i]?.allowed) {
      results.push(null);
      forward.push(m);
    } else results.push({ token: m.to, ok: false, unregistered: false, retryable: false, error: "rate_limited" });
  });
  if (forward.length === 0) return results as PushResult[];

  const sent = await deps.sender.send(forward);
  await deps.db
    .update(pushRelayInstances)
    .set({ sent: sql`${pushRelayInstances.sent} + ${forward.length}` })
    .where(eq(pushRelayInstances.id, instance.id));
  let next = 0;
  return results.map((r, i) => {
    if (r) return r;
    const got = sent[next++];
    const token = messages[i]?.to ?? "";
    return got ? { ...got, token } : { token, ok: false, unregistered: false, retryable: true, error: "no result" };
  });
}

/**
 * Sends an installation's Live Activity pushes (ADR 0210) through APNs, under the same rules as its messages: the
 * whole request refused when one is malformed or the installation is over its hourly share (which they count in), a
 * token over its own hourly share answered `rate_limited`, and APNs refusing an app that isn't one of the relay's
 * (`APNS_APP_IDS`). A relay with no APNs key answers them `skipped`. A broadcast channel is the installation's only if
 * the relay opened it for that installation and hasn't closed it: a broadcast to any other is answered gone, a start
 * listening on one is refused, and neither reaches Apple.
 */
export async function relayLiveActivities(
  deps: RelayDeps,
  instance: RelayInstance,
  input: unknown[],
): Promise<PushResult[]> {
  if (!Array.isArray(input) || input.length === 0) throw new ValidationError("activities: at least one is needed");
  if (input.length > PUSH_RELAY_LIMITS.batch) {
    throw new ValidationError(`activities: at most ${PUSH_RELAY_LIMITS.batch} per request`, "invalid_request", {
      max: PUSH_RELAY_LIMITS.batch,
    });
  }
  const activities = input.map((m, i) => relayActivity(m, i));
  const shares = await Promise.all(
    activities.map(() => deps.rateLimiter.consume(`push-relay:i:${instance.id}`, PUSH_RELAY_LIMITS.perInstance)),
  );
  const over = shares.find((r) => !r.allowed);
  if (over) throw new RelayRateLimitError(over.resetAt);
  // The channels they name, held by the relay for this installation.
  const named = activities.flatMap((m) => [
    ...(m.channel ? [m.to] : []),
    ...(m.inputPushChannel ? [m.inputPushChannel] : []),
  ]);
  const own = new Set((await relayChannelsOf(deps.db, instance.id, named)).map((c) => c.id));
  const perToken = await Promise.all(
    activities.map((m) => deps.rateLimiter.consume(`push-relay:la:${m.to}`, PUSH_RELAY_LIMITS.perActivityToken)),
  );
  const results: (PushResult | null)[] = [];
  const forward: LiveActivityMessage[] = [];
  activities.forEach((m, i) => {
    const foreign = "not a channel of this installation";
    if (m.channel && !own.has(m.to)) results.push({ token: m.to, ok: false, unregistered: true, error: foreign });
    else if (m.inputPushChannel && !own.has(m.inputPushChannel))
      results.push({ token: m.to, ok: false, unregistered: false, retryable: false, error: foreign });
    else if (perToken[i]?.allowed) {
      results.push(null);
      forward.push(m);
    } else results.push({ token: m.to, ok: false, unregistered: false, retryable: false, error: "rate_limited" });
  });
  if (forward.length === 0) return results as PushResult[];
  const send = deps.sender.sendLiveActivity?.bind(deps.sender);
  const sent: PushResult[] = send
    ? await send(forward)
    : forward.map((m) => ({ token: m.to, ok: false, unregistered: false, skipped: true, error: "no APNs key" }));
  if (send) {
    await deps.db
      .update(pushRelayInstances)
      .set({ sent: sql`${pushRelayInstances.sent} + ${forward.length}` })
      .where(eq(pushRelayInstances.id, instance.id));
  }
  let next = 0;
  return results.map((r, i) => {
    if (r) return r;
    const got = sent[next++];
    const token = activities[i]?.to ?? "";
    return got ? { ...got, token } : { token, ok: false, unregistered: false, retryable: true, error: "no result" };
  });
}

/** An installation's broadcast channel request's app and environment (`{ apns? }`). */
function relayChannelTarget(input: unknown): { appId: string | null; sandbox: boolean } {
  const bad = (why: string) => new ValidationError(why, "invalid_request");
  const body = input === undefined || input === null ? {} : input;
  if (typeof body !== "object" || Array.isArray(body)) throw bad("the request must be an object");
  const apns = relayApns((body as Record<string, unknown>).apns, bad);
  return { appId: apns?.topic ?? null, sandbox: apns?.sandbox === true };
}

/**
 * Opens a broadcast channel at Apple for an installation's Live Activity (ADR 0210 addendum of 2026-12-01) and records
 * it as that installation's, closed 12 hours on at the latest (whatever the installation does). Within its hourly
 * share of opens and of channels open at once (`RelayRateLimitError` past them); Apple's refusal (the app's Broadcast
 * capability off, its channels all taken) comes back as the result, for the installation to give the activity a token
 * of its own instead. A relay with no APNs key opens none.
 */
export async function relayOpenLiveActivityChannel(
  deps: RelayDeps,
  instance: RelayInstance,
  input: unknown,
  now = new Date(),
): Promise<LiveActivityChannelResult> {
  const target = relayChannelTarget(input);
  const share = await deps.rateLimiter.consume(`push-relay:ch:${instance.id}`, PUSH_RELAY_LIMITS.channelOpens);
  if (!share.allowed) throw new RelayRateLimitError(share.resetAt);
  if ((await relayChannelCount(deps.db, instance.id)) >= PUSH_RELAY_LIMITS.openChannels) {
    throw new RelayRateLimitError(new Date(now.getTime() + 15 * 60_000));
  }
  return openLiveActivityChannel(deps.db, deps.sender, { ...target, relayInstanceId: instance.id }, now);
}

/**
 * Closes one of an installation's broadcast channels at Apple now. One the relay doesn't hold for it (another's, one
 * already closed) is answered gone, and nothing reaches Apple.
 */
export async function relayCloseLiveActivityChannel(
  deps: RelayDeps,
  instance: RelayInstance,
  input: unknown,
  now = new Date(),
): Promise<PushResult> {
  const body = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
  const channel = body?.channel;
  if (typeof channel !== "string" || !APNS_CHANNEL_ID.test(channel)) {
    throw new ValidationError("channel must be an APNs channel id", "invalid_request");
  }
  const [row] = await relayChannelsOf(deps.db, instance.id, [channel]);
  if (!row) return { token: channel, ok: false, unregistered: true, error: "not a channel of this installation" };
  return closeLiveActivityChannel(deps.db, deps.sender, row, now);
}
