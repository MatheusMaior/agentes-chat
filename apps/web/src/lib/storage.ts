import { seenList } from "@agenteschat/client/lib/seen-list";

const safe = (area: () => Storage) => ({
  get(key: string): string | null {
    try {
      return area().getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      area().setItem(key, value);
    } catch {
      // Not persisted.
    }
  },
  remove(key: string) {
    try {
      area().removeItem(key);
    } catch {
      // Ignore.
    }
  },
});

/** localStorage that never throws (private mode, blocked storage). */
export const storage = safe(() => localStorage);
/** sessionStorage (this tab only), the same way. */
export const sessionStore = safe(() => sessionStorage);

/** The JSON list of strings saved under `key` in `storage` (nothing, or anything else saved there: empty). */
export function storedStrings(key: string): string[] {
  try {
    const v = JSON.parse(storage.get(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export const STORAGE_KEYS = {
  theme: "agentes.theme",
  /** The support chat's conversation token, with whose it is (`@agenteschat/client/lib/support-chat`). */
  supportChat: "agentes.supportChat",
  /** JSON list of user ids: who has seen the microphone's first-press dialog where voice doesn't become text yet. */
  voiceSetupSeen: "agentes.voiceSetupSeen",
  /** The channels where a person was told that no agent answers them (JSON array of `<user id>.<channel id>`). */
  nobodyAnswersSeen: "agentes.nobodyAnswersSeen",
  lastOrg: "agentes.lastOrg",
  /** The last page shown in each workspace (JSON, by workspace id): where "Onde você parou" opens (ADR 0108). */
  lastPlace: "agentes.lastPlace",
  /** JSON list: the visits "Você estava em…" told on this browser, newest first (`withTold`). */
  toldPlaces: "agentes.toldPlaces",
  /** How this browser signed in last ("google", "github", "apple" or "email"): marked on the sign-in screen. */
  lastSignIn: "agentes.lastSignIn",
  /**
   * "1" after Sign out (or Switch account) by hand: on the server the desktop app runs here, the sign-in screen waits
   * for the owner's click instead of signing them in again at once. Any sign-in removes it.
   */
  signedOut: "agentes.signedOut",
  /**
   * sessionStorage, "1": the owner chose Forgot password › Continue on this Mac, so once signed in the app opens
   * "Create a new password" (ADR 0158).
   */
  newPasswordAsk: "agentes.newPasswordAsk",
  /** sessionStorage: the address typed on the sign-in page before opening the Terms or Privacy, filled in again on Back. */
  signInEmail: "agentes.signIn.email",
  /**
   * sessionStorage: the new address typed in Sua conta › E-mail before signing in again instead of typing the code,
   * filled in again when the dialog comes back.
   */
  emailChangeAsk: "agentes.emailChangeAsk",
  /** sessionStorage: when this tab's window last traded the desktop app's sign-in (ms), for a deletion's proof. */
  thisMacSignedInAt: "agentes.thisMac.signedInAt",
  /** sessionStorage (JSON `{ to, at }`): the page to come back to after the desktop app signs the window in again. */
  thisMacReturn: "agentes.thisMac.return",
  /**
   * "1" once this window asked the desktop app for the Local Network permission as an Android phone started pairing
   * over Wi-Fi (ADR 0265): asked again only from that pairing's failure, never as the next one starts.
   */
  localNetworkAsked: "agentes.thisMac.localNetworkAsked",
  /** "0" when the person switched off the picture viewer's hover lens (on by default). */
  imageLens: "agentes.image.lens",
  /** A press on a file with its comments open marks it ("0" = it moves the file instead). */
  fileMarking: "agentes.file.marking",
  /** The Drive's view: "grid" (default) or "list". */
  driveView: "agentes.drive.view",
  /** Equipe's view (ADR 0148): "list" (default), "chart", "map", "sectors" or "usage". */
  teamView: "agentes.team.view",
  /** "1" when the person shrank the sidebar to its icon rail (desktop). */
  sidebarCollapsed: "agentes.sidebar.collapsed",
  /** Prefix (`.<user id>.<org id>`): the sidebar categories that person closed in that workspace (JSON array of ids). */
  sidebarSections: "agentes.sidebar.sections",
  /** Prefix (`.<user id>.<org id>`): which Home sections this person folded in this browser. */
  homeFolded: "agentes.home.folded",
  /** The widgets each person views in color in this browser (ADR 0324 §3). */
  colorfulWidgets: "agentes.widgets.colorful",
  /** Prefix (`.<user id>.<org id>`): "1" or "0", the person opened or closed a channel's members column there. */
  membersColumn: "agentes.members.column",
  /** Prefix (`.<user id>.<org id>`): the calendar's view that person left it on there (schedule, week or month). */
  calendarView: "agentes.calendar.view",
  /** Prefix (`.<user id>.<org id>`): "1" or "0", the person opened or closed the sidebar of a DM with an agent there. */
  dmSidebar: "agentes.dm.sidebar",
  /** Prefix (`.<user id>.<org id>`): the width (px) the person dragged a live file's conversation to there. */
  liveTalkWidth: "agentes.live.talkWidth",
  /** Prefix (`.<user id>.<org id>`): the width (px) the person dragged the sidebar to there (`SidebarGrip`). */
  sidebarWidth: "agentes.sidebar.width",
  /**
   * Prefix (`.<user id>.<org id>`): how that person arranged the Code page there (ADR 0215): the overview's order,
   * folded sections and heights, the list's and the conversation's widths (JSON, `components/code/layout.ts`). The
   * other windows follow it.
   */
  codeLayout: "agentes.code.layout",
  /**
   * Prefix (`.<user id>.<session id>`): that person's tabs in a code session (ADR 0215): its files, terminals and
   * captures, the one on screen, the terminals' numbers and whether its Terminal was opened (JSON). Read when the
   * session opens, never followed from another window, forgotten when the session closes.
   */
  codeTabs: "agentes.code.tabs",
  /** Prefix (`.<user id>.<org id>`): the width (px) of a conversation's right column, a DM's or a channel's (`PanelGrip`). */
  sideColumnWidth: "agentes.sideColumn.width",
  /** Prefix (`.<user id>.<org id>`): the width (px) of the column beside a call's tiles, its chat or its people. */
  callSideWidth: "agentes.call.sideWidth",
  /** Prefix (`.<user id>.<org id>`): the width (px) of the pane a thread and the search open in (`SidePanel`). */
  threadWidth: "agentes.thread.width",
  /** Prefix (`.<user id>.<org id>`): the height (px) of a call's captions (`PanelGrip`). */
  callCaptionsHeight: "agentes.call.captionsHeight",
  /** Prefix (`.<user id>.<org id>`): the right column's sections that person folded there (JSON array of ids). */
  sideColumnFolded: "agentes.sideColumn.folded",
  /** The server release whose notice this browser already showed (`ServerUpdateNotice`). */
  serverUpdateSeen: "agentes.serverUpdate.seen",
  /** Offline-computer notices the person closed (`machineId@offlineSince`), until that computer comes back. */
  outagesDismissed: "agentes.outages.dismissed",
  /** The workspace computer's notice the person closed (`setupNoticeKey`), until its state changes. */
  setupNoticeHidden: "agentes.setup.hidden",
  /** The call's small window: where it was left and its size (JSON `MiniBox`, calls/CallOverlays.tsx). */
  callMini: "agentes.call.mini",
  /** The desktop app's right click: "ours" (default) or "system" (lib/context-menu.ts). */
  menuLook: "agentes.desktop.menu",
  /** Prefix (`.<message id>`, in `sessionStore`): the Connect dialog already opened by itself for that message. */
  noAiOpened: "agentes.noAi.opened",
  /** Prefix (`.<orgId>`, in `sessionStore`): this tab came back from paying and the hold hasn't lifted yet. */
  paidReturn: "agentes.billing.paid",
  /** Prefix (`.<orgId>`, in `sessionStore`): a paid return whose moment hasn't shown yet (`PaidReturn`, JSON). */
  paidMoment: "agentes.billing.moment",
  /** Prefix (`.<orgId>`, in `storage`): when this browser last showed that workspace's paid moment (ms). */
  paidMomentShown: "agentes.billing.momentShown",
  /** Prefix (`.<orgId>`, in `sessionStore`): what this tab last came back from buying there (`PaidReturn`, JSON). */
  paidPlan: "agentes.billing.bought",
  /**
   * In `sessionStore`: the install an agent's card opened in this tab (`CardInstall`, JSON), so the agent survives
   * connecting GitHub on its site, and a link that only names an agent turns nothing on (`cardInstallAgent`).
   */
  skillInstallFor: "agentes.skills.installFor",
  /** Prefix (`.<which notice>`, in `sessionStore`): a notice on top of the work area the person closed in this tab. */
  noticeClosed: "agentes.noticeClosed",
  /** In `sessionStore`: the address this tab signed up with, when the server emailed it a confirmation link. */
  confirmationSent: "agentes.confirmation.sent",
  /** In `sessionStore`: Criar agente's steps as filled in, while a sign-in elsewhere reloads the app (lib/flow-return.ts). */
  newAgentDraft: "agentes.newAgent.draft",
  /** In `sessionStore`: the last page this tab showed outside a flow, where the flow's exits go (lib/return-to.ts). */
  flowReturn: "agentes.flow.return",
  /** In `sessionStore`: the browser this tab was opened to connect (lib/browser-extension.ts), kept through a reload. */
  browserInvite: "agentes.browserInvite",
  /** In `sessionStore`: my messages waiting for the connection (the shared `outbox`), kept through a reload. */
  outbox: "agentes.outbox",
  /** In `sessionStore`: this tab is loading again as another of the browser's accounts (lib/accounts.ts, ADR 0183). */
  accountMoved: "agentes.accountMoved",
  /** When this browser's session last became another account's: the other tabs follow (lib/accounts.ts). */
  accountChanged: "agentes.accountChanged",
  /** The app icon this browser's tabs show (lib/app-icon.ts, ADR 0179); the desktop app keeps its own. */
  appIcon: "agentes.appIcon",
  /** The app's sounds on this device: "tactile" (default), "sky", "pixel" or "off" (lib/sounds.ts). */
  sounds: "agentes.sounds",
  /** How loud they play on this device: "quiet", "normal" (default) or "loud". */
  soundVolume: "agentes.sounds.volume",
  /** The kinds of sound turned off on this device, comma-separated ("ringing,mic"). */
  soundsOff: "agentes.sounds.off",
  /** In `sessionStore`, this tab's id; in `storage`, the tab the person used last (it plays sounds while hidden). */
  soundTab: "agentes.sounds.tab",
  /** The call rings that ended in this browser a moment ago (JSON, `EndedRing`): in no tab do they start again. */
  ringsOver: "agentes.call.ringsOver",
  /** The speed voice messages play at in this browser: "1" (default), "1.5" or "2" (lib/voice-speed.ts). */
  voiceSpeed: "agentes.voice.speed",
  /** How many times our notifications ask showed by itself in this browser (`usePushAsk`, ADR 0071). */
  pushOffers: "agentes.push.offers",
  /** In `sessionStore`: when the boot last reloaded because the app's files didn't load (index.html keeps a copy). */
  bootRetry: "agentes.bootRetry",
  /** In `sessionStore`: when the app last reloaded into a new version (`reloadForNewVersion`). */
  versionReload: "agentes.versionReload",
  /**
   * Prefix (`.<invitation token>`, in `sessionStore`): the request this tab made through an invitation link, its key,
   * name and email as JSON, so a reload keeps waiting for the answer (ADR 0090).
   */
  joinAsked: "agentes.join.asked",
  /** Prefix (`.<user id>.<org id>`): "1" once a newcomer closed their welcome in #general (ADR 0090). */
  arrivalClosed: "agentes.arrival.closed",
  /**
   * Prefix (`.<user id>.<org id>`): "1" once the welcome wizard was on screen there (ADR 0160, addendum of
   * 2026-11-26), so it opens once per person and workspace in this browser, whatever the address asks again.
   */
  welcomeSeen: "agentes.welcome.seen",
  /** Prefix (`.<user id>.<org id>`): that person's recent searches there, newest first (JSON array, ADR 0123). */
  searchRecent: "agentes.search.recent",
  /**
   * Prefix (`.<user id>`): what that person typed in each conversation and didn't send (JSON by conversation,
   * `@agenteschat/client/lib/composer-drafts`), forgotten on sign-out.
   */
  composerDrafts: "agentes.drafts",
  /**
   * Prefix (`.<user id>.<org id>`): the wait the bigger computer's offer last showed on and until when "Not now" hides
   * it (JSON, `lib/bigger-computer.ts`).
   */
  biggerSeen: "agentes.bigger.seen",
} as const;

/** Who has seen the microphone's first-press dialog where voice doesn't become text yet (`useVoiceSetup`), by user id. */
export const voiceSetupSeen = seenList(
  () => storage.get(STORAGE_KEYS.voiceSetupSeen),
  (value) => storage.set(STORAGE_KEYS.voiceSetupSeen, value),
);

/** The channels where a person was told, once, that no agent there answers them (`NobodyAnswersHint`). */
export const nobodyAnswersSeen = seenList(
  () => storage.get(STORAGE_KEYS.nobodyAnswersSeen),
  (value) => storage.set(STORAGE_KEYS.nobodyAnswersSeen, value),
);
