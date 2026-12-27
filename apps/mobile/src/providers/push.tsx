import { type AiStatus, keys, type Me, useApi } from "@agenteschat/client";
import { type PushOfferMoment, pushOfferDue, pushOffersFrom } from "@agenteschat/client/lib/push-offer";
import { stalePushTags } from "@agenteschat/client/lib/shown-pushes";
import { useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppState } from "react-native";
import { answerHref, STILL_HERE_KIND } from "@/features/calls/logic";
import { registerCallActions, runCallAction } from "@/features/calls/push";
import { takeRingAlong } from "@/features/calls/rings";
import { hereInCall, isCallInFront } from "@/features/calls/session";
import { registerDeviceActions, runDeviceAction } from "@/features/devices/push";
import { useAfterLaunch } from "@/features/launch/after-launch";
import { isRevealed, markCame, markComing, useShown } from "@/features/launch/launched";
import { landsOnRoot, stillHref } from "@/features/links/landing";
import { hrefForPush, notificationWebPath, pushAsNotification } from "@/features/links/logic";
import { openWebPath } from "@/features/links/open-web";
import { openWorkspace } from "@/features/server";
import { leaveHeldScreens } from "@/features/shared/hold-screen";
import { pushOpens } from "@/lib/org-choice";
import {
  clearShownPushes,
  configureForegroundPush,
  ensureAndroidChannel,
  ensureCallsChannel,
  type PushPermission,
  pushPermission,
  pushTurnedOff,
  registerForPush,
  watchPushToken,
} from "@/lib/push";
import { readPushData } from "@/lib/push-payload";
import { placeAccounts, placeKey, signedInServers } from "@/lib/server";
import { pushPlace } from "@/lib/server-choice";
import { readValueSync, STORED, writeValue } from "@/lib/storage";
import { closeToHome, router } from "@/ui/navigation";
import { useOrgMaybe } from "./org";

interface PushApi {
  /** The system's prompt now (from our sheet, or Você › Avisos); whether this phone got registered. */
  ask: () => Promise<boolean>;
  /** Whether our sheet should open by itself at each moment (Conversas decides when it shows). */
  offer: Record<PushOfferMoment, boolean>;
  /** Our sheet opened by itself: counted, so it doesn't open again for the same moment. */
  markOffered: () => void;
  /** The phone allows the app's notifications (false until it is known). */
  allowed: boolean;
}

const PushContext = createContext<PushApi>({
  ask: async () => false,
  offer: { answer: false, approval: false },
  markOffered: () => {},
  allowed: false,
});

configureForegroundPush();

/**
 * What was already opened (the launch one must not reopen when the provider remounts): the notification, by the push it
 * shows and what was pressed on it. A missed call comes under its ring's identifier, and a ring pushed again after a tap
 * may still be answered.
 */
const opened = new Set<string>();

/** A tapped push from another server: opened once the app is on that server (ADR 0154). */
let afterSwitch: Notifications.NotificationResponse | null = null;

/** The longest the opening waits for a tapped notification's screen once the app's own are there (ms). */
const COMES_MS = 1000;

/** The notification tapped last, which is the one the app was opened with until something takes it. */
function lastTapped(): Notifications.NotificationResponse | null {
  try {
    return Notifications.getLastNotificationResponse();
  } catch {
    return null;
  }
}

/**
 * Push for a signed-in person with an organization: registers silently when already allowed, says when our
 * sheet should come before the system's prompt (`@agenteschat/client/lib/push-offer`; never at launch, never inside a
 * conversation: Conversas opens it), and opens what a tapped notification is about. The notification the app was
 * opened with opens as soon as the app's screens are there (`useShown`), in place, and the opening lifts off its screen
 * (`markComing`); registering (the permission, the token, the server's call, the lock screen's buttons) waits until the
 * app is in view (`useAfterLaunch`), out of the first screen's way.
 */
export function PushProvider({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const org = useOrgMaybe();
  // The app's screens are drawn from the opening's first frame on (`AppLayout`). Pushed before that, a notification's
  // screen finds no stack to go in and brings a whole second app with it, over the first.
  const shown = useShown();
  const ready = Boolean(org) && shown;
  const later = useAfterLaunch();
  const registering = ready && later;
  const setOrgId = org?.setOrgId;
  const setOrgRef = useRef(setOrgId);
  setOrgRef.current = setOrgId;
  const orgIdRef = useRef(org?.orgId);
  orgIdRef.current = org?.orgId;
  const locale = i18n.language;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const api = useApi();
  const qc = useQueryClient();
  const [permission, setPermission] = useState<PushPermission | null>(null);
  const [turnedOff, setTurnedOff] = useState(false);
  const [offers, setOffers] = useState(() =>
    pushOffersFrom(readValueSync(STORED.pushOffers), readValueSync(STORED.pushAsked) === "1"),
  );

  const ask = useCallback(async () => {
    const ok = await registerForPush({ ask: true, locale });
    setPermission(await pushPermission());
    setTurnedOff(await pushTurnedOff());
    return ok;
  }, [locale]);

  const markOffered = useCallback(() => {
    setOffers((n) => n + 1);
  }, []);
  useEffect(() => {
    void writeValue(STORED.pushOffers, String(offers));
  }, [offers]);

  // Register when already allowed; read what the phone allows again when the app comes back to the front
  // (Ajustes may have changed it), registering if it became allowed there. What was settled on another device while
  // the app was away (a call answered on the computer) leaves the tray.
  useEffect(() => {
    if (!registering) return;
    let alive = true;
    let was: PushPermission | null = null;
    void ensureAndroidChannel(t("mobile.push.channel"), t("mobile.push.channelDescription"));
    void ensureCallsChannel(t("mobile.phoneCall.channel"), t("mobile.phoneCall.channelDescription"));
    const check = async () => {
      void clearShownPushes((ids) => stalePushTags(api, ids));
      const now = await pushPermission();
      const off = await pushTurnedOff();
      if (!alive) return;
      setPermission(now);
      setTurnedOff(off);
      if (now === "granted" && was !== "granted" && !off) await registerForPush({ ask: false, locale });
      was = now;
    };
    void check();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, [registering, api, locale, t]);

  // A device notification's buttons on the lock screen, in the person's language.
  useEffect(() => {
    if (!registering) return;
    void registerDeviceActions(t);
    void registerCallActions(t);
  }, [registering, t]);

  // The system may hand the app a new token while it runs; it's registered again (ADR 0152, ADR 0178).
  useEffect(() => {
    if (!registering) return;
    return watchPushToken(() => localeRef.current);
  }, [registering]);

  // Said before the first frame goes up: the opening decides early where it lifts off.
  useEffect(() => {
    if (lastTapped()) markComing("notification");
  }, []);

  // A tapped notification opens its screen (after switching to its organization). It says whether a screen comes.
  useEffect(() => {
    if (!ready) return;
    const open = (response: Notifications.NotificationResponse | null): boolean => {
      if (!response) return false;
      const data = readPushData(response.notification.request.content.data);
      const id = [response.notification.request.identifier, data.notificationId, response.actionIdentifier].join(" ");
      if (opened.has(id)) return false;
      opened.add(id);
      // The system keeps the last tapped notification and hands it over again on every later launch: it is cleared
      // once taken, so opening the app by its icon doesn't land on that notification's screen again.
      try {
        Notifications.clearLastNotificationResponse();
      } catch {
        // Nothing kept to clear.
      }
      if (data.kind === STILL_HERE_KIND && data.callId) {
        // The press itself is the answer: its page may wait behind something not saved, or be up already.
        hereInCall(data.callId);
        if (isCallInFront(data.callId)) return false;
      }
      // From another server this phone is signed in to: the app moves there first, then opens it (ADR 0154). One
      // from a server it left opens nothing.
      // And as the account it is for, where this phone has several on that server (ADR 0183).
      const place = pushPlace(data.server, placeKey(), signedInServers(), {
        user: data.user,
        accounts: placeAccounts(),
      });
      if (place.kind === "gone") return false;
      if (place.kind === "switch") {
        leaveHeldScreens(() => {
          afterSwitch = response;
          opened.delete(id);
          void openWorkspace(place.server, data.orgId ?? null);
        });
        return true;
      }
      const orgId = data.orgId;
      if (orgId && !pushOpens(qc.getQueryData<Me | null>(keys.me)?.organizations ?? [], orgId)) return false;
      // Another workspace of this server: it comes on screen with the notification's screen, in one change (below).
      const switching = Boolean(orgId && orgId !== orgIdRef.current);
      // A button pressed on the notification (Stop, Let it join…): done first, then its screen opens as a tap would.
      if (orgId && response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) {
        // Decline on a ringing call opens nothing: the person said no from where they are.
        if (runCallAction(api, orgId, data, response.actionIdentifier)) return false;
        runDeviceAction(api, orgId, data, response.actionIdentifier);
      }
      // The computer being ready opens Connect an AI while no agent has one: its AI status is asked first.
      const ai: Promise<AiStatus | undefined> =
        data.kind === "computer_ready" && orgId
          ? qc
              .fetchQuery({
                queryKey: keys.aiStatus(orgId),
                queryFn: () => api.agents.aiStatus(orgId),
                staleTime: 30_000,
              })
              .catch(() => undefined)
          : Promise.resolve(undefined);
      void ai.then((status) => {
        const href = answerHref(hrefForPush(data, status), data.kind, response.actionIdentifier);
        // No screen of its own in the app (the workspace's billing hold): its page on the web, in the in-app browser.
        const web = href || !orgId ? null : notificationWebPath(pushAsNotification(data), orgId);
        const to = href ?? "/activity";
        // A tap that launches the app pushes before the app's stacks are up, and expo-router builds a stack that
        // isn't up yet with the pushed screen alone: no screen under it, no back button. With its anchor the screen
        // comes with the tabs under it, as from a tap inside the app. A tab's root is its stack's bottom already.
        const anchor = landsOnRoot(to) ? undefined : { withAnchor: true };
        setTimeout(() => {
          // The workspace on screen leaves with its screens, as choosing another one in the workspaces list does
          // (`closeToHome`): left under the notification's screen, Back landed on them read in the new workspace, a
          // conversation with no name and no messages. The switch, the close and the push go in one change, once what
          // isn't saved there was asked about (`leaveHeldScreens`).
          const show = () => {
            if (orgId) setOrgRef.current?.(orgId);
            if (switching) {
              if (data.callId) takeRingAlong(data.callId);
              closeToHome();
            }
            if (web) openWebPath(web);
            // Under the opening it is there in place: sliding in, it would come over a home the sky was folding into.
            else router.push(isRevealed() || !anchor ? to : (stillHref(to) as typeof to), anchor);
            // Once the router has it on the stack.
            setTimeout(() => markCame("notification"), 0);
          };
          if (switching) leaveHeldScreens(show);
          else show();
        }, 0);
      });
      return true;
    };
    const waiting = afterSwitch;
    afterSwitch = null;
    const comes = [open(waiting), open(lastTapped())].includes(true);
    // Counted from here, after what draws the app: on a busy phone that alone can take as long.
    setTimeout(() => markCame("notification"), comes ? COMES_MS : 0);
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, [ready, api, qc]);

  const value = useMemo<PushApi>(() => {
    const state = { permission, turnedOff, offers };
    return {
      ask,
      offer: { answer: pushOfferDue(state, "answer"), approval: pushOfferDue(state, "approval") },
      markOffered,
      allowed: permission === "granted",
    };
  }, [ask, markOffered, permission, turnedOff, offers]);
  return <PushContext.Provider value={value}>{children}</PushContext.Provider>;
}

/** `usePush()`: the system's prompt (`ask`) and when our sheet should open by itself (`offer`). */
export const usePush = () => useContext(PushContext);
