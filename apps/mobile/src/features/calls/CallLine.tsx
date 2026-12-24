import { callSeats } from "@agenteschat/client/lib/call-seat";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { IconButton, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { rippleOf } from "@/ui/ripple";
import { AgentFace } from "../shared/Face";
import { useDirectory, useMeId } from "../shared/hooks";
import { useCallPlace } from "./entry";
import { callClock, callDropWords, identityOf, roomIdentities } from "./logic";
import { useCall } from "./queries";
import { RecordingDotSaid } from "./RecordingMark";
import { isCapturing, liveRecordingOf } from "./recording";
import { type CallSession, leaveCall, setMic, useCallSession } from "./session";

const ANDROID = Platform.OS === "android";

/** The call this phone is in, while it is on: the line over the tabs shows it ahead of the agents' work. */
export function useCallOn(): CallSession | null {
  const session = useCallSession();
  return session && session.status !== "ended" ? session : null;
}

/**
 * The call while browsing, in the work line's place over the tabs (`WorkAlong`): where it is and who speaks or how long
 * it has gone on, the microphone and Leave. A tap brings the call back. `inline`: the short copy beside iOS 26's folded
 * tab bar, the clock alone.
 */
export function CallLine({ session, inline = false }: { session: CallSession; inline?: boolean }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const dir = useDirectory();
  const place = useCallPlace(session.channelId, session.guest);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const speaker = session.members.find((m) => m.speaking && m.identity !== session.me);
  const who = speaker ? identityOf(speaker.identity) : null;
  const agentId = who?.kind === "agent" ? who.id : null;
  // A dropped call says so in place of its clock: the line never looks like a call going on as usual.
  const drop = callDropWords(session.status);
  const call = useCall(session.callId).data;
  const line = callSeats(call, roomIdentities(session.members), useMeId() ?? "");
  const clock = drop
    ? t(drop)
    : line.ringing
      ? t("call.ringing")
      : callClock(Date.now() - (line.since ? Date.parse(line.since) : session.startedAt));
  const recording = isCapturing(liveRecordingOf(call));
  const words =
    who && session.status === "connected"
      ? t("mobile.phoneCall.speaking", { name: dir.nameOf({ type: who.kind, id: who.id }) })
      : clock;
  return (
    <Pressable
      onPress={() => router.push(`/call/${session.callId}`)}
      accessibilityRole="button"
      accessibilityLabel={t("mobile.phoneCall.returnToCallIn", { place })}
      android_ripple={rippleOf(colors.ripple)}
      style={({ pressed }) => [styles.row, inline && styles.inline, pressed && !ANDROID && styles.pressed]}
    >
      {recording ? <RecordingDotSaid /> : null}
      {agentId ? <AgentFace agentId={agentId} size={24} live={false} /> : null}
      <View style={styles.words}>
        {inline ? (
          <Text variant="subhead" numberOfLines={1}>
            {clock}
          </Text>
        ) : (
          <Text variant="subhead" numberOfLines={1}>
            {`${place} · ${words}`}
          </Text>
        )}
      </View>
      {inline ? null : (
        <>
          <IconButton
            small
            icon={session.mic ? "mic" : "micOff"}
            label={t(session.mic ? "mobile.phoneCall.mute" : "mobile.phoneCall.unmute")}
            disabled={session.micBlocked || session.status === "connecting"}
            onPress={() => void setMic(!session.mic)}
          />
          <IconButton small icon="callEnd" label={t("mobile.phoneCall.leave")} onPress={() => void leaveCall("left")} />
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: ANDROID ? SPACE[4] : SPACE[2],
    paddingHorizontal: SPACE[4],
  },
  inline: { paddingHorizontal: SPACE[3], gap: SPACE[2] },
  pressed: { opacity: 0.6 },
  words: { flex: 1, minWidth: 0 },
});
