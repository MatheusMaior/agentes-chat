import {
  type ReadyToSend,
  useBoot,
  useReadAhead,
  useSendWaiting,
  useWorkspaceApprovalsLevel,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Sheet } from "@lodev09/react-native-true-sheet/navigation/expo-router";
import { type ErrorBoundaryProps, usePathname } from "expo-router";
import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useArrival } from "@/features/arrival/useArrival";
import { usePlanTurnedOn } from "@/features/billing/PaidMoment";
import { CallAskedEarly, CallerRing, ControlTakenOver, OngoingCallNotice, useCallRings } from "@/features/calls/entry";
import { useMySeat } from "@/features/calls/queries";
import { useCallRecordingSignals } from "@/features/calls/RecordingMark";
import { HoldBehind, HoldMenu } from "@/features/chat/hold/HoldMenu";
import { readyLocalFiles } from "@/features/chat/send-files";
import { localFilesOf } from "@/features/files/local-files";
import { NoticeIsland } from "@/features/island/NoticeIsland";
import { AfterLaunch } from "@/features/launch/after-launch";
import { useShown } from "@/features/launch/launched";
import { whenFree } from "@/features/launch/tab-root";
import { Lightbox } from "@/features/lightbox/Lightbox";
import { noteWorkspaceOnScreen } from "@/features/links/on-screen";
import { LiveActivityWork } from "@/features/live-activity/LiveActivityWork";
import { NEW_SHEET_DETENTS } from "@/features/new/sheet";
import { PushFacesWork } from "@/features/push-faces/PushFacesWork";
import { ShareInbox } from "@/features/share/ShareInbox";
import { useConnection, useRememberAgentLooks } from "@/features/shared/hooks";
import { useAppIconBadge } from "@/features/shared/queries";
import { ReconnectPill } from "@/features/shared/ReconnectPill";
import { ScreenError } from "@/features/shared/ScreenError";
import { useUserEvents } from "@/features/shared/userEvents";
import { useVaultEvents } from "@/features/vault/live";
import { useVoiceOutbox } from "@/features/voice/useVoiceOutbox";
import { useWatchLink } from "@/features/watch/link";
import { afterLaunch } from "@/lib/after-launch";
import { warmHaptics } from "@/lib/app-perf";
import { hydrateSavedChat } from "@/lib/snapshot";
import { useSounds } from "@/lib/sounds";
import { useOrg, useOrgGate } from "@/providers/org";
import { routeSheetListeners, useRouteSheetOptions } from "@/ui/Sheet";
import { useToast } from "@/ui/Toast";
import { useTheme } from "@/ui/theme";

/** A link straight to a sheet still has the app's screens under it (closing it leaves them in sight). */
export const unstable_settings = { anchor: "(main)" };

/** A screen that breaks while drawing shows what happened and a way back, instead of closing the app. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <ScreenError {...props} />;
}

/**
 * The signed-in app: its screens (`(main)`: the tabs and the screens pushed over them), and the sheets that present
 * over whatever is on screen: requests, "New" (the "+" of the tabs) and the forms it opens, a message's code or chart
 * opened whole. Every sheet is the system's own through TrueSheet, as the sheets the screens open themselves (`Sheet`):
 * routes here, so a link or a notification opens one.
 */
export default function AppLayout() {
  const { colors } = useTheme();
  const org = useOrgGate();
  const shown = useShown();
  // Signed in, the organization not known yet (the splash or `Entering` covers this) or none (the first run's steps, pushed over this, cover it):
  // the screens need one, so they mount once it's chosen, at the URL the app opened with. Never before the opening's
  // first frame is up: the launch image would stand still while they are drawn.
  if (!org.state || !shown) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {org.state ? <FirstRead orgId={org.state.orgId} /> : null}
      </View>
    );
  }
  return (
    <>
      <HoldBehind collapsable={false} style={styles.screens}>
        <AppSheets />
      </HoldBehind>
      <AppWork />
      <ArrivalWork />
      <CallAskedEarly />
      <CallerRing />
      <OngoingCallNotice />
      <ControlTakenOver />
      {/* A message held still, lifted over the conversation with its reactions and its actions (ADR 0310). */}
      <HoldMenu />
      {/* A message's pictures and videos, grown out of their tiles over every screen (a sheet that shows messages has
          its own, as it presents over this). Mounted at once (it draws nothing while closed): mounted later, it would
          register after a sheet's own and open pictures behind that sheet. */}
      <Lightbox />
      <AfterLaunch>
        <AfterLaunchWork />
      </AfterLaunch>
      {/* The agents at work in the iPhone's Dynamic Island and on its Lock Screen (ADR 0210). */}
      <LiveActivityWork />
      {/* The agents' and people's faces, which the phone's pushes show in place of the app's icon. */}
      <PushFacesWork />
      {/* What reaches me while the app is open, out of the camera's island (ADR 0071 §9). */}
      <NoticeIsland />
      {/* The live connection down for two minutes: why, and one way out. */}
      <ReconnectPill />
      {/* What other apps share through the system's share sheet opens "Compartilhar com…". */}
      <ShareInbox />
    </>
  );
}

/**
 * The first screen's lists (`useBoot`), on their way while the opening comes up. The app opened on a conversation asks
 * for its words before them, so there they wait for it to be drawn.
 */
function FirstRead({ orgId }: { orgId: string }) {
  useBoot(usePathname() === "/" ? orgId : "");
  return null;
}

/**
 * What the signed-in app keeps doing whatever screen is open, in a leaf that draws nothing: the lists and events it
 * follows change all the time, and each change redraws this leaf alone, never the sheets' navigator over every screen.
 */
function AppWork() {
  useUserEvents();
  // The Vault's screens follow changes made anywhere (ADR 0144).
  useVaultEvents();
  useVoiceOutbox();
  // A call ringing for me while the app is open comes up over whatever is on screen (ADR 0297).
  useCallRings();
  useMySeat();
  // A call this phone is in starts or stops recording: a toast and its sound for everyone in it.
  useCallRecordingSignals();
  useAppIconBadge();
  // The app's sounds (ADR 0070): the player and its audio session.
  useSounds();
  useRememberAgentLooks();
  // The Apple Watch app gets this session (ADR 0279).
  useWatchLink();
  const { orgId } = useOrg();
  // The first screen's lists in one read (ADR 0268), started in this first render so the lists mounting in the same
  // pass wait for it instead of each asking for its own.
  useBoot(orgId);
  // A web link to this workspace opens its screen straight away (`app/+native-intent.tsx`).
  useEffect(() => {
    noteWorkspaceOnScreen(orgId);
    return () => noteWorkspaceOnScreen(null);
  }, [orgId]);
  // The moment a plan turned on since this phone last looked (ADR 0079): the web's, after paying.
  usePlanTurnedOn();
  // What I sent while the connection was down goes out once it's back, whatever screen is open: a message's photos and
  // files still on the phone go up first.
  const { t, i18n } = useTranslation();
  const toast = useToast();
  useSendWaiting(
    orgId,
    useConnection(),
    (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
    readyWaiting,
  );
  return null;
}

/**
 * Someone who just arrived here, or a plan that just turned on: the welcome's sheets, one after the other (ADR 0264's
 * addendum). A leaf of its own: it follows the screen in front, and in `AppWork` each screen opened drew all of that
 * again.
 */
function ArrivalWork() {
  useArrival();
  return null;
}

/**
 * A waiting message's files go up before it (`readyLocalFiles`). The chat's sending module, with the photo library and
 * the image tools it leans on, loads only when one has files, never at launch (imports load where they are first used:
 * metro.config.js).
 */
const readyWaiting: ReadyToSend = (local, how) =>
  localFilesOf(local.meta).length > 0 ? readyLocalFiles(local, how) : Promise.resolve(local);

/**
 * The conversation's screen, a large part of the app (the chat, its cards, its composer): the launch doesn't load it,
 * and the first conversation opened paid for loading it, seconds on a slow phone before the push could start. Loaded
 * at an idle moment once the app is in view, the first opening is as quick as the next. Imports load where they are
 * first used (metro.config.js), so the screen's main parts are named here too: requiring the screen alone runs only
 * its own module.
 */
const warmChatScreen = () => {
  require("@/features/chat/ChatScreen");
  require("@/features/chat/screen/ChatList");
  require("@/features/chat/screen/ChatHeader");
  require("@/features/chat/screen/ChatDock");
  require("@/features/chat/screen/ChatMessage");
  require("@/features/chat/MessageRow");
  require("@/ui/Composer");
};

/**
 * What the signed-in app does once it is in view (`AfterLaunch`), never in the first screen's way: like `AppWork`, a
 * leaf that draws nothing.
 */
function AfterLaunchWork() {
  const { orgId } = useOrg();
  // The unread and latest conversations are read while the app is idle, now and each time something is said in one:
  // opening one finds its words, the new ones too.
  const saved = useCallback((channelId: string) => hydrateSavedChat(orgId, channelId), [orgId]);
  useReadAhead(orgId, { saved, whenFree });
  // Read now: a line that says whether sensitive actions ask (`asksLine`) then shows the workspace's level at once,
  // never a promise it takes back as the settings arrive.
  useWorkspaceApprovalsLevel(orgId);
  useEffect(() => afterLaunch(warmChatScreen), []);
  // On the main thread for a moment: never with something moving under a finger.
  useEffect(() => whenFree(warmHaptics), []);
  return null;
}

function AppSheets() {
  // The heights the sheets come up at, as fractions of the screen; each can be dragged to the full height. Made once
  // per look: the navigator is handed the same options until the theme or the language changes.
  const sheet = useRouteSheetOptions();
  const o = useMemo(
    () => ({
      auto: sheet(["auto"]),
      full: sheet([1]),
      newMessage: sheet(NEW_SHEET_DETENTS),
      shareTo: sheet([0.72, 1]),
      switchComputer: sheet([0.8, 1]),
      computerSetup: sheet([0.7, 1]),
      workspaces: sheet([0.76, 1]),
      newChannel: sheet([0.45, 1]),
      fileShare: sheet([0.7, 1]),
      // A web view is no nested scroller on Android: a drag down its conversation would pull the sheet away.
      supportChat: Platform.OS === "android" ? { ...sheet([1]), draggable: false } : sheet([1]),
    }),
    [sheet],
  );
  const { auto, full } = o;
  return (
    <Sheet screenOptions={auto} screenListeners={routeSheetListeners}>
      <Sheet.Screen name="(main)" />
      {/* Two agents' conversation, read only, over the one it was asked from (the web's dialog). */}
      <Sheet.Screen name="consultation/[id]" options={full} />
      {/* "New" over the tabs as the system's new message: two thirds at rest, the whole screen once typing. */}
      <Sheet.Screen name="new" options={o.newMessage} />
      <Sheet.Screen name="share-to" options={o.shareTo} />
      <Sheet.Screen name="forward" options={o.full} />
      <Sheet.Screen name="switch-computer/[machineId]" options={o.switchComputer} />
      <Sheet.Screen name="computer-setup" options={o.computerSetup} />
      {/* The workspaces as a sheet, from a long press on the workspace's mark in the bar (ADR 0154). */}
      <Sheet.Screen name="workspaces-sheet" options={o.workspaces} />
      {/* Another workspace (ADR 0154): a short sheet fitted to its rows. */}
      <Sheet.Screen name="me/add-workspace" options={auto} />
      <Sheet.Screen name="push-ask" options={auto} />
      {/* A request to approve, sized to what it holds, over any screen; its details and the whole of what it changes
          over it, each a sheet of its own (a sheet sized to its content holds no stack). */}
      <Sheet.Screen name="approval/[id]" options={auto} />
      <Sheet.Screen name="approval-details/[id]" options={full} />
      <Sheet.Screen name="approval-text/[id]" options={full} />
      {/* The welcome (ADR 0264's addendum), opened in turn by `useArrival`: each sheet sized to what it holds, the
          tour as tall as its tallest page (a page of the screen's height left an empty band over its foot). */}
      <Sheet.Screen name="arrival-ai" options={auto} />
      <Sheet.Screen name="arrival-photo" options={auto} />
      <Sheet.Screen name="arrival-permissions" options={auto} />
      <Sheet.Screen name="arrival-tour" options={auto} />
      {/* Sized to its form, its button in sight: at half the screen its last choice and its button were under the edge. */}
      <Sheet.Screen name="wiki-new" options={auto} />
      <Sheet.Screen name="new-channel" options={o.newChannel} />
      <Sheet.Screen name="new-chat" options={full} />
      <Sheet.Screen name="file-share" options={o.fileShare} />
      {/* Contact us and Send feedback, from Você's Help. */}
      <Sheet.Screen name="support-chat" options={o.supportChat} />
      <Sheet.Screen name="feedback" options={auto} />
      <Sheet.Screen name="code" options={full} />
      <Sheet.Screen name="chart" options={full} />
      {/* A call (ADR 0297): the whole screen; pulled down, its bar over the pages has it. */}
      <Sheet.Screen name="call/[callId]" options={full} />
    </Sheet>
  );
}

const styles = StyleSheet.create({ screens: { flex: 1 } });
