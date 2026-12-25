import { createGoogleTokens, GoogleAuthError, type GoogleServiceAccount } from "./google-token";
import { type PushMessage, type PushResult, type PushSender, pushFromOf, pushWorkspaceOf } from "./push";
import { mapLimit } from "./push-util";

/**
 * Android pushes straight through Firebase Cloud Messaging's HTTP v1 API (ADR 0152), with a service
 * account of the Firebase project the app is built with (`FIREBASE_SERVICE_ACCOUNT`). The account signs a
 * JWT (RS256), Google's token endpoint trades it for an access token (an hour), and each message is one
 * `messages:send` request. Message text is never logged.
 *
 * The app shows notifications with expo-notifications, whose own Firebase messaging service presents a
 * data message laid out as below (`fcmMessage`); nothing else runs between FCM and the app.
 */

/** The fields of a service account JSON this sender uses. */
export interface FcmServiceAccount extends GoogleServiceAccount {
  projectId: string;
}

export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
export const FCM_URL = "https://fcm.googleapis.com";
/** How long FCM keeps a push for a phone that is away. */
export const FCM_TTL_SECONDS = 86_400;
/** The Android notification channel the app creates for its notifications (`ensureAndroidChannel`). */
export const FCM_ANDROID_CHANNEL = "default";
/** The app's channel for a call that rings (`CALLS_CHANNEL` in apps/mobile src/lib/push.ts): heads-up, vibrating. */
export const FCM_CALLS_CHANNEL = "calls";
/**
 * An FCM registration token as the Android app gets it from `getDevicePushTokenAsync` (ADR 0152): opaque,
 * about 150 to 200 characters of base64url and colons. Capped well under what a unique index takes. The
 * push relay refuses anything else, and its client never sends it one.
 */
export const FCM_PUSH_TOKEN = /^[A-Za-z0-9_:-]{32,2048}$/;
/** Requests in flight at once (one request per message). */
export const FCM_CONCURRENCY = 10;

/**
 * The FCM HTTP v1 request body of one message. Always a data message (no `notification` block), so
 * expo-notifications' messaging service gets it whether the app is open, in the background or closed: it
 * presents `title` and `message` on the `channelId` channel and hands `body` (the data, as JSON) to the app
 * as the notification's data. `high` wakes the phone right away; otherwise FCM's normal priority, which
 * may wait for a good moment. No `collapse_key`: FCM keeps only four of them per phone, so a phone that was
 * away would lose pushes.
 *
 * A push from someone (`from`, ADR 0071, addendum of 2026-12-10) carries them as JSON in `sender`: the app presents it
 * as a conversation with their face (modules/push-faces). Never a key FCM reserves (`from`, `notification`,
 * `message_type`, `google.*`, `gcm.*`): FCM refuses the whole message with a 400. A call that rings (`ring`) goes on
 * the app's calls channel, shown under its notification's id (`tag`, as expo-notifications reads it): the next push of
 * that ring replaces it instead of adding a line, and so does its missed call, which names the ring as `line` in its
 * data, since every relay passes the data on.
 *
 * The workspace's name (`workspace`, ADR 0071, addendum of 2026-12-23) goes in `subtitle`, which expo-notifications
 * writes in the notification's header, in every version of the app. Android leaves the header out of a conversation:
 * there the app's module writes it with the sender's name (`Conversations.kt`).
 */
export function fcmMessage(m: PushMessage) {
  const from = m.from ? pushFromOf(m.from) : null;
  const workspace = pushWorkspaceOf(m.workspace);
  const { line, notificationId } = m.data;
  const tag = [line, m.ring && notificationId].find((id) => typeof id === "string");
  return {
    message: {
      token: m.to,
      android: { priority: m.priority === "high" ? "HIGH" : "NORMAL", ttl: `${m.ttlSeconds ?? FCM_TTL_SECONDS}s` },
      data: {
        title: m.title,
        message: m.body,
        body: JSON.stringify(m.data),
        channelId: m.ring ? FCM_CALLS_CHANNEL : FCM_ANDROID_CHANNEL,
        sound: "default",
        ...(tag ? { tag } : {}),
        ...(workspace ? { subtitle: workspace } : {}),
        ...(from ? { sender: JSON.stringify(from) } : {}),
      },
    },
  };
}

type FcmErrorBody = {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: { "@type"?: string; errorCode?: string; fieldViolations?: { field?: string }[] }[];
  };
};

/** What FCM's answer to one message means for its token. */
export function fcmResultOf(token: string, status: number, payload: FcmErrorBody): PushResult {
  if (status >= 200 && status < 300) return { token, ok: true, unregistered: false };
  const details = payload.error?.details ?? [];
  const code = details.find((d) => d.errorCode)?.errorCode ?? payload.error?.status ?? "";
  const message = payload.error?.message ?? "";
  const error = `FCM answered ${status}${code ? ` ${code}` : ""}${message ? `: ${message.slice(0, 200)}` : ""}`;
  const refused = { token, ok: false, unregistered: false, status, error };
  // Uninstalled, or a token of another Firebase project (a build of another app): never reachable with ours.
  // FCM says which (`UNREGISTERED` comes with its 404); a bare 404 is about the request (a project id that
  // isn't one), and taking it for the token would delete every Android phone.
  if (code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH") return { token, ok: false, unregistered: true, error };
  const aboutToken =
    details.some((d) => d.fieldViolations?.some((v) => v.field === "message.token")) ||
    /registration token/i.test(message);
  if (status === 400 && aboutToken) return { token, ok: false, unregistered: true, error };
  if (status === 429 || status >= 500) return { ...refused, retryable: true };
  return { ...refused, retryable: false };
}

const failed = (token: string, retryable: boolean, error: string): PushResult => ({
  token,
  ok: false,
  unregistered: false,
  retryable,
  error,
});

/**
 * Android's `PushSender`. Answers every message (never throws): sent, unregistered (`UNREGISTERED`,
 * `SENDER_ID_MISMATCH`, a malformed token), retryable (429, 5xx, the network, Google's token endpoint
 * unavailable) or a final failure (a key Google refuses, other 4xx). The access token is shared by every
 * send until five minutes before it expires; a 401 gets one new token and one more try.
 */
export function createFcmPushSender(options: {
  serviceAccount: FcmServiceAccount;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}): PushSender {
  const http = options.fetch ?? fetch;
  const account = options.serviceAccount;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const url = `${FCM_URL}/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`;
  const tokens = createGoogleTokens({
    ...options,
    account,
    scope: FCM_SCOPE,
    named: "Firebase service account",
  });

  async function post(message: PushMessage, token: string) {
    const res = await http(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(fcmMessage(message)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Read either way: an unread body keeps its connection from being reused (FCM answers the message's name).
    const payload = (await res.json().catch(() => ({}))) as FcmErrorBody;
    return { status: res.status, payload: res.ok ? {} : payload };
  }

  async function sendOne(message: PushMessage): Promise<PushResult> {
    const to = message.to;
    try {
      let token = await tokens.token();
      let answer = await post(message, token);
      if (answer.status === 401) {
        // Expired or revoked early: one new token, one more try.
        tokens.forget(token);
        token = await tokens.token();
        answer = await post(message, token);
        if (answer.status === 401) return failed(to, false, "FCM refused our access token (401)");
      }
      return fcmResultOf(to, answer.status, answer.payload);
    } catch (error) {
      if (error instanceof GoogleAuthError) return failed(to, error.retryable, error.message);
      return failed(to, true, `could not reach FCM: ${String(error)}`);
    }
  }

  return {
    id: "fcm",
    send: (messages) => mapLimit(messages, FCM_CONCURRENCY, sendOne),
  };
}
