import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import { signedInServers, usePlace } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { Button, Text } from "@/ui";
import { closeToHome, router } from "@/ui/navigation";
import { openWorkspace } from "../server";
import { leaveHeldScreens } from "../shared/hold-screen";
import { openCallNext } from "./entry";
import { callDropWords } from "./logic";
import { CallMark, Clock, MicControl, RoundControl } from "./parts";
import { RingPage } from "./RingPage";
import { SoundControl } from "./SoundControl";
import { type CallSession, callNow, leaveCall, reconnectCall } from "./session";

/**
 * The call this phone is in, opened with another workspace, account or server on screen: the app goes to the call's
 * first, and the call opens there. Until then, and where the person stays (something not saved asks about itself first),
 * it is this: what the call itself knows, and its controls.
 */
export function CallElsewhere({ session, goes }: { session: CallSession; goes: boolean }) {
  const { t } = useTranslation();
  const { orgs, setOrgId } = useOrg();
  const here = usePlace();
  const { callId, orgId, place } = session;
  // Signed out of there, or no longer in that workspace: nowhere to go.
  const opens = place === here ? orgs.some((o) => o.id === orgId) : signedInServers().includes(place);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once, as it opens.
  useEffect(() => {
    if (!goes || !opens) return;
    leaveHeldScreens(() => {
      const now = callNow();
      if (now?.callId !== callId || now.status === "ended") return;
      if (place !== here) {
        openCallNext(callId);
        return void openWorkspace(place, orgId);
      }
      setOrgId(orgId);
      closeToHome();
      // Not the address that opened this: the same one so soon is taken for a double tap (`pushOnce`).
      router.push(`/call/${callId}?moved=1`);
    });
  }, []);
  const drop = callDropWords(session.status, session.onHold);
  return (
    <RingPage
      agent={false}
      rings={false}
      face={(size) => <CallMark face={session.face} size={size} />}
      actions={
        <>
          <MicControl session={session} />
          <SoundControl disabled={session.status === "connecting"} />
          <RoundControl
            icon="callEnd"
            label={t("mobile.phoneCall.leave")}
            danger
            onPress={() => void leaveCall("left")}
          />
        </>
      }
    >
      <Text variant="display2" style={styles.centred}>
        {session.name || t("mobile.phoneCall.ongoing")}
      </Text>
      <Text variant="callout" tone="muted" style={[styles.centred, styles.clock]}>
        {drop ? t(drop) : <Clock from={session.startedAt} />}
      </Text>
      {session.status === "lost" ? (
        <Button variant="primary" wide label={t("call.problem.tryAgain")} onPress={reconnectCall} />
      ) : null}
    </RingPage>
  );
}

const styles = StyleSheet.create({
  centred: { textAlign: "center" },
  clock: { fontVariant: ["tabular-nums"] },
});
