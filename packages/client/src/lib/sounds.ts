/**
 * The app's sounds (ADR 0070): which one an event plays. The shared code only names the sound; each app plays
 * it (web: Web Audio; phone: a WAV in its cache, both synthesized by `@agenteschat/ui/sfx`), after the person's
 * choice on that device (off, or a style).
 */
import type { AppNotification, NotificationEvent, NotificationKind } from "../api/types";

/** Same names as `SOUNDS` in `@agenteschat/ui/sfx`. */
export type SoundName =
  | "send"
  | "reply"
  | "done"
  | "attention"
  | "approved"
  | "error"
  | "stop"
  | "mention"
  | "discard"
  | "record"
  | "ring"
  | "ringBack"
  | "callStart"
  | "callEnd"
  | "recordingStart"
  | "recordingStop"
  | "callDown"
  | "reconnecting"
  | "reconnected"
  | "mute"
  | "unmute"
  | "personJoin"
  | "personLeave"
  | "agentJoin"
  | "agentLeave"
  | "handRaise";

/** What a person turns on or off in Settings: a kind of sound. `messages` is every sound that isn't a call's. */
export const SOUND_GROUPS = ["messages", "ringing", "calls", "people", "mic"] as const;
export type SoundGroup = (typeof SOUND_GROUPS)[number];

const GROUP_OF: Partial<Record<SoundName, SoundGroup>> = {
  ring: "ringing",
  ringBack: "ringing",
  callStart: "calls",
  callEnd: "calls",
  recordingStart: "calls",
  recordingStop: "calls",
  callDown: "calls",
  reconnecting: "calls",
  reconnected: "calls",
  personJoin: "people",
  personLeave: "people",
  agentJoin: "people",
  agentLeave: "people",
  handRaise: "people",
  mute: "mic",
  unmute: "mic",
};

/** What a group sounds like, played when the person turns it on. */
export const SOUND_GROUP_SAMPLE: Record<SoundGroup, SoundName> = {
  messages: "mention",
  ringing: "ring",
  calls: "callStart",
  people: "personJoin",
  mic: "unmute",
};

export const soundGroupOf = (name: SoundName): SoundGroup => GROUP_OF[name] ?? "messages";

const isSoundGroup = (v: unknown): v is SoundGroup => (SOUND_GROUPS as readonly unknown[]).includes(v);

/** The groups turned off, as each device keeps them ("ringing,mic"); words it doesn't know are dropped. */
export const soundsOffOf = (saved: string | null | undefined): SoundGroup[] =>
  (saved ?? "").split(",").filter(isSoundGroup);

/** How loud the app's sounds play, against each app's own base level. */
export const SOUND_VOLUMES = ["quiet", "normal", "loud"] as const;
export type SoundVolume = (typeof SOUND_VOLUMES)[number];
export const DEFAULT_SOUND_VOLUME: SoundVolume = "normal";
export const SOUND_VOLUME_GAIN: Record<SoundVolume, number> = { quiet: 0.5, normal: 1, loud: 1.6 };
export const isSoundVolume = (v: unknown): v is SoundVolume => (SOUND_VOLUMES as readonly unknown[]).includes(v);

let player: ((name: SoundName) => void) | null = null;

/** Each app sets its player once; none (tests, a platform without sound) is silence. */
export function setSoundPlayer(next: ((name: SoundName) => void) | null) {
  player = next;
}

export function playSound(name: SoundName) {
  try {
    player?.(name);
  } catch {
    // A sound never breaks what played it.
  }
}

const BY_KIND: Partial<Record<NotificationKind, SoundName>> = {
  approval: "attention",
  agent_question: "attention",
  browser_handoff: "attention",
  secret_request: "attention",
  join_request: "attention",
  change_request: "attention",
  proposal_waiting: "attention",
  usage_limit: "attention",
  browser_profile_request: "attention",
  skill_update: "done",
  invitation_accepted: "done",
  approval_cover: "done",
  right_hand_decided: "done",
  proposal_applied: "done",
  right_hand_paused: "attention",
  app_created: "done",
  mention: "mention",
  dm: "reply",
  thread_reply: "reply",
  agent_reply: "reply",
  mission_finished: "done",
  routine_finished: "done",
  mission_stopped: "error",
  routine_failed: "error",
  run_failed: "error",
  routine_paused: "error",
  // A routine's script took over (ADR 0317): an improvement applied, as `proposal_applied`.
  routine_script: "done",
  // Boards (ADR 0135): an alert and a request to publish wait on you; a widget that stopped is a failure.
  widget_alert: "attention",
  dashboard_proposal: "attention",
  widget_failed: "error",
  mail_paused: "error",
  mail_domain: "error",
};

/** In the background only what matters plays: something waits on you, someone called you, work ended. */
const FOREGROUND_ONLY = new Set<SoundName>(["reply"]);

/**
 * The sound for a notification that just arrived (`notification.upserted`): new and unread, once per group (a
 * merge into one already there plays nothing), or none.
 */
export function soundForNotification(
  n: Pick<AppNotification, "kind" | "waiting" | "count" | "readAt" | "doneAt">,
  background: boolean,
): SoundName | null {
  if (n.readAt || n.doneAt || n.count > 1) return null;
  const sound = BY_KIND[n.kind] ?? (n.waiting ? "attention" : null);
  if (!sound || (background && FOREGROUND_ONLY.has(sound))) return null;
  return sound;
}

/**
 * The sound for a `notification.upserted` event: none for what is not news (`alert: false`: the person's own undo,
 * or a kind they turned off), so undoing a big clear stays silent.
 */
export function soundForEvent(
  event: Extract<NotificationEvent, { type: "notification.upserted" }>,
  background: boolean,
): SoundName | null {
  return event.alert === false ? null : soundForNotification(event.notification, background);
}
