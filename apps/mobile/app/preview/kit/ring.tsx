import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import type { AgentLookInput } from "@/agent/looks";
import { RoundControl } from "@/features/calls/parts";
import { CallPages, RingPage } from "@/features/calls/RingPage";
import { useTour } from "@/features/preview/tour";
import { writePushFaces } from "@/features/push-faces/faces";
import { AgentAvatar, PersonAvatar, Text } from "@/ui";

const ADA: AgentLookInput = { id: "preview-agent", color: "amber", eyes: "round", accessory: "headset" };
const STEP_MS = 9000;

/**
 * Measuring builds only: the open app's ring screen (`RingPage`) for an agent, then for a person with no photo. It saves
 * that agent's face as the app saves them for its pushes, so the ring over the lock screen has it with the app closed
 * (`agentesring://start?kind=agent`).
 */
export default function PreviewKitRing() {
  const { t } = useTranslation();
  const [agent, setAgent] = useState(true);
  useEffect(() => {
    void writePushFaces({ place: "https://example.com", agents: [{ id: "preview-agent", look: ADA }], people: [] });
  }, []);
  useTour([
    { name: "ring-agent", ms: STEP_MS },
    { name: "ring-person", ms: STEP_MS, run: () => setAgent(false) },
    { name: "done", ms: 0 },
  ]);
  return (
    <CallPages>
      <RingPage
        agent={agent}
        color={agent ? ADA.color : undefined}
        face={(size) =>
          agent ? <AgentAvatar agent={ADA} size={size} /> : <PersonAvatar name="Ana Lima" size={size} />
        }
        actions={
          <>
            <RoundControl icon="callEnd" label={t("mobile.phoneCall.decline")} danger onPress={() => {}} />
            <RoundControl icon="call" label={t("mobile.phoneCall.answer")} on onPress={() => {}} />
          </>
        }
      >
        <Text variant="display2" style={styles.centred}>
          {agent ? "Ada" : "Ana Lima"}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {t("mobile.phoneCall.ringingIn", { place: "Northwind" })}
        </Text>
      </RingPage>
    </CallPages>
  );
}

const styles = StyleSheet.create({ centred: { textAlign: "center" } });
