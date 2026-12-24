import { type ClientHttp2Session, connect, constants } from "node:http2";
import { pemToDer } from "./google-token";
import {
  type ApnsTarget,
  type LiveActivityChannelResult,
  type LiveActivityMessage,
  type PushMessage,
  type PushResult,
  type PushSender,
  pushFromOf,
  pushWorkspaceOf,
} from "./push";
import { base64url, mapLimit } from "./push-util";

/**
 * iPhone pushes straight to Apple's APNs (ADR 0178): HTTP/2, one connection per host kept open and reused,
 * authenticated with a provider token (a JWT signed with the team's .p8 key, ES256). Apple takes a token up
 * to an hour old and refuses one made again more often than every 20 minutes, so it is kept 50. Message text
 * is never logged.
 *
 * The app shows notifications with expo-notifications, which reads a push's deep link data from the
 * payload's `body` key (`apnsRequest`); nothing else runs between APNs and the app.
 */

/** The team's APNs auth key (`APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`). */
export interface ApnsKey {
  /** The .p8 file: PKCS #8 PEM of a P-256 key. */
  key: string;
  keyId: string;
  teamId: string;
}

export const APNS_ORIGIN = "https://api.push.apple.com";
export const APNS_SANDBOX_ORIGIN = "https://api.sandbox.push.apple.com";
/** How long APNs keeps a push for a phone that is away. */
export const APNS_TTL_SECONDS = 86_400;
/** A provider token is used this long, then made again. */
export const APNS_TOKEN_TTL_MS = 50 * 60_000;
/** Apple refuses a token made again more often than this: a refused one is replaced at most this often. */
const FORCED_REFRESH_EVERY_MS = 20 * 60_000;
/** Requests in flight at once (one request per message, all on one connection). */
export const APNS_CONCURRENCY = 10;
/**
 * An APNs device token as the iPhone app gets it from `getDevicePushTokenAsync` (ADR 0178): hex, 32 bytes
 * today (Apple says they may grow). The push relay refuses anything else, and its client never sends it one.
 */
export const APNS_PUSH_TOKEN = /^[0-9a-fA-F]{64,200}$/;
/** An iPhone app's id: its bundle id (reverse DNS), which is its APNs topic. */
export const APNS_APP_ID = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){1,10}$/;
export const APNS_APP_ID_MAX = 155;
/** A notification category's id (`aps.category`), as the app registers its own (a notification's kind). */
export const APNS_CATEGORY = /^[A-Za-z0-9._-]{1,64}$/;

/** Whether `id` can be a bundle id. */
export const apnsAppIdValid = (id: string) => id.length <= APNS_APP_ID_MAX && APNS_APP_ID.test(id);

/**
 * A Live Activity's push token or an app's push-to-start token (ADR 0210), as the app hands them over: hex, longer
 * than a device token today, so a wider bound.
 */
export const APNS_ACTIVITY_TOKEN = /^[0-9a-fA-F]{64,400}$/;
/** How long APNs keeps a Live Activity's start or update for a phone that is away: later, it is old news. */
export const LIVE_ACTIVITY_TTL_SECONDS = 3600;
/** And its end: until the system would have ended the activity by itself (8 hours). */
export const LIVE_ACTIVITY_END_TTL_SECONDS = 8 * 3600;
/** The APNs topic of an app's Live Activities: its bundle id with Apple's suffix. */
export const liveActivityTopic = (appId: string) => `${appId}.push-type.liveactivity`;

/**
 * Apple's channel management for broadcast pushes (ADR 0210 addendum of 2026-12-01): HTTP/2 on hosts and ports of its
 * own, with the same provider token. Broadcasts themselves go to `APNS_ORIGIN` (or the sandbox's).
 */
export const APNS_CHANNELS_ORIGIN = "https://api-manage-broadcast.push.apple.com:2196";
export const APNS_CHANNELS_SANDBOX_ORIGIN = "https://api-manage-broadcast.sandbox.push.apple.com:2195";
/** A broadcast channel's id as Apple makes it: base64. */
export const APNS_CHANNEL_ID = /^[A-Za-z0-9+/]{8,256}={0,2}$/;
/**
 * A Live Activity's channel keeps the most recent message for a phone that is away (Apple's policy 1), so an end sent
 * while the phone was off still reaches it. Apple sets it when the channel is made, for good.
 */
export const LIVE_ACTIVITY_CHANNEL_STORAGE = 1;

/**
 * A `thread-id` or an `apns-collapse-id` as the server makes them (ids and a kind), within Apple's 64 bytes for the
 * collapse id; the relay refuses anything else, and a message with another is sent without it.
 */
export const APNS_GROUP_ID = /^[A-Za-z0-9:._-]{1,64}$/;

/**
 * One message's APNs request: its headers and JSON body. An alert with the title, the text and the default
 * sound; the deep link data under `body`, where expo-notifications reads a notification's data; `category`
 * names the buttons the app registered for it. Priority 10: Apple delivers 5 when it suits the phone's battery,
 * which may be minutes later. A quiet message (ADR 0071, addendum of 2026-12-07) is the exception: no sound, no
 * banner, the screen left dark, and priority 5, since nobody waits on it. `thread-id` groups a conversation's
 * notifications; `apns-collapse-id` makes a later push of the same notification replace this one. A day's
 * expiration, so a phone that was away still gets it, unless the message says its own (`ttlSeconds`).
 *
 * A push from someone (`from`, ADR 0071, addendum of 2026-12-10) carries them beside `body`, with `mutable-content`:
 * the app's notification service extension draws their face and presents the push as their message. The workspace's
 * name (`workspace`, its addendum of 2026-12-23) is the alert's subtitle, under the title.
 */
export function apnsRequest(m: PushMessage, topic: string, now = Date.now()) {
  const collapse = m.collapseId && APNS_GROUP_ID.test(m.collapseId) ? m.collapseId : null;
  const thread = m.thread && APNS_GROUP_ID.test(m.thread) ? m.thread : null;
  const from = m.from ? pushFromOf(m.from) : null;
  const workspace = pushWorkspaceOf(m.workspace);
  return {
    headers: {
      "apns-topic": topic,
      "apns-push-type": "alert",
      "apns-priority": m.quiet ? "5" : "10",
      "apns-expiration": String(Math.floor(now / 1000) + (m.ttlSeconds ?? APNS_TTL_SECONDS)),
      ...(collapse ? { "apns-collapse-id": collapse } : {}),
      "content-type": "application/json",
    } as Record<string, string>,
    body: {
      aps: {
        alert: { title: m.title, ...(workspace ? { subtitle: workspace } : {}), body: m.body },
        ...(m.quiet ? { "interruption-level": "passive" } : { sound: "default" }),
        ...(thread ? { "thread-id": thread } : {}),
        ...(m.category ? { category: m.category } : {}),
        ...(from ? { "mutable-content": 1 } : {}),
      },
      body: m.data,
      ...(from ? { from } : {}),
    },
  };
}

/**
 * One Live Activity push's APNs request (ADR 0210): Apple's `liveactivity` push type on the app's Live Activity topic,
 * the message's priority, and `aps` with the event, its time and the content state as given (`props` stays a JSON
 * string: expo-widgets decodes it), plus a start's alert, attributes and request for the activity's own token or the
 * channel it listens on. A broadcast (`channel`) names its channel instead of the topic: the app is in its path
 * (`apnsLiveActivityPath`).
 */
export function apnsLiveActivityRequest(m: LiveActivityMessage, appId: string, now = Date.now()) {
  const ttl = m.event === "end" ? LIVE_ACTIVITY_END_TTL_SECONDS : LIVE_ACTIVITY_TTL_SECONDS;
  return {
    headers: {
      ...(m.channel ? { "apns-channel-id": m.to } : { "apns-topic": liveActivityTopic(appId) }),
      "apns-push-type": "liveactivity",
      "apns-priority": String(m.priority),
      "apns-expiration": String(Math.floor(now / 1000) + ttl),
      "content-type": "application/json",
    } as Record<string, string>,
    body: {
      aps: {
        timestamp: m.timestamp,
        event: m.event,
        "content-state": { name: m.contentState.name, props: m.contentState.props },
        ...(m.staleDate !== undefined ? { "stale-date": m.staleDate } : {}),
        ...(m.dismissalDate !== undefined ? { "dismissal-date": m.dismissalDate } : {}),
        ...(m.alert ? { alert: { title: m.alert.title, body: m.alert.body } } : {}),
        ...(m.attributesType ? { "attributes-type": m.attributesType } : {}),
        ...(m.attributes ? { attributes: m.attributes } : {}),
        ...(m.inputPushToken ? { "input-push-token": 1 } : {}),
        ...(m.inputPushChannel ? { "input-push-channel": m.inputPushChannel } : {}),
      },
    },
  };
}

/** Where one Live Activity push goes: its token's device, or the app's broadcasts for a channel. */
export const apnsLiveActivityPath = (m: LiveActivityMessage, appId: string) =>
  m.channel ? `/4/broadcasts/apps/${appId}` : `/3/device/${m.to}`;

/**
 * One HTTP/2 request and its answer: the seam tests replace (no network). A POST unless `method` says otherwise; the
 * answer's headers are what Apple says beside its body (a new channel's id).
 */
export interface Http2Client {
  request(
    origin: string,
    request: {
      method?: "POST" | "DELETE";
      path: string;
      headers: Record<string, string>;
      body?: string;
      timeoutMs: number;
    },
  ): Promise<{ status: number; body: string; headers?: Record<string, string> }>;
  close(): void;
}

/**
 * `node:http2` with one session per origin, reused by every request and opened again after the server
 * sends GOAWAY, the session fails or it closes. A session nothing used for `idleMs` is closed.
 */
export function createNodeHttp2Client(options: { idleMs?: number } = {}): Http2Client {
  const idleMs = options.idleMs ?? 10 * 60_000;
  const sessions = new Map<string, { session: ClientHttp2Session; idle: ReturnType<typeof setTimeout> | null }>();

  function drop(origin: string, session: ClientHttp2Session) {
    const open = sessions.get(origin);
    if (open?.session !== session) return;
    if (open.idle) clearTimeout(open.idle);
    sessions.delete(origin);
  }

  function sessionOf(origin: string): ClientHttp2Session {
    let open = sessions.get(origin);
    if (!open || open.session.closed || open.session.destroyed) {
      const fresh = connect(origin);
      // Draining: streams already open finish, new requests get a new session.
      fresh.on("goaway", () => {
        drop(origin, fresh);
        fresh.close();
      });
      // Without a listener an error would end the process; the streams on it fail on their own.
      fresh.on("error", () => drop(origin, fresh));
      fresh.on("close", () => drop(origin, fresh));
      open = { session: fresh, idle: null };
      sessions.set(origin, open);
    }
    const { session } = open;
    if (open.idle) clearTimeout(open.idle);
    open.idle = setTimeout(() => {
      drop(origin, session);
      session.close();
    }, idleMs);
    // An idle connection must not keep the process from ending.
    open.idle.unref?.();
    return session;
  }

  return {
    request(origin, request) {
      return new Promise((resolve, reject) => {
        let settled = false;
        let stream: ReturnType<ClientHttp2Session["request"]> | undefined;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };
        const timer = setTimeout(() => {
          settle(() => reject(new Error(`no answer in ${request.timeoutMs} ms`)));
          stream?.close(constants.NGHTTP2_CANCEL);
        }, request.timeoutMs);
        try {
          stream = sessionOf(origin).request({
            ":method": request.method ?? "POST",
            ":path": request.path,
            ...request.headers,
          });
        } catch (error) {
          settle(() => reject(error));
          return;
        }
        let status = 0;
        const answered: Record<string, string> = {};
        const chunks: Buffer[] = [];
        stream.on("response", (headers) => {
          status = Number(headers[":status"] ?? 0);
          for (const [name, value] of Object.entries(headers)) {
            if (!name.startsWith(":") && typeof value === "string") answered[name] = value;
          }
        });
        stream.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        stream.on("end", () =>
          settle(() => resolve({ status, body: Buffer.concat(chunks).toString("utf8"), headers: answered })),
        );
        stream.on("error", (error) => settle(() => reject(error)));
        stream.on("close", () => settle(() => reject(new Error("the stream closed without an answer"))));
        if (request.body === undefined) stream.end();
        else stream.end(request.body);
      });
    },
    close() {
      for (const [origin, open] of sessions) {
        drop(origin, open.session);
        open.session.close();
      }
    },
  };
}

/** The provider token: `{ alg: ES256, kid }.{ iss: team, iat }`, signed with the .p8 key. */
export async function apnsProviderToken(key: ApnsKey, signingKey: CryptoKey, now = Date.now()): Promise<string> {
  const input = `${base64url(JSON.stringify({ alg: "ES256", kid: key.keyId }))}.${base64url(
    JSON.stringify({ iss: key.teamId, iat: Math.floor(now / 1000) }),
  )}`;
  // WebCrypto's ECDSA signature is already JWS's form (r ‖ s, 64 bytes).
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

/** Apple's reasons that mean our provider token, not the device, is wrong. */
const PROVIDER_TOKEN_REASONS = new Set(["InvalidProviderToken", "ExpiredProviderToken"]);
/** Apple's reasons that mean the token never reaches this app on a device again. */
const GONE_REASONS = new Set(["Unregistered", "BadDeviceToken", "DeviceTokenNotForTopic"]);

function reasonOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as { reason?: unknown };
    return typeof parsed.reason === "string" ? parsed.reason.slice(0, 80) : "";
  } catch {
    return "";
  }
}

/**
 * What APNs' answer to a broadcast means for its channel: 200 sent; a channel Apple doesn't know (gone, deleted, never
 * this app's) is gone like an ended activity's token; 429 and 5xx may pass.
 */
export function apnsBroadcastResultOf(channel: string, status: number, body: string): PushResult {
  if (status === 200) return { token: channel, ok: true, unregistered: false };
  const reason = reasonOf(body);
  const error = `APNs answered ${status}${reason ? ` ${reason}` : ""}`;
  if (status === 404 || status === 410 || /channel/i.test(reason))
    return { token: channel, ok: false, unregistered: true, error };
  const retryable = status === 429 || status >= 500;
  return { token: channel, ok: false, unregistered: false, retryable, error };
}

/** What APNs' answer to one message means for its token. */
export function apnsResultOf(token: string, status: number, body: string): PushResult {
  if (status === 200) return { token, ok: true, unregistered: false };
  const reason = reasonOf(body);
  const error = `APNs answered ${status}${reason ? ` ${reason}` : ""}`;
  // Uninstalled (410), no token of this environment, or a token of another app: never reachable as registered.
  if (status === 410 || GONE_REASONS.has(reason)) return { token, ok: false, unregistered: true, error };
  if (status === 429 || status >= 500) return { token, ok: false, unregistered: false, retryable: true, error };
  return { token, ok: false, unregistered: false, retryable: false, error };
}

const failed = (token: string, retryable: boolean, error: string): PushResult => ({
  token,
  ok: false,
  unregistered: false,
  retryable,
  error,
});

/**
 * The iPhones' `PushSender`, Live Activities included (ADR 0210). Answers every message (never throws): sent,
 * unregistered (410, `Unregistered`, `BadDeviceToken`, `DeviceTokenNotForTopic`, a token that isn't hex), retryable
 * (429, 5xx, the network) or a final failure (a key Apple refuses, an app that isn't one of `appIds`, other 4xx).
 *
 * `appIds` are the apps this key pushes to (`APNS_APP_IDS`): a message naming another is refused before it
 * leaves, since one key signs for every app of its team; one naming none goes to the first. A token belongs
 * to one of Apple's two environments, and the app says which when it registers; one Apple calls
 * `BadDeviceToken` there is tried once on the other, so a build that told it wrong still gets its push.
 * The provider token is shared by every send; one Apple refuses is made again once, at most every 20 minutes.
 *
 * It also opens and closes Live Activities' broadcast channels (ADR 0210 addendum of 2026-12-01) on Apple's channel
 * management hosts, in the environment the phone said, and broadcasts to them. Apple opens none for an app whose
 * Broadcast capability is off (the developer site's identifier settings): that failure is final, and the server
 * gives the activity a token of its own instead.
 */
export function createApnsPushSender(options: {
  key: ApnsKey;
  appIds: readonly string[];
  http2?: Http2Client;
  timeoutMs?: number;
  now?: () => number;
}): PushSender &
  Required<Pick<PushSender, "sendLiveActivity" | "openLiveActivityChannel" | "closeLiveActivityChannel">> & {
    close(): void;
  } {
  const { key, appIds } = options;
  const http2 = options.http2 ?? createNodeHttp2Client();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const now = options.now ?? Date.now;
  let signingKey: Promise<CryptoKey> | null = null;
  let cached: { token: string; madeAt: number } | null = null;
  let making: Promise<string> | null = null;
  let forcedAt = Number.NEGATIVE_INFINITY;

  function importKey(): Promise<CryptoKey> {
    if (!signingKey) {
      const algorithm = { name: "ECDSA", namedCurve: "P-256" };
      const imported = crypto.subtle.importKey("pkcs8", pemToDer(key.key), algorithm, false, ["sign"]);
      imported.catch(() => {
        if (signingKey === imported) signingKey = null;
      });
      signingKey = imported;
    }
    return signingKey;
  }

  function providerToken(): Promise<string> {
    if (cached && now() - cached.madeAt < APNS_TOKEN_TTL_MS) return Promise.resolve(cached.token);
    making ??= (async () => {
      const madeAt = now();
      const token = await apnsProviderToken(key, await importKey(), madeAt);
      cached = { token, madeAt };
      return token;
    })().finally(() => {
      making = null;
    });
    return making;
  }

  /** One request as `build` makes it for a provider token, to one of Apple's two environments. */
  type Request = {
    method?: "POST" | "DELETE";
    path: string;
    headers: Record<string, string>;
    body?: unknown;
  };
  type Answer = { status: number; body: string; headers?: Record<string, string> };
  function call(origins: readonly [string, string], request: Request, sandbox: boolean, token: string) {
    return http2.request(sandbox ? origins[1] : origins[0], {
      ...(request.method ? { method: request.method } : {}),
      path: request.path,
      headers: { authorization: `bearer ${token}`, ...request.headers },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      timeoutMs,
    });
  }
  const PUSH_ORIGINS = [APNS_ORIGIN, APNS_SANDBOX_ORIGIN] as const;
  const CHANNEL_ORIGINS = [APNS_CHANNELS_ORIGIN, APNS_CHANNELS_SANDBOX_ORIGIN] as const;

  const refusedToken = (answer: { status: number; body: string }) =>
    answer.status === 403 && PROVIDER_TOKEN_REASONS.has(reasonOf(answer.body));

  /** The app a message names, if it is one of `appIds`; else why it never leaves. */
  function appOf(target: ApnsTarget | undefined): { app: string } | { refused: string } {
    const app = target?.topic ?? appIds[0];
    if (!app || !appIds.includes(app))
      return { refused: `the app ${app ?? "(none)"} is not one this server pushes to (APNS_APP_IDS)` };
    return { app };
  }

  /**
   * One request with the shared provider token, made again once when Apple refuses it (at most every 20 minutes):
   * Apple's answer, or why it was never answered (`refused`: final; `unreachable`: the network, may pass).
   */
  async function authorized(
    send: (token: string) => Promise<Answer>,
  ): Promise<{ answer: Answer; token: string } | { refused: string } | { unreachable: string }> {
    let token: string;
    try {
      token = await providerToken();
    } catch (error) {
      return { refused: `the APNs key can't sign: ${String(error)}` };
    }
    try {
      let answer = await send(token);
      if (refusedToken(answer)) {
        const refusal = `APNs refused our provider token (${reasonOf(answer.body)}): check APNS_KEY, APNS_KEY_ID and APNS_TEAM_ID`;
        // One new token, at most every 20 minutes; refused again, the key or its ids are wrong.
        if (cached?.token === token) {
          if (now() - forcedAt < FORCED_REFRESH_EVERY_MS) return { refused: refusal };
          cached = null;
          forcedAt = now();
        }
        token = await providerToken();
        answer = await send(token);
        if (refusedToken(answer)) return { refused: refusal };
      }
      return { answer, token };
    } catch (error) {
      return { unreachable: `could not reach APNs: ${String(error)}` };
    }
  }

  /**
   * One push to the device `to`: the app checked against `appIds`, the provider token made again once when Apple
   * refuses it, and a `BadDeviceToken` tried once on the other environment.
   */
  async function deliver(
    to: string,
    apns: ApnsTarget | undefined,
    build: (app: string) => Request,
  ): Promise<PushResult> {
    const of = appOf(apns);
    if ("refused" in of) return failed(to, false, of.refused);
    const request = build(of.app);
    const sandbox = apns?.sandbox === true;
    const done = await authorized((token) => call(PUSH_ORIGINS, request, sandbox, token));
    if ("refused" in done) return failed(to, false, done.refused);
    if ("unreachable" in done) return failed(to, true, done.unreachable);
    const { answer, token } = done;
    if (answer.status === 400 && reasonOf(answer.body) === "BadDeviceToken") {
      // A token of the other environment answers this way: tried there once before it counts as gone.
      const other = await call(PUSH_ORIGINS, request, !sandbox, token).catch(() => null);
      if (other?.status === 200) return { token: to, ok: true, unregistered: false };
    }
    return apnsResultOf(to, answer.status, answer.body);
  }

  async function sendOne(message: PushMessage): Promise<PushResult> {
    if (!APNS_PUSH_TOKEN.test(message.to))
      return { token: message.to, ok: false, unregistered: true, error: "not an APNs device token" };
    return deliver(message.to, message.apns, (app) => ({
      path: `/3/device/${message.to}`,
      ...apnsRequest(message, app, now()),
    }));
  }

  /**
   * A broadcast to a Live Activity's channel: the app in the path, the channel in a header, in the environment the
   * channel was opened in (a channel lives in one: no try on the other).
   */
  async function broadcastOne(message: LiveActivityMessage): Promise<PushResult> {
    if (!APNS_CHANNEL_ID.test(message.to))
      return { token: message.to, ok: false, unregistered: true, error: "not an APNs channel id" };
    const of = appOf(message.apns);
    if ("refused" in of) return failed(message.to, false, of.refused);
    const request = { path: apnsLiveActivityPath(message, of.app), ...apnsLiveActivityRequest(message, of.app, now()) };
    const done = await authorized((token) => call(PUSH_ORIGINS, request, message.apns?.sandbox === true, token));
    if ("refused" in done) return failed(message.to, false, done.refused);
    if ("unreachable" in done) return failed(message.to, true, done.unreachable);
    return apnsBroadcastResultOf(message.to, done.answer.status, done.answer.body);
  }

  /** A Live Activity push (ADR 0210): its own push type and topic, on the same connection and provider token. */
  async function sendLiveOne(message: LiveActivityMessage): Promise<PushResult> {
    if (message.channel) return broadcastOne(message);
    if (!APNS_ACTIVITY_TOKEN.test(message.to))
      return { token: message.to, ok: false, unregistered: true, error: "not an APNs activity token" };
    if (message.inputPushChannel !== undefined && !APNS_CHANNEL_ID.test(message.inputPushChannel))
      return failed(message.to, false, "inputPushChannel is not an APNs channel id");
    return deliver(message.to, message.apns, (app) => ({
      path: apnsLiveActivityPath(message, app),
      ...apnsLiveActivityRequest(message, app, now()),
    }));
  }

  /**
   * A broadcast channel for one Live Activity: Apple answers 201 with its id in `apns-channel-id`. A refusal (an app
   * whose Broadcast capability is off, its 10,000 channels taken) is final; 429, 5xx and the network may pass.
   */
  async function openChannel(target?: ApnsTarget): Promise<LiveActivityChannelResult> {
    const of = appOf(target);
    if ("refused" in of) return { ok: false, retryable: false, error: of.refused };
    const request: Request = {
      path: `/1/apps/${of.app}/channels`,
      headers: { "content-type": "application/json" },
      body: { "message-storage-policy": LIVE_ACTIVITY_CHANNEL_STORAGE, "push-type": "LiveActivity" },
    };
    const done = await authorized((token) => call(CHANNEL_ORIGINS, request, target?.sandbox === true, token));
    if ("refused" in done) return { ok: false, retryable: false, error: done.refused };
    if ("unreachable" in done) return { ok: false, retryable: true, error: done.unreachable };
    const { status, body, headers } = done.answer;
    const channel = headers?.["apns-channel-id"];
    if ((status === 200 || status === 201) && channel && APNS_CHANNEL_ID.test(channel)) return { ok: true, channel };
    const reason = reasonOf(body);
    const error = `APNs answered ${status}${reason ? ` ${reason}` : ""} to a new channel`;
    return { ok: false, retryable: status === 429 || status >= 500, error };
  }

  /** Deletes a channel at Apple (204); one Apple doesn't know any more counts as gone. */
  async function closeChannel(channel: string, target?: ApnsTarget): Promise<PushResult> {
    if (!APNS_CHANNEL_ID.test(channel))
      return { token: channel, ok: false, unregistered: true, error: "not an APNs channel id" };
    const of = appOf(target);
    if ("refused" in of) return failed(channel, false, of.refused);
    const request: Request = {
      method: "DELETE",
      path: `/1/apps/${of.app}/channels`,
      headers: { "apns-channel-id": channel },
    };
    const done = await authorized((token) => call(CHANNEL_ORIGINS, request, target?.sandbox === true, token));
    if ("refused" in done) return failed(channel, false, done.refused);
    if ("unreachable" in done) return failed(channel, true, done.unreachable);
    const { status, body } = done.answer;
    if (status === 200 || status === 204) return { token: channel, ok: true, unregistered: false };
    return apnsBroadcastResultOf(channel, status, body);
  }

  return {
    id: "apns",
    send: (messages) => mapLimit(messages, APNS_CONCURRENCY, sendOne),
    sendLiveActivity: (messages) => mapLimit(messages, APNS_CONCURRENCY, sendLiveOne),
    openLiveActivityChannel: openChannel,
    closeLiveActivityChannel: closeChannel,
    close: () => http2.close(),
  };
}
