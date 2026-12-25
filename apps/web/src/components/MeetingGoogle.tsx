import {
  type CallMeetingCard,
  type CallRecapCard,
  type MeetingGoogle,
  useMeetingGoogleOffer,
  useStartMeetingGoogle,
  useUnlinkMeetingGoogle,
} from "@agenteschat/client";
import { MEETING_PLATFORMS } from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, CloseButton, Notice, SettingRow } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import { useOrg } from "@/components/org-context";
import { oauthReturnPath } from "@/lib/desktop";
import { navigateAway } from "@/lib/navigate";
import { useToast } from "@/lib/toast";

/** Google's page, where they choose the account Lodi knows them by in meetings (ADR 0298), and back to this one. */
function useConnectMeetingGoogle() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const start = useStartMeetingGoogle();
  return {
    pending: start.isPending,
    connect: () =>
      start.mutate(
        { orgId: org.id, returnTo: oauthReturnPath(window.location.pathname + window.location.search) },
        {
          onSuccess: ({ authorizeUrl }) => {
            // The desktop app's window stays while its browser opens.
            toast.show(t("connectorUse.opening", { name: "Google" }), "neutral");
            navigateAway(authorizeUrl);
          },
          onError: (error) => toast.show(errorText(t, error), "error"),
        },
      ),
  };
}

/** On a Google Meet's card, or on its recap: Lodi can't know them there yet (`useMeetingGoogleOffer`). */
export function MeetingGoogleOffer({ card }: { card: CallMeetingCard | CallRecapCard }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { offered, close } = useMeetingGoogleOffer(card, org.id, me.user.id);
  const { pending, connect } = useConnectMeetingGoogle();
  if (!offered) return null;
  return (
    <Notice
      action={
        <Button size="sm" loading={pending} disabled={pending} onClick={connect}>
          {t("meetingGoogle.connect")}
        </Button>
      }
      close={<CloseButton label={t("island.dismiss")} disabled={pending} onClick={close} />}
    >
      {t(offered)}
    </Notice>
  );
}

/** Google Meet's row in Linked accounts: how Lodi knows them there, and the account they connect for it. */
export function MeetingGoogleRow({ google }: { google: MeetingGoogle }) {
  const { t } = useTranslation();
  const { pending, connect } = useConnectMeetingGoogle();
  const unlink = useUnlinkMeetingGoogle();
  const { name, mark } = MEETING_PLATFORMS.meet;
  return (
    <SettingRow
      id="meeting-google"
      lead={<ConnectorIcon def={{ iconUrl: mark, brandColor: null }} label={name} size="line" />}
      title={name}
      status={
        google.email
          ? t("meetingGoogle.known", { email: google.email })
          : t(google.signsIn ? "meetingGoogle.signedIn" : "meetingGoogle.none")
      }
    >
      {google.email ? (
        <Button
          size="sm"
          icon="block"
          loading={unlink.isPending}
          disabled={unlink.isPending}
          onClick={() => unlink.mutate()}
        >
          {t("surface.row.unlink")}
        </Button>
      ) : (
        <Button size="sm" icon="link" loading={pending} disabled={pending} onClick={connect}>
          {t(google.signsIn ? "meetingGoogle.another" : "connectors.connect")}
        </Button>
      )}
    </SettingRow>
  );
}
