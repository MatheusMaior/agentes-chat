import { seenList } from "@agenteschat/client/lib/seen-list";
import * as SecureStore from "expo-secure-store";
import type { MMKV } from "react-native-mmkv";
import { STORAGE_PREFIX } from "@/config";
import { createCacheStore, createValueStore } from "./value-store";

/**
 * Small values the app remembers (theme, current organization, push token, collapsed sections). What isn't a secret is
 * in a fast key-value file (MMKV): read synchronously in microseconds, where each SecureStore read was a trip to the
 * Keychain or the Keystore, a dozen of them before the first screen. What signs someone in or lets them join stays in
 * SecureStore (`SECRETS`), as the session cookie does (the Better Auth plugin keeps it there itself). A value an
 * earlier version kept in SecureStore moves over once, on its first read or write. Reads never throw: a missing or
 * unreadable value is `null`. The rules themselves are in `value-store.ts`.
 */

/** Names of the remembered values (one place, so sign-out can clear them all). */
export const STORED = {
  theme: "theme",
  org: "org",
  pushToken: "push-token",
  pushAsked: "push-asked",
  /** The person turned notifications off in the app (no silent re-registration). */
  pushOff: "push-off",
  /** "0": the agents' Live Activity is off on this phone (Você › Notificações, ADR 0210); on by default. */
  liveActivityOff: "live-activity-off",
  /** This install's id for the Live Activity's registration (`POST /api/app/push/live-activity`). */
  liveActivityInstall: "live-activity-install",
  /** How many times our notifications sheet opened by itself (@agenteschat/client/lib/push-offer). */
  pushOffers: "push-offers",
  /** The wiki pages last opened on this phone, per workspace (JSON: org id → slugs, newest first). */
  wikiRecent: "wiki-recent",
  /** When each workspace was last opened (JSON: org id → ms), for the channel's greeting of a new day (ADR 0090). */
  channelVisits: "channel-visits",
  /** The newcomers who closed their #general welcome (JSON list of "user:org"). */
  arrivalClosed: "arrival-closed",
  /**
   * Who just arrived in a workspace from its first run or an invitation, still to be welcomed in (JSON by "user:org":
   * how they came in and the welcome's sheets already seen, features/arrival/marks.ts).
   */
  arrivalPending: "arrival-pending",
  /**
   * The system's questions the welcome already gave a page to on this phone (JSON list of "mic", "photos",
   * "location"): each is asked once, whatever the answer (features/arrival).
   */
  permissionPages: "permission-pages",
  /** Conversas' sections the person collapsed (JSON list). */
  homeCollapsed: "home-collapsed",
  /** How Conversas lists a team's conversations: "recent" (by latest activity) or "sectors" (by the agents' sectors). */
  homeView: "home-view",
  /** Conversas' sector sections the person collapsed, in Setores (JSON list of section keys). */
  homeSectorsCollapsed: "home-sectors-collapsed",
  /** Which of Conversas' parts show and in what order (JSON `HomeLayout`, Você › Personalizar Conversas); none: all. */
  homeLayout: "home-layout",
  /** The phone's Home Screen choices by place, person and workspace. No card data (ADR 0307). */
  homeWidgets: "home-widgets",
  /** The widgets each person views in color on this phone (ADR 0324 §3). */
  colorfulWidgets: "colorful-widgets",
  /** The Threads list's sections the person collapsed (JSON list). */
  threadsCollapsed: "threads-collapsed",
  /** Agentes' groups the person collapsed, in every workspace (JSON list of group ids). */
  agentGroupsCollapsed: "agent-groups-collapsed",
  /** The task manager's folded sections the person opened ("Terminadas hoje" folds by default; JSON list). */
  taskManagerOpened: "task-manager-opened",
  /** An invitation opened before signing in: dealt with once the person is in (features/auth/invite.ts). */
  invite: "invite",
  /** The request this phone made through a link, with the key that signs in once approved (features/auth/invite.ts). */
  joinAsked: "join-asked",
  /** The app's sounds on this phone: "tactile" (default), "sky", "pixel" or "off" (lib/sounds.ts). */
  sounds: "sounds",
  /** How loud they play: "quiet", "normal" (default) or "loud" (lib/sounds.ts). */
  soundVolume: "sound-volume",
  /** The kinds of sound turned off on this phone, comma-separated ("ringing,mic"). */
  soundsOff: "sounds-off",
  /** Offline-computer notices the person closed, by outage (JSON list; features/outages). */
  outagesDismissed: "outages-dismissed",
  /** The last conversation opened in each workspace (JSON by workspace id): "Onde você parou" (ADR 0108). */
  lastPlace: "last-place",
  /** The visits "Você estava em…" told on this phone, newest first (JSON list; `withTold`). */
  toldPlaces: "told-places",
  /** Recent searches, newest first, per workspace (JSON by workspace id; ADR 0123). */
  searchRecent: "search-recent",
  /** The words left unsent in the conversations' fields, one book per place (JSON, `lib/drafts.ts`). */
  drafts: "drafts",
  /** Recent searches inside one conversation, newest first (JSON by `<workspace id>:<channel id>`). */
  conversationSearchRecent: "conversation-search-recent",
  /** The person has touched the trackpad: its lesson is over ("1"). */
  trackpadTaught: "trackpad-taught",
  /** The "Double tap = 👍" line under a message was shown once, or the person double tapped already ("1"). */
  doubleTapTaught: "double-tap-taught",
  /** Who has seen the microphone's first-press sheet where voice doesn't become text yet (JSON list of user ids). */
  voiceSetupSeen: "voice-setup-seen",
  /** The speed voice messages play at on this phone: "1", "1.5" or "2" (features/voice/speed.ts). */
  voiceSpeed: "voice-speed",
  /** The person held the send button to stop an agent and send once: the composer's hint is over ("1"). */
  stopSendTaught: "stop-send-taught",
  /** The person said yes once to "Record this call?" on this phone ("1"): later starts record at once. */
  recordConfirmed: "record-confirmed",
  /** The workspaces last seen on a billing hold (JSON list of ids): one opened once its plan is on shows the moment. */
  planHeld: "plan-held",
  /** Product analytics' tracker (`lib/analytics.ts`): this phone's visitor, its session and when it last did anything. */
  analyticsVisitor: "analytics-visitor",
  analyticsSession: "analytics-session",
  analyticsSessionAt: "analytics-session-at",
  /** The tracker's calls that didn't get through yet (JSON list). */
  analyticsQueue: "analytics-queue",
  /** The support chat's conversation token, with whose it is (`@agenteschat/client/lib/support-chat`). */
  supportChat: "support-chat",
} as const;

/**
 * Kept in SecureStore: an invitation's token (anyone holding it can join), a join request's key (it signs in once an
 * admin approves) and the support chat's token (it opens the person's support conversations). Everything else here
 * is a preference, or a list the person sees in the app.
 */
const SECRETS: ReadonlySet<string> = new Set([STORED.invite, STORED.joinAsked, STORED.supportChat]);

/**
 * Opens an MMKV file, or null without the native module (the tests, which run on Bun; a build from before it): the
 * values then stay in SecureStore as they always were, so nothing is lost and nothing moves.
 */
function openMMKV(id: string, path?: string): MMKV | null {
  try {
    const { createMMKV } = require("react-native-mmkv") as typeof import("react-native-mmkv");
    return createMMKV(path ? { id, path } : { id });
  } catch {
    return null;
  }
}

let prefs: MMKV | null | undefined;

export const { readValueSync, readValue, writeValueSync, writeValue } = createValueStore({
  prefix: STORAGE_PREFIX,
  // The preferences' file, opened on first use (the first read, at launch).
  // A failed open is tried again on the next read (the file can be closed to the app for a moment, before the first
  // unlock after a restart), so one bad moment never leaves the whole run on the old store.
  fast: () => {
    if (!prefs) prefs = openMMKV(STORAGE_PREFIX);
    return prefs;
  },
  secure: SecureStore,
  secrets: SECRETS,
});

export async function clearStoredValues(): Promise<void> {
  await Promise.all(Object.values(STORED).map((name) => writeValue(name, null)));
}

/** The microphone's first-press sheet where voice doesn't become text yet (`VoiceSetupSheet`), by user id. */
export const voiceSetupSeen = seenList(
  () => readValueSync(STORED.voiceSetupSeen),
  (value) => writeValueSync(STORED.voiceSetupSeen, value),
);

// ── Caches ──────────────────────────────────────────────────────────────────────

/**
 * The app's caches' directory as a path (MMKV takes no `file://` address). A cache lives there, apart from the
 * preferences: what it holds (the conversations' snapshot) is never backed up, and the system may clear it.
 */
function cacheDir(): string | null {
  try {
    const { Paths } = require("expo-file-system") as typeof import("expo-file-system");
    return decodeURIComponent(Paths.cache.uri.replace(/^file:\/\//, "")).replace(/\/+$/, "") || null;
  } catch {
    return null;
  }
}

/**
 * A large value the app keeps to start faster (never a secret), read synchronously, and its writer. Only in the
 * caches' directory: without it, in memory (never where the preferences are, which a backup takes).
 */
export const { readCached, writeCached } = createCacheStore(() => {
  const dir = cacheDir();
  return dir ? openMMKV(`${STORAGE_PREFIX}.cache`, dir) : null;
});
