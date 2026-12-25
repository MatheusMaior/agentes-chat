import {
  type CallMeetingCard,
  type CallRecapCard,
  useMeetingGoogle,
  useMeetingGoogleOffer,
  useUnlinkMeetingGoogle,
} from "@agenteschat/client";
import { MEETING_PLATFORMS } from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GroupedList, GroupedRow, haptics, IconButton, Notice, rowFace, Text, useToast } from "@/ui";
import { BUTTON_SIZES } from "@/ui/Button";
import { SPACE } from "@/ui/rhythm";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { useConnectActions } from "../connectors/connect";
import { useMeId, useOrgId } from "../shared/hooks";

/** Google's page, where they choose the account Lodi knows them by in meetings (ADR 0298), over this screen. */
function useConnectMeetingGoogle() {
  const { t } = useTranslation();
  const toast = useToast();
  const { meetingGoogle } = useConnectActions();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    connect: async () => {
      setBusy(true);
      const end = await meetingGoogle();
      setBusy(false);
      if (end.kind === "failed") {
        haptics.error();
        toast({ title: end.text, icon: "x" });
      } else if (end.kind === "done") {
        haptics.success();
        toast({ title: t("meetingGoogle.connected") });
      }
    },
  };
}

/** On a Google Meet's card, or on its recap: Lodi can't know them there yet (`useMeetingGoogleOffer`). */
export function MeetingGoogleOffer({ card }: { card: CallMeetingCard | CallRecapCard }) {
  const { offered, close } = useMeetingGoogleOffer(card, useOrgId(), useMeId());
  return offered ? <Offer says={offered} onClose={close} /> : null;
}

function Offer({ says, onClose }: { says: "meetingGoogle.offer" | "meetingGoogle.after"; onClose: () => void }) {
  const { t } = useTranslation();
  const { busy, connect } = useConnectMeetingGoogle();
  return (
    <Notice
      icon="link"
      style={styles.offer}
      action={{ label: t("meetingGoogle.connect"), loading: busy, onPress: () => void connect() }}
    >
      <View style={styles.line}>
        <Text variant="small" tone="ink2" style={styles.words}>
          {t(says)}
        </Text>
        <View style={styles.close}>
          <IconButton icon="x" small label={t("island.dismiss")} disabled={busy} onPress={onClose} />
        </View>
      </View>
    </Notice>
  );
}

/** Google Meet's row in Linked accounts, as on the web: how Lodi knows them there, and the account they connect for it. */
export function MeetingGoogleRow() {
  const { t } = useTranslation();
  const toast = useToast();
  const google = useMeetingGoogle().data;
  const unlink = useUnlinkMeetingGoogle();
  const { busy, connect } = useConnectMeetingGoogle();
  if (!google?.available) return null;
  const { name, mark } = MEETING_PLATFORMS.meet;
  return (
    <GroupedList>
      <GroupedRow
        media
        leading={<ConnectorIcon def={{ iconUrl: mark, brandColor: null }} label={name} size={rowFace(30)} />}
        label={name}
        labelLines={0}
        status={
          google.email
            ? t("meetingGoogle.known", { email: google.email })
            : t(google.signsIn ? "meetingGoogle.signedIn" : "meetingGoogle.none")
        }
        subLines={0}
        action={
          google.email
            ? {
                label: t("surface.row.unlink"),
                disabled: unlink.isPending,
                onPress: () =>
                  unlink.mutate(undefined, {
                    onSuccess: () => haptics.success(),
                    onError: (error) => toast({ title: errorText(t, error), icon: "x" }),
                  }),
              }
            : {
                label: t(google.signsIn ? "meetingGoogle.another" : "connectors.connect"),
                disabled: busy,
                onPress: () => void connect(),
              }
        }
      />
    </GroupedList>
  );
}

const styles = StyleSheet.create({
  offer: { marginBottom: 0 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  words: { flex: 1, minWidth: 0 },
  // The small button's height on the words' first line (20), without growing it.
  close: { marginVertical: -(BUTTON_SIZES.sm.height - 20) / 2 },
});
