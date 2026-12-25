/**
 * Push notifications to the phone app (ADR 0035, ADR 0152, ADR 0178). Core sends only from an
 * outbox job (`push.send`), never inline in a request. Android phones are reached
 * straight through Firebase Cloud Messaging (`push-fcm.ts`, the app registers its
 * FCM token), iPhones straight through Apple's APNs (`push-apns.ts`, the app registers
 * its APNs device token); a server without those credentials sends through the push
 * relay (`push-relay.ts`). `createPhonePushSender` sends each message to its platform's
 * sender. Tests use the fake.
 */
export type PushPlatform = "ios" | "android";

export interface PushMessage {
  /** The phone's token: FCM registration token (Android) or APNs device token (hex, iOS). */
  to: string;
  platform: PushPlatform;
  title: string;
  body: string;
  /** Deep link data for the app (`{ orgId, kind, notificationId, … }`). */
  data: Record<string, unknown>;
  /** `high` wakes the device right away (things waiting for the person). */
  priority?: "default" | "high";
  /** The app's notification category (iOS `aps.category`): the buttons it shows on the lock screen. */
  category?: string;
  /**
   * A call ringing the person (ADR 0298): Android shows it on the app's calls channel, over what is on screen, and a
   * later push of the same notification replaces it there and rings again, as does one that names it (`line` in its
   * data: its missed call, which doesn't ring).
   */
  ring?: boolean;
  /** How long the push service keeps it for a phone that is away; a day when absent. */
  ttlSeconds?: number;
  /**
   * iOS: news the person doesn't have to act on (ADR 0071, addendum of 2026-12-07). It goes straight to the
   * notification list, with no sound and no banner, and the screen stays dark (`interruption-level: passive`).
   */
  quiet?: boolean;
  /** iOS: one conversation's notifications are grouped together in the list (`thread-id`). */
  thread?: string;
  /** iOS: a later push with this id replaces this one in the list instead of adding another (`apns-collapse-id`). */
  collapseId?: string;
  /**
   * iOS: the app the token belongs to (its bundle id, the APNs topic) and whether it is a development build,
   * whose tokens are the APNs sandbox's (ADR 0178). No topic: the sender's first app.
   */
  apns?: { topic?: string; sandbox?: boolean };
  /**
   * Who it is from (ADR 0071, addendum of 2026-12-10): the phone shows their face in place of the app's icon (an
   * iPhone's communication notification, Android's conversation). Absent: the app's icon, as before.
   */
  from?: PushFrom;
  /**
   * The name of the workspace it came from, for a device that hears more than one (ADR 0071, addendum of 2026-12-23):
   * an iPhone shows it under the title, Android beside the sender's name or in the notification's header.
   */
  workspace?: string;
}

/** A workspace's name on a push, in characters. */
export const PUSH_WORKSPACE_MAX = 60;

/** A push's `workspace` as the phones take it: trimmed, on one line; null when it isn't text, is blank or too long. */
export function pushWorkspaceOf(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.replace(/\s+/g, " ").trim();
  return name && name.length <= PUSH_WORKSPACE_MAX ? name : null;
}

/**
 * The agent or person a push is from (ADR 0071, addendum of 2026-12-10), as the phone draws them: the face the app
 * saved for `id` (an agent's drawing, a person's photo), else `photo`, else their initial.
 */
export interface PushFrom {
  /** The agent's or the person's id: the name of the face the app saved for them. */
  id: string;
  kind: "agent" | "person";
  /** Their name, which the phone shows as the notification's title. */
  name: string;
  /**
   * What they did, without their name ("Precisa da sua aprovação"), when the title said more than the name: the phone
   * shows it over the text, since its title is now only the name. Absent for what they said (a message speaks for
   * itself).
   */
  line?: string;
  /** A person's photo at an outside address (a sign-in provider's, https): fetched when the app saved no face. */
  photo?: string;
}

/** A push's `from` within the 4 KB Apple and Firebase take for a whole message (ADR 0071, addendum of 2026-12-10). */
export const PUSH_FROM_LIMITS = { id: 64, name: 80, line: 120, photo: 512 } as const;

const PUSH_FROM_ID = /^[A-Za-z0-9_-]+$/;

/**
 * An address a phone fetches a person's photo from with no session: https, a host, no spaces. Parsed rather than
 * matched, so no pattern can be made to run long on what an installation sends the relay.
 */
export function isPushPhotoAddress(value: string): boolean {
  if (value.length > PUSH_FROM_LIMITS.photo || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "";
  } catch {
    return false;
  }
}

/**
 * `from` as phones take it: every field text within `PUSH_FROM_LIMITS` (trimmed, a blank `line` left out), `id` fit
 * for a file name, `kind` one of the two, `photo` https only; null for anything else (the push then goes with the app's
 * icon). The relay checks what installations send with it.
 */
export function pushFromOf(input: unknown): PushFrom | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { id, kind, name, line, photo } = input as Record<string, unknown>;
  if (typeof id !== "string" || id.length > PUSH_FROM_LIMITS.id || !PUSH_FROM_ID.test(id)) return null;
  if (kind !== "agent" && kind !== "person") return null;
  // Text as the phone shows it, trimmed: null when it isn't text or runs past its limit, "" when blank.
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim().length <= max ? v.trim() : null);
  const shown = text(name, PUSH_FROM_LIMITS.name);
  const said = line === undefined ? "" : text(line, PUSH_FROM_LIMITS.line);
  const face = photo === undefined ? "" : text(photo, PUSH_FROM_LIMITS.photo);
  if (!shown || said === null || face === null || (face && !isPushPhotoAddress(face))) return null;
  return { id, kind, name: shown, ...(said ? { line: said } : {}), ...(face ? { photo: face } : {}) };
}

export interface PushResult {
  token: string;
  ok: boolean;
  /** The token no longer reaches a device (app uninstalled, notifications off): delete it. */
  unregistered: boolean;
  /** Not taken now, but may be later (rate limited, the service unavailable): the outbox may try again. */
  retryable?: boolean;
  /**
   * Not sent because this server sends nothing to the phone's platform (`PUSH_SENDER=off`, or `direct` without
   * that platform's credentials): not a failure, and the device stays for when it does.
   */
  skipped?: boolean;
  /** The HTTP status the push service refused it with. */
  status?: number;
  error?: string;
}

/**
 * A Live Activity push (ADR 0210): an iPhone's activity started, updated or ended by the server, with Apple's
 * `liveactivity` push type. `to` is the activity's own push token (update, end) or the app's push-to-start token
 * (start), hex; with `channel`, the broadcast channel the activity listens on (update, end). Times are Unix seconds,
 * as Apple reads them.
 */
export interface LiveActivityMessage {
  to: string;
  /**
   * `to` is a broadcast channel's id (iOS 18+, ADR 0210 addendum of 2026-12-01): Apple's broadcast, which every
   * activity listening on that channel gets.
   */
  channel?: boolean;
  event: "start" | "update" | "end";
  /**
   * What the activity shows: the app's layout (`name`) and its `props`, a JSON string (the shape expo-widgets
   * decodes; fields set straight in the content state are ignored by it).
   */
  contentState: { name: string; props: string };
  /** When this content was made: the phone drops a push older than what it already shows. */
  timestamp: number;
  /** From then on the system dims the content as out of date. */
  staleDate?: number;
  /** With `end`: when the system takes it off the Lock Screen. */
  dismissalDate?: number;
  /** The system's alert (a start: lights the screen and opens the island). */
  alert?: { title: string; body: string };
  /** With `start`: the type of the app's activity attributes, their values, and asking for the activity's own token. */
  attributesType?: string;
  attributes?: Record<string, unknown>;
  inputPushToken?: boolean;
  /** With `start`, instead of a token of its own: the broadcast channel the activity listens on (iOS 18+). */
  inputPushChannel?: string;
  /** 10: delivered now (a start, an end, a request waiting); 5: when it suits the phone's battery. */
  priority: 5 | 10;
  /** The app the tokens belong to (its bundle id) and whether it is a development build (ADR 0178). */
  apns?: { topic?: string; sandbox?: boolean };
}

/** What opening a Live Activity's broadcast channel gave (ADR 0210 addendum of 2026-12-01). */
export type LiveActivityChannelResult =
  | { ok: true; channel: string }
  | { ok: false; retryable: boolean; error: string };

/** The app a broadcast channel is opened for and the environment it lives in (ADR 0178): a channel stays in one. */
export type ApnsTarget = { topic?: string; sandbox?: boolean };

export interface PushSender {
  readonly id: string;
  /** One result per message, in order. Throws `PushError` when the whole request failed. */
  send(messages: PushMessage[]): Promise<PushResult[]>;
  /**
   * Live Activity pushes (ADR 0210), iPhones only: one result per message, in order. Absent: this sender pushes
   * none (the server answers them as `skipped`).
   */
  sendLiveActivity?(messages: LiveActivityMessage[]): Promise<PushResult[]>;
  /**
   * Opens a broadcast channel for one Live Activity (iOS 18+, ADR 0210 addendum of 2026-12-01): Apple's id for it.
   * Never throws: a failure says whether it may work later. Absent: this sender opens none, and an activity gets a
   * push token of its own instead.
   */
  openLiveActivityChannel?(target?: ApnsTarget): Promise<LiveActivityChannelResult>;
  /**
   * Closes one (Apple deletes it): `ok`, or `unregistered` when it was gone already; a failure that may pass is
   * `retryable`. Never throws.
   */
  closeLiveActivityChannel?(channel: string, target?: ApnsTarget): Promise<PushResult>;
}

/** A request failure; `retryable` drives the outbox retry. */
export class PushError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "PushError";
  }
}

/** Whether a sender's failure may work later: a `PushError` says so; anything else (the network, a store) may. */
const mayRetry = (error: unknown) => (error as { retryable?: unknown } | null)?.retryable !== false;

/**
 * The phone sender the server uses: each message goes to its platform's sender, in one `send` per
 * platform (both at once), and the results come back in the messages' order. A platform with no sender
 * answers its messages as `skipped`: neither sent, failed nor unregistered, so the device stays for when the
 * server sends there.
 *
 * One sender failing as a whole (a `PushError`) never keeps the other platform's phones from their push. When
 * no phone took it, that error is thrown (a retryable one first) as a single sender's would be, so the outbox
 * decides; when some did, the failed platform's phones answer it as their own failure instead, since a retry
 * would push the others twice.
 */
export function createPhonePushSender(senders: { android?: PushSender | null; ios?: PushSender | null }): PushSender {
  const of = (platform: PushPlatform) => senders[platform] ?? null;
  return {
    id: "phones",
    // Live Activities are the iPhone's own (ADR 0210): its sender's, or none sent.
    async sendLiveActivity(messages) {
      const ios = of("ios");
      if (ios?.sendLiveActivity) return ios.sendLiveActivity(messages);
      return messages.map((m) => ({
        token: m.to,
        ok: false,
        unregistered: false,
        skipped: true,
        error: "this server sends no Live Activity push",
      }));
    },
    // Their broadcast channels too: none opened where the iPhone's sender opens none.
    async openLiveActivityChannel(target) {
      const ios = of("ios");
      if (ios?.openLiveActivityChannel) return ios.openLiveActivityChannel(target);
      return { ok: false, retryable: false, error: "this server opens no Live Activity channel" };
    },
    async closeLiveActivityChannel(channel, target) {
      const ios = of("ios");
      if (ios?.closeLiveActivityChannel) return ios.closeLiveActivityChannel(channel, target);
      return {
        token: channel,
        ok: false,
        unregistered: false,
        skipped: true,
        error: "this server closes no Live Activity channel",
      };
    },
    async send(messages) {
      const out = new Array<PushResult>(messages.length);
      const thrown: { at: number[]; error: unknown }[] = [];
      await Promise.all(
        (["android", "ios"] as const).map(async (platform) => {
          const at = messages.flatMap((m, i) => (m.platform === platform ? [i] : []));
          if (at.length === 0) return;
          const sender = of(platform);
          if (!sender) {
            for (const i of at) {
              out[i] = {
                token: messages[i]?.to ?? "",
                ok: false,
                unregistered: false,
                skipped: true,
                error: `this server sends no ${platform} push`,
              };
            }
            return;
          }
          try {
            const results = await sender.send(at.map((i) => messages[i] as PushMessage));
            at.forEach((i, n) => {
              out[i] = results[n] ?? {
                token: messages[i]?.to ?? "",
                ok: false,
                unregistered: false,
                error: "no result",
              };
            });
          } catch (error) {
            thrown.push({ at, error });
          }
        }),
      );
      const first = thrown.find((t) => mayRetry(t.error)) ?? thrown[0];
      if (first && !out.some((r) => r?.ok)) throw first.error;
      for (const { at, error } of thrown) {
        for (const i of at) {
          out[i] = {
            token: messages[i]?.to ?? "",
            ok: false,
            unregistered: false,
            retryable: mayRetry(error),
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      return out;
    },
  };
}

/**
 * Test sender: records every message, never sends. Tokens in `unregistered`
 * come back unregistered at once; tokens in `failing` as a failure that can be
 * retried (as FCM's and APNs' 429 and 5xx). Live Activity pushes (ADR 0210) are
 * recorded in `liveActivities`, under the same rules (a broadcast channel's id
 * counts as its token). It opens broadcast channels (`btoa("channel-1")`…, open in
 * `channels`, closed ones in `closed`) unless `channels: false`, or while
 * `refuseChannels` says why not.
 */
export function createFakePushSender(
  options: { unregistered?: Iterable<string>; failing?: Iterable<string>; channels?: boolean } = {},
) {
  const sent: PushMessage[] = [];
  const liveActivities: LiveActivityMessage[] = [];
  const unregistered = new Set(options.unregistered ?? []);
  const failing = new Set(options.failing ?? []);
  const channels = new Set<string>();
  const closed: string[] = [];
  let opened = 0;
  const answer = <M extends { to: string }>(m: M, into: M[]): PushResult => {
    if (unregistered.has(m.to)) return { token: m.to, ok: false, unregistered: true, error: "DeviceNotRegistered" };
    if (failing.has(m.to))
      return { token: m.to, ok: false, unregistered: false, retryable: true, error: "unavailable" };
    into.push(m);
    return { token: m.to, ok: true, unregistered: false };
  };
  const sender: PushSender & {
    sent: PushMessage[];
    liveActivities: LiveActivityMessage[];
    unregistered: Set<string>;
    failing: Set<string>;
    channels: Set<string>;
    closed: string[];
    refuseChannels: { retryable: boolean; error: string } | null;
  } = {
    id: "fake",
    sent,
    liveActivities,
    unregistered,
    failing,
    channels,
    closed,
    refuseChannels: null,
    async send(messages) {
      return messages.map((m) => answer(m, sent));
    },
    async sendLiveActivity(messages) {
      return messages.map((m) => answer(m, liveActivities));
    },
    ...(options.channels === false
      ? {}
      : {
          async openLiveActivityChannel(): Promise<LiveActivityChannelResult> {
            if (sender.refuseChannels) return { ok: false, ...sender.refuseChannels };
            // Base64, as Apple's ids are.
            const channel = btoa(`channel-${++opened}`);
            channels.add(channel);
            return { ok: true, channel };
          },
          async closeLiveActivityChannel(channel: string): Promise<PushResult> {
            if (failing.has(channel))
              return { token: channel, ok: false, unregistered: false, retryable: true, error: "unavailable" };
            if (!channels.delete(channel)) return { token: channel, ok: false, unregistered: true, error: "gone" };
            closed.push(channel);
            return { token: channel, ok: true, unregistered: false };
          },
        }),
  };
  return sender;
}
