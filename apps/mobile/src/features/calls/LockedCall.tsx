import { errorText } from "@agenteschat/client/lib/errors";
import { playSound } from "@agenteschat/client/lib/sounds";
import { useEffect, useRef, useState } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { BackHandler, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { setupI18n } from "@/providers/i18n";
import { ACT_LINE, Button, Notice, SheetSurface, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { ThemeProvider } from "@/ui/theme";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { readRing } from "./decline";
import { answerLocked, watchRecording } from "./locked";
import { agentIdentity, CALL_END_WORDS, callClock, callDropWords, onTheFloor, personIdentity } from "./logic";
import { RoundControl } from "./parts";
import { RecordingMark } from "./RecordingMark";
import { BUTTONS_WIDE } from "./RingPage";
import { SoundControl } from "./SoundControl";
import {
  type CallSession,
  callNow,
  forgetCall,
  holdCallInFront,
  leaveCall,
  markActive,
  noteOngoing,
  reconnectCall,
  setMic,
  useCallSession,
} from "./session";
import { declineLocked, hideLocked, leaveLocked, openUnlocked, useLockedPage } from "./system-ring";

/** What Android hands over: the ring's push, who calls, and from which workspace where the push names it. */
export interface LockedCallProps {
  push?: string;
  name?: string;
  caller?: string;
  agent?: boolean;
  workspace?: string;
}

/** How long the end of the call, or why it didn't start, stays before the lock screen comes back. */
const ENDED_MS = 3_000;

/** What "Still here?" and the buttons take under the words, at the system's own text size, with all it says. */
const ASKING_ROOM = 300;
/** And the least they take, whatever the size of the text: with less, one line stays under the name. */
const ASKING_ROOM_MIN = 250;

const i18n = setupI18n();

/**
 * A call answered on a locked phone, over its lock screen (Android's `LockedCallActivity`, ADR 0298): a root of its own
 * with this call and nothing else of the app, no list, name or word of any conversation, nor who else is in it. Once
 * the phone is unlocked the app's own page of the call takes over. Who is on it, their face in their sky, is the ring's
 * own, which Android goes on drawing behind and above this (`RingScene.kt`): this root starts under their name and has
 * no ground.
 */
export function LockedCall(props: LockedCallProps) {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <I18nextProvider i18n={i18n}>
          <SheetSurface>{props.push ? <Call {...props} /> : null}</SheetSurface>
        </I18nextProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function Call({ push, name = "", caller = "", agent = false, workspace }: LockedCallProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { colors, shadows } = useTheme();
  const { callId = "" } = readRing(push);
  const session = useCallSession();
  const mine = session?.callId === callId ? session : null;
  const [failed, setFailed] = useState<string | null>(null);
  const gone = useRef(false);
  const goes = () => {
    if (gone.current) return;
    gone.current = true;
    // No call began here: to the server this person is on their way, or still being called.
    if (push && callNow()?.callId !== callId) declineLocked(push);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: answered once, as it opens.
  useEffect(() => {
    answerLocked(readRing(push), () => gone.current).catch((error) => setFailed(errorText(t, error, i18n.language)));
    return () => {
      goes();
      forgetCall();
    };
  }, []);
  const on = mine !== null && mine.status !== "ended";
  const over = failed !== null || mine?.status === "ended";
  useEffect(() => {
    if (!over) return;
    const gone = setTimeout(leaveLocked, ENDED_MS);
    return () => clearTimeout(gone);
  }, [over]);
  const startedAt = mine?.startedAt ?? 0;
  useEffect(() => {
    if (on) noteOngoing(name, startedAt, caller);
  }, [on, name, startedAt, caller]);
  const { front, unlocked } = useLockedPage();
  const isFront = useRef(front);
  isFront.current = front;
  // Heard before the app's own pages behind this one, and after what opens over it (the list of outputs). Behind, the
  // app may be in front, whose Back it is.
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (isFront.current) hideLocked();
      return isFront.current;
    });
    return () => back.remove();
  }, []);
  useEffect(() => (on && front ? holdCallInFront(callId, { overLock: true }) : undefined), [on, front, callId]);
  const joined = on && mine.status !== "connecting";
  // Not while it connects: this page gone, the join it waits for is given up.
  useEffect(() => {
    if (joined && unlocked) openUnlocked();
  }, [joined, unlocked]);
  const recordingSince = useRecording(push, joined);
  const asked = mine?.idle === "prompt";
  useEffect(() => {
    if (asked) playSound("attention");
  }, [asked]);

  const who = agent ? agentIdentity(caller) : personIdentity(caller);
  const connected = joined && mine.status === "connected" && !mine.onHold;
  const floor = connected ? onTheFloor(mine.members, mine.me) : null;
  const does = floor && floor.id === caller && (floor.kind === "agent") === agent ? floor.does : null;
  const count = joined ? othersThanUs(mine, who) : 0;
  const place = [workspace, count ? t("call.people", { count }) : null].filter(Boolean).join(", ");
  const asks = !over && (mine?.status === "lost" || asked || (connected && mine.micTrouble !== null));
  const grows = asks ? CHROME_MAX_SCALE : undefined;
  const { fontScale } = useWindowDimensions();
  const [tall, setTall] = useState({ page: 0, words: 0 });
  // Measured while nothing is asked, so what it asks comes as it stays.
  const room = tall.page > 0 ? tall.page - tall.words : Number.POSITIVE_INFINITY;
  const short = room < ASKING_ROOM * Math.min(fontScale, CHROME_MAX_SCALE);
  const oneLine = asks && room < ASKING_ROOM_MIN;
  const dropWords = over
    ? CALL_END_WORDS[mine?.end ?? "ended"]
    : callDropWords(mine?.status ?? "connecting", mine?.onHold);
  const state = failed ?? (dropWords && t(dropWords));
  return (
    <View
      style={[styles.page, { paddingBottom: insets.bottom }]}
      onTouchStart={markActive}
      onLayout={(e) => setTall((was) => ({ ...was, page: e.nativeEvent.layout.height }))}
    >
      {/* In focus, on a phone with keys, Android would shade all of it. */}
      <ScrollView
        alwaysBounceVertical={false}
        focusable={false}
        contentContainerStyle={styles.words}
        onContentSizeChange={(_, words) => (asks ? undefined : setTall((was) => ({ ...was, words })))}
      >
        <View>
          {/* Read out as they change, which the clock would be each second, and who speaks over their own voice. */}
          <View accessibilityLiveRegion="polite">
            {state ? (
              <Text variant="callout" tone="muted" maxFontSizeMultiplier={grows} style={styles.centred}>
                {state}
              </Text>
            ) : null}
          </View>
          {state || (oneLine && recordingSince) ? null : (
            <Text variant="callout" tone="muted" maxFontSizeMultiplier={grows} style={[styles.centred, styles.figures]}>
              {does ? t(`mobile.phoneCall.${does}`, { name }) : <Clock from={startedAt} />}
            </Text>
          )}
        </View>
        {place && !over && !oneLine ? (
          <Text variant="subhead" tone="muted" maxFontSizeMultiplier={grows} style={styles.centred}>
            {place}
          </Text>
        ) : null}
        {recordingSince && !over ? <RecordingMark startedAt={recordingSince} maxFontSizeMultiplier={grows} /> : null}
      </ScrollView>
      {/* By the buttons, whole whatever the size of the text: on a small phone the words over it give their room. */}
      <View style={styles.asks}>
        {over ? null : mine?.status === "lost" ? (
          <Button variant="primary" wide label={t("call.problem.tryAgain")} onPress={reconnectCall} />
        ) : asked ? (
          <View
            accessibilityLiveRegion="polite"
            style={[styles.card, short && styles.line, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}
          >
            <Text
              variant="title"
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              accessibilityLabel={
                short
                  ? t("common.joinSentences", {
                      a: t("mobile.phoneCall.stillHereTitle"),
                      b: t("mobile.phoneCall.stillHereText"),
                    })
                  : undefined
              }
              style={short && ACT_LINE.text}
            >
              {t("mobile.phoneCall.stillHereTitle")}
            </Text>
            {short ? null : (
              <Text variant="subhead" tone="muted" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                {t("mobile.phoneCall.stillHereText")}
              </Text>
            )}
            <Button
              variant="primary"
              size={short ? "sm" : "md"}
              wide={!short}
              label={t("mobile.phoneCall.stay")}
              onPress={markActive}
            />
          </View>
        ) : connected && mine.micTrouble ? (
          <Notice
            tone="danger"
            icon="micOff"
            action={{ label: t("call.problem.tryAgain"), onPress: reconnectCall }}
            style={styles.notice}
          >
            <Text variant="small" tone="ink2" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {t(`call.micTrouble.${mine.micTrouble}`)}
            </Text>
          </Notice>
        ) : null}
      </View>
      {over ? null : (
        <View style={styles.controls}>
          <RoundControl
            icon={mine?.mic === false ? "micOff" : "mic"}
            label={t("mobile.phoneCall.microphone")}
            checked={mine?.mic ?? true}
            on={mine?.mic === false}
            disabled={!mine || mine.micBlocked}
            onPress={() => void setMic(!mine?.mic)}
          />
          <SoundControl disabled={!joined} />
          <RoundControl
            icon="callEnd"
            label={t("mobile.phoneCall.leave")}
            danger
            onPress={() => {
              goes();
              // Not a call this one was about to take the place of.
              if (mine) void leaveCall("left");
              leaveLocked();
            }}
          />
        </View>
      )}
    </View>
  );
}

/** How many are in the call, where it isn't just the caller and me: that much their face says. */
function othersThanUs({ members, me }: CallSession, caller: string): number {
  const usTwo = members.length === 2 && members.every((m) => m.identity === me || m.identity === caller);
  return usTwo ? 0 : members.length;
}

/** Since when the call records, or null. Heard too, once it starts or stops here: at the ear nobody sees the mark. */
function useRecording(push: string | undefined, on: boolean): string | null {
  const [since, setSince] = useState<string | null>(null);
  const last = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!on) return;
    return watchRecording(readRing(push), (next) => {
      const was = last.current;
      last.current = next;
      setSince(next);
      if (was !== undefined && Boolean(was) !== Boolean(next)) playSound(next ? "recordingStart" : "recordingStop");
    });
  }, [push, on]);
  return since;
}

/** Not `useNow`, which stops with the app away: it is, though its call is on screen. */
function Clock({ from }: { from: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);
  return callClock(Math.max(0, now - from));
}

const styles = StyleSheet.create({
  // What has no room over the buttons goes up over the name, never under them.
  page: { flex: 1, justifyContent: "flex-end" },
  words: { alignItems: "center", gap: SPACE[1], paddingHorizontal: SPACE[6], paddingBottom: SPACE[4] },
  centred: { textAlign: "center" },
  figures: { fontVariant: ["tabular-nums"] },
  asks: {
    alignSelf: "center",
    width: "100%",
    maxWidth: BUTTONS_WIDE,
    paddingHorizontal: SPACE[6],
    paddingBottom: SPACE[4],
  },
  card: { borderRadius: SPACE[4], padding: SPACE[4], gap: SPACE[2] },
  line: { ...ACT_LINE.row, alignItems: "center" },
  notice: { marginBottom: 0 },
  controls: {
    flexDirection: "row",
    justifyContent: "space-around",
    alignSelf: "center",
    width: "100%",
    maxWidth: BUTTONS_WIDE,
    paddingBottom: SPACE[8],
  },
});
