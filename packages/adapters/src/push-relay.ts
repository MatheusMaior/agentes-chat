import { withoutTrailingSlashes } from "./product-analytics";
import {
  type ApnsTarget,
  type LiveActivityChannelResult,
  type LiveActivityMessage,
  PushError,
  type PushMessage,
  type PushResult,
  type PushSender,
} from "./push";
import { APNS_ACTIVITY_TOKEN, APNS_CHANNEL_ID, APNS_PUSH_TOKEN } from "./push-apns";
import { FCM_PUSH_TOKEN } from "./push-fcm";

/**
 * Phone pushes through the push relay (ADR 0152, ADR 0178). The phone app is one app in the stores, built
 * with agentes.chat's Firebase project and signed by its Apple team, whose service account and APNs key a
 * self-hosted server doesn't have. So the server sends through a relay that holds them: it registers itself
 * on first use (no account, nothing to configure), keeps the credentials the relay gave it, and sends the
 * messages it would send to Firebase or to Apple.
 */

/** Where an installation keeps what the relay gave it (the engine stores it sealed in the database). */
export interface RelayCredentials {
  get(): Promise<{ instanceId: string; secret: string } | null>;
  save(credentials: { instanceId: string; secret: string }): Promise<void>;
  clear(): Promise<void>;
}

/** The relay takes at most this many messages per request. */
export const PUSH_RELAY_BATCH = 100;

type RelayErrorBody = { error?: { code?: string; message?: string; params?: { retryable?: unknown } } };
type RegisterBody = RelayErrorBody & { instanceId?: unknown; secret?: unknown };

/**
 * A `PushSender` that sends through the relay at `url` (its base, e.g. `https://…/api/push-relay/v1`).
 * Registers lazily (`POST {url}/instances`) and saves the credentials. A 401 means the relay no longer
 * knows this installation: the server registers again once and retries once. A 403 `blocked` never
 * retries; a 429 or a relay failure does (the outbox retries). Message text is never logged. Live Activity
 * pushes (ADR 0210) go to `POST {url}/live-activities`; a relay that doesn't know that path sends none. Their
 * broadcast channels are opened and closed at the relay (`POST {url}/live-activities/channels` and `…/close`), which
 * holds them at Apple for this installation; a relay from before them opens none.
 */
export function createRelayPushSender(options: {
  url: string;
  credentials: RelayCredentials;
  fetch?: typeof fetch;
  version?: string;
  timeoutMs?: number;
}): PushSender {
  const http = options.fetch ?? fetch;
  const base = withoutTrailingSlashes(options.url);
  const userAgent = `agentes.chat/${options.version ?? "dev"}`;
  const timeoutMs = options.timeoutMs ?? 15_000;
  let registering: Promise<{ instanceId: string; secret: string }> | null = null;

  /** One registration at a time: concurrent sends on a fresh installation share it. */
  function register(): Promise<{ instanceId: string; secret: string }> {
    if (registering) return registering;
    const pending = (async () => {
      let res: Response;
      try {
        res = await http(`${base}/instances`, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json", "user-agent": userAgent },
          body: JSON.stringify(options.version ? { version: options.version } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new PushError(`could not reach the push relay: ${String(error)}`, true);
      }
      const payload = (await res.json().catch(() => ({}))) as RegisterBody;
      if (!res.ok) throw failure("push relay refused the registration", res.status, payload);
      if (typeof payload.instanceId !== "string" || typeof payload.secret !== "string") {
        throw new PushError("push relay answered the registration without credentials", true, res.status);
      }
      const credentials = { instanceId: payload.instanceId, secret: payload.secret };
      await options.credentials.save(credentials);
      return credentials;
    })().finally(() => {
      registering = null;
    });
    registering = pending;
    return pending;
  }

  async function current() {
    return (await options.credentials.get()) ?? (await register());
  }

  /** POSTs `body` to `path` with the installation's credentials; on 401, registers again once. */
  async function call(path: string, body: unknown): Promise<unknown> {
    let credentials = await current();
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await http(`${base}${path}`, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "user-agent": userAgent,
            authorization: `Bearer ${credentials.instanceId}.${credentials.secret}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new PushError(`could not reach the push relay: ${String(error)}`, true);
      }
      const payload = (await res.json().catch(() => ({}))) as RelayErrorBody;
      if (res.status === 401 && attempt === 0) {
        // Another send may have registered again already: use its credentials rather than clearing them.
        const stored = await options.credentials.get();
        if (stored && stored.instanceId !== credentials.instanceId) credentials = stored;
        else {
          await options.credentials.clear();
          credentials = await register();
        }
        continue;
      }
      if (!res.ok) throw failure("push relay refused the request", res.status, payload);
      return payload;
    }
  }

  return {
    id: "relay",
    async send(messages: PushMessage[]) {
      const results = new Array<PushResult>(messages.length);
      // The relay refuses a whole request over one token that can't be its platform's (an Expo token an older
      // build registered): such a token never reaches a phone through it, so it answers as gone here.
      const sendable: number[] = [];
      messages.forEach((m, i) => {
        const ios = m.platform === "ios";
        if ((ios ? APNS_PUSH_TOKEN : FCM_PUSH_TOKEN).test(m.to)) sendable.push(i);
        else {
          const error = ios ? "not an APNs device token" : "not an FCM registration token";
          results[i] = { token: m.to, ok: false, unregistered: true, error };
        }
      });
      for (let i = 0; i < sendable.length; i += PUSH_RELAY_BATCH) {
        const at = sendable.slice(i, i + PUSH_RELAY_BATCH);
        const batch = at.map((n) => messages[n] as PushMessage);
        const payload = (await call("/send", { messages: batch.map(relayMessageOf) })) as { results?: unknown };
        const got = Array.isArray(payload.results) ? (payload.results as Partial<PushResult>[]) : null;
        if (!got || got.length !== batch.length) {
          throw new PushError("push relay answered with the wrong number of results", true);
        }
        // `skipped`: the relay sends nothing to this platform, and the device stays, as with no sender here.
        batch.forEach((m, n) => {
          results[at[n] as number] = resultOf(m.to, got[n] ?? {});
        });
      }
      return results;
    },
    async sendLiveActivity(messages: LiveActivityMessage[]) {
      const results = new Array<PushResult>(messages.length);
      const sendable: number[] = [];
      messages.forEach((m, i) => {
        if ((m.channel ? APNS_CHANNEL_ID : APNS_ACTIVITY_TOKEN).test(m.to)) sendable.push(i);
        else {
          const error = m.channel ? "not an APNs channel id" : "not an APNs activity token";
          results[i] = { token: m.to, ok: false, unregistered: true, error };
        }
      });
      for (let i = 0; i < sendable.length; i += PUSH_RELAY_BATCH) {
        const at = sendable.slice(i, i + PUSH_RELAY_BATCH);
        const batch = at.map((n) => messages[n] as LiveActivityMessage);
        let payload: { results?: unknown };
        try {
          payload = (await call("/live-activities", { activities: batch.map(relayActivityOf) })) as {
            results?: unknown;
          };
        } catch (error) {
          // A relay from before Live Activities: it sends none, as a server with no sender for them.
          if (error instanceof PushError && error.status === 404) {
            for (const n of at) results[n] = skippedBy(messages[n]?.to ?? "");
            continue;
          }
          throw error;
        }
        const got = Array.isArray(payload.results) ? (payload.results as Partial<PushResult>[]) : null;
        if (!got || got.length !== batch.length) {
          throw new PushError("push relay answered with the wrong number of results", true);
        }
        batch.forEach((m, n) => {
          results[at[n] as number] = resultOf(m.to, got[n] ?? {});
        });
      }
      return results;
    },
    async openLiveActivityChannel(target?: ApnsTarget): Promise<LiveActivityChannelResult> {
      let payload: { ok?: unknown; channel?: unknown; retryable?: unknown; error?: unknown };
      try {
        payload = (await call("/live-activities/channels", target ? { apns: target } : {})) as typeof payload;
      } catch (error) {
        // A relay from before broadcast channels opens none: the activity gets a token of its own.
        if (error instanceof PushError && error.status === 404)
          return { ok: false, retryable: false, error: "the push relay opens no channel" };
        const retryable = !(error instanceof PushError) || error.retryable;
        return { ok: false, retryable, error: error instanceof Error ? error.message : String(error) };
      }
      if (payload.ok === true && typeof payload.channel === "string" && APNS_CHANNEL_ID.test(payload.channel))
        return { ok: true, channel: payload.channel };
      const error = typeof payload.error === "string" ? payload.error : "the push relay opened no channel";
      return { ok: false, retryable: payload.retryable === true, error };
    },
    async closeLiveActivityChannel(channel: string, target?: ApnsTarget): Promise<PushResult> {
      if (!APNS_CHANNEL_ID.test(channel))
        return { token: channel, ok: false, unregistered: true, error: "not an APNs channel id" };
      let payload: { result?: unknown };
      try {
        payload = (await call("/live-activities/channels/close", {
          channel,
          ...(target ? { apns: target } : {}),
        })) as typeof payload;
      } catch (error) {
        // A relay from before them never opened it: nothing there to close.
        if (error instanceof PushError && error.status === 404)
          return { token: channel, ok: false, unregistered: true, error: "the push relay knows no channel" };
        const retryable = !(error instanceof PushError) || error.retryable;
        return {
          token: channel,
          ok: false,
          unregistered: false,
          retryable,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      const result = payload.result;
      if (!result || typeof result !== "object") {
        return {
          token: channel,
          ok: false,
          unregistered: false,
          retryable: true,
          error: "push relay answered without a result",
        };
      }
      return resultOf(channel, result as Partial<PushResult>);
    },
  };
}

const skippedBy = (token: string): PushResult => ({
  token,
  ok: false,
  unregistered: false,
  skipped: true,
  error: "the push relay sends none",
});

/** One of the relay's results, as the installation reads it. */
function resultOf(token: string, r: Partial<PushResult>): PushResult {
  if (r.ok === true) return { token, ok: true, unregistered: false };
  if (r.skipped === true) return skippedBy(token);
  return {
    token,
    ok: false,
    unregistered: r.unregistered === true,
    ...(r.unregistered === true ? {} : { retryable: r.retryable === true }),
    ...(typeof r.status === "number" ? { status: r.status } : {}),
    error: typeof r.error === "string" ? r.error : "error",
  };
}

/** A Live Activity push as the relay takes it (ADR 0210): every field Apple gets, nothing else. */
function relayActivityOf(m: LiveActivityMessage) {
  return {
    to: m.to,
    event: m.event,
    contentState: { name: m.contentState.name, props: m.contentState.props },
    timestamp: m.timestamp,
    priority: m.priority,
    ...(m.staleDate !== undefined ? { staleDate: m.staleDate } : {}),
    ...(m.dismissalDate !== undefined ? { dismissalDate: m.dismissalDate } : {}),
    ...(m.alert ? { alert: { title: m.alert.title, body: m.alert.body } } : {}),
    ...(m.attributesType ? { attributesType: m.attributesType } : {}),
    ...(m.attributes ? { attributes: m.attributes } : {}),
    ...(m.inputPushToken ? { inputPushToken: true } : {}),
    ...(m.channel ? { channel: true } : {}),
    ...(m.inputPushChannel ? { inputPushChannel: m.inputPushChannel } : {}),
    ...(m.apns ? { apns: m.apns } : {}),
  };
}

/** A message as the relay takes it. */
function relayMessageOf(m: PushMessage) {
  return {
    to: m.to,
    platform: m.platform,
    title: m.title,
    body: m.body,
    data: m.data,
    ...(m.priority ? { priority: m.priority } : {}),
    // An iPhone's app and environment, and the buttons its notification shows (ADR 0178).
    ...(m.platform === "ios" && m.apns ? { apns: m.apns } : {}),
    ...(m.platform === "ios" && m.category ? { category: m.category } : {}),
    // How it presents and groups on an iPhone (ADR 0071, addendum of 2026-12-07). A relay from before these drops them.
    ...(m.platform === "ios" && m.quiet ? { quiet: true } : {}),
    ...(m.platform === "ios" && m.thread ? { thread: m.thread } : {}),
    ...(m.platform === "ios" && m.collapseId ? { collapseId: m.collapseId } : {}),
    // Who it is from, drawn by both apps (ADR 0071, addendum of 2026-12-10). A relay from before it drops it.
    ...(m.from ? { from: m.from } : {}),
    // The workspace's name (ADR 0071, addendum of 2026-12-23). A relay from before it drops it.
    ...(m.workspace ? { workspace: m.workspace } : {}),
    // A call that rings, on Android's calls channel (ADR 0298). A relay from before it sends it as any other push.
    ...(m.platform === "android" && m.ring ? { ring: true } : {}),
    // How long it is kept for a phone that is away. A relay from before it keeps it a day.
    ...(m.ttlSeconds ? { ttlSeconds: m.ttlSeconds } : {}),
  };
}

/**
 * A refused request as a `PushError`. Blocked installations and bad requests don't retry; rate limits
 * and server errors do, unless the relay says otherwise.
 */
function failure(what: string, status: number, payload: RelayErrorBody): PushError {
  const code = payload.error?.code;
  const message = payload.error?.message;
  if (status === 403 && code === "blocked") {
    return new PushError(
      "this installation is blocked at the push relay: phone notifications are off until its operator lifts it",
      false,
      status,
    );
  }
  const hint = payload.error?.params?.retryable;
  const retryable = typeof hint === "boolean" ? hint : status === 429 || status >= 500;
  return new PushError(`${what} (${status})${message ? `: ${message}` : code ? `: ${code}` : ""}`, retryable, status);
}
