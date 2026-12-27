import { callSeats } from "@agenteschat/client/lib/call-seat";
import { light } from "@agenteschat/tokens";
import { useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
// Not among the library's exports: what tells its Android toolbars that the status bar's room is taken above them.
import { EdgeInsetApplicationContext } from "react-native-screens/src/components/contexts/EdgeInsetApplicationContext";
import { orgValueName, setServer, signedInServers, usePlace } from "@/lib/server";
import { writeValue } from "@/lib/storage";
import { useSession } from "@/providers/session";
import { CHROME_MAX_SCALE, Icon, type IconName, Pressable, PressScale, Text, TextCap, useTheme, weights } from "@/ui";
import { closeToHome, router } from "@/ui/navigation";
import { withAlpha } from "@/ui/palette";
import { SPACE, TOOL_H } from "@/ui/rhythm";
import { rippleOf } from "@/ui/ripple";
import { useWide } from "@/ui/TwoPane";
import { leaveHeldScreens } from "../shared/hold-screen";
import { useMeId } from "../shared/hooks";
import { CALL_BAR, holdCallBar, useCallBarOff } from "./bar";
import { openCallNext, useSessionCall } from "./entry";
import { callDropWords, clockStart, roomIdentities } from "./logic";
import { useCallPageCovers } from "./page";
import { Clock } from "./parts";
import { RecordingDotSaid } from "./RecordingMark";
import { isCapturing, liveRecordingOf } from "./recording";
import { type CallSession, leaveCall, setMic, useCallSession, useInCall } from "./session";

/** The call this phone is in, while it is on. */
export function useCallOn(): CallSession | null {
  const session = useCallSession();
  return session && session.status !== "ended" ? session : null;
}

/** A call that is on, as phones show one: green in both themes, its words white. */
const GROUND = light.ok;
const WORDS = "#ffffff";

/** Longer than a screen takes to slide away. */
const LEAVES_MS = 500;

/** The bar is drawn above already, or this is over what it belongs under. */
const Above = createContext(false);

/**
 * The pages, under the bar of the call this phone is in: they are laid out below it, as below a taller status bar. Not a
 * sheet, which comes over both. Around the workspace's own pages (`inside`), so what opens over the window from them (a
 * held message, a picture) keeps its measures; and around the whole app, `on` while a page of no workspace is on screen:
 * the sign-in, the first run, an invitation, a suspended workspace.
 */
export function CallTop({
  on = true,
  inside = false,
  children,
}: {
  on?: boolean;
  inside?: boolean;
  children: ReactNode;
}) {
  const above = useContext(Above);
  const off = useCallBarOff();
  // A page of no workspace slides away under it.
  const [stays, setStays] = useState(on);
  useEffect(() => {
    if (on) return setStays(true);
    const gone = setTimeout(() => setStays(false), LEAVES_MS);
    return () => clearTimeout(gone);
  }, [on]);
  const up = useInCall() && (on || stays) && !off && !above;
  const insets = useSafeAreaInsets();
  const under = useMemo(() => (up ? { ...insets, top: 0 } : insets), [up, insets]);
  const edges = useContext(EdgeInsetApplicationContext);
  const taken = useMemo(() => (up ? { ...edges, topAlreadyApplied: true } : edges), [up, edges]);
  return (
    <View style={styles.fill}>
      {up ? <CallBar inside={inside} /> : null}
      <View style={styles.fill}>
        <Above.Provider value={above || up}>
          <EdgeInsetApplicationContext.Provider value={taken}>
            <SafeAreaInsetsContext.Provider value={under}>{children}</SafeAreaInsetsContext.Provider>
          </EdgeInsetApplicationContext.Provider>
        </Above.Provider>
      </View>
    </View>
  );
}

/** Where the call is, its clock, the microphone and Leave. A tap on the words opens the call. */
function CallBar({ inside }: { inside: boolean }) {
  const { t } = useTranslation();
  const session = useCallOn();
  const insets = useSafeAreaInsets();
  useEffect(holdCallBar, []);
  const open = useOpenCall(session);
  // On a phone what shows of it over the call's own page is its top edge alone: the page behind goes on there.
  const wide = useWide();
  const under = useCallPageCovers() && !wide;
  const { colors, scheme } = useTheme();
  if (!session) return null;
  const place = session.name || t("mobile.phoneCall.ongoing");
  // A dropped call says so in place of its clock: the bar never looks like a call going on as usual. Under the name,
  // where the words have the bar's whole width in every language.
  const dropWords = callDropWords(session.status, session.onHold);
  const drop = dropWords && t(dropWords);
  return (
    <View
      style={[
        styles.bar,
        under && { backgroundColor: colors.bg },
        { height: insets.top + CALL_BAR, paddingTop: insets.top },
        { paddingLeft: insets.left, paddingRight: insets.right + SPACE[2] },
      ]}
    >
      <StatusBar style={under && scheme === "light" ? "dark" : "light"} animated />
      <TextCap max={CHROME_MAX_SCALE}>
        <Pressable
          onPress={open}
          disabled={!open}
          accessibilityRole={open ? "button" : undefined}
          accessibilityLabel={open ? t("mobile.phoneCall.returnToCallIn", { place }) : undefined}
          accessibilityValue={drop ? { text: drop } : undefined}
          android_ripple={rippleOf(withAlpha(WORDS, 0.2))}
          style={({ pressed }) => [styles.words, pressed && styles.pressed]}
        >
          <View style={styles.name}>
            <Text variant="subhead" numberOfLines={1} style={styles.place}>
              {place}
            </Text>
            {drop ? (
              <Text variant="caption" numberOfLines={1} style={styles.clock}>
                {drop}
              </Text>
            ) : null}
          </View>
          {inside ? <HereTime session={session} clock={!drop} /> : drop ? null : <Time from={session.startedAt} />}
        </Pressable>
        <Round
          icon={session.mic ? "mic" : "micOff"}
          label={t("mobile.phoneCall.microphone")}
          checked={session.mic}
          fill={session.mic ? withAlpha(WORDS, 0.2) : WORDS}
          ink={session.mic ? WORDS : GROUND}
          disabled={session.micBlocked}
          onPress={() => void setMic(!session.mic)}
        />
        <Round
          icon="callEnd"
          label={t("mobile.phoneCall.leave")}
          fill={light.danger}
          ink={WORDS}
          onPress={() => void leaveCall("left")}
        />
      </TextCap>
    </View>
  );
}

/**
 * Back to the call from wherever the app is; undefined with nowhere to go: its account's own sign-in. From another
 * account the app goes to the call's first, and opens it there.
 */
function useOpenCall(session: CallSession | null): (() => void) | undefined {
  const here = usePlace();
  const { signedIn } = useSession();
  const inApp = useSegments()[0] === "(app)";
  if (!session) return;
  const { callId, orgId, place } = session;
  if (inApp && signedIn) return () => router.push(`/call/${callId}`);
  // A page over the app (an invitation, the first run) goes, and what the app had open under it: an iPhone can't bring
  // the call up over a sheet that is itself coming back.
  if (place === here)
    return signedIn
      ? () =>
          leaveHeldScreens(() => {
            closeToHome();
            router.push(`/call/${callId}`);
          })
      : undefined;
  if (!signedInServers().includes(place)) return;
  return () =>
    leaveHeldScreens(() => {
      openCallNext(callId);
      void writeValue(orgValueName(place), orgId).then(() => setServer(place));
    });
}

/** The clock with what the call's own workspace knows of it, on screen: that it still rings, that it is recorded. */
function HereTime({ session, clock }: { session: CallSession; clock: boolean }) {
  const call = useSessionCall(session);
  const line = callSeats(call, roomIdentities(session.members), useMeId() ?? "");
  return (
    <>
      {isCapturing(liveRecordingOf(call)) ? (
        <View style={styles.recorded}>
          <RecordingDotSaid />
        </View>
      ) : null}
      {clock ? <Time from={clockStart(line, session.startedAt)} ringing={line.ringing} /> : null}
    </>
  );
}

function Time({ from, ringing = false }: { from: number; ringing?: boolean }) {
  const { t } = useTranslation();
  return (
    <Text variant="subhead" numberOfLines={1} style={styles.clock}>
      {ringing ? t("call.ringing") : <Clock from={from} />}
    </Text>
  );
}

/** A round control of the bar: 32 across, a finger's room around it. */
function Round({
  icon,
  label,
  checked,
  fill,
  ink,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  checked?: boolean;
  fill: string;
  ink: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <PressScale
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={checked === undefined ? "button" : "switch"}
      accessibilityLabel={label}
      accessibilityState={{ ...(checked === undefined ? {} : { checked }), disabled }}
      ripple={{ color: withAlpha(ink, 0.3), borderless: true, radius: TOOL_H / 2 }}
      style={styles.target}
      contentStyle={styles.middle}
    >
      <View style={[styles.round, { backgroundColor: fill, opacity: disabled ? 0.5 : 1 }]}>
        <Icon name={icon} size={18} color={ink} />
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { flexDirection: "row", backgroundColor: GROUND },
  words: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingLeft: SPACE[4] },
  pressed: { opacity: 0.7 },
  name: { flexShrink: 1, minWidth: 0 },
  place: { color: WORDS, fontWeight: weights.semibold },
  clock: { color: WORDS, fontVariant: ["tabular-nums"] },
  // Its red reads on no green.
  recorded: { height: SPACE[4], justifyContent: "center", borderRadius: SPACE[2], backgroundColor: WORDS },
  target: { width: CALL_BAR, height: CALL_BAR },
  middle: { alignItems: "center", justifyContent: "center" },
  round: { width: TOOL_H, height: TOOL_H, borderRadius: TOOL_H / 2, alignItems: "center", justifyContent: "center" },
});
