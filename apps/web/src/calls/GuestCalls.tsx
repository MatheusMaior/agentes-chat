import { useLiveCalls } from "@agenteschat/client";
import { seatedIn } from "@agenteschat/client/lib/call-seat";
import { Icon } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { RowLabel } from "@/components/SidebarLines";
import { useCallState, useCalls } from "./CallProvider";
import { useCallName } from "./CallTile";
import { StripFaces } from "./ConversationCall";

/**
 * The sidebar's rows of the direct calls I am a guest in and out of now: their conversation is on no list of mine, so
 * this is the way back in while they go on. Nothing without one.
 */
export function GuestCalls() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const calls = useCalls();
  const name = useCallName();
  const here = useCallState((s) => (s.callId !== null || s.status === "connecting" ? s.channelId : null));
  const live = useLiveCalls(org.id, Boolean(calls?.available)).data;
  const rows = (live ?? []).filter((c) => c.guest && c.state === "live" && c.channelId !== here);
  if (!calls?.available || rows.length === 0) return null;
  return (
    <div className="sidebar__block" data-section="guest-calls">
      <div className="sidebar__group">
        {rows.map((call) => {
          const there = seatedIn(call, me.user.id);
          const who = there.map((p) => name(p.kind, p.id));
          return (
            <Link
              key={call.id}
              to="/org/$orgId/call/$channelId"
              params={{ orgId: org.id, channelId: call.channelId }}
              className="sidebar__item call-guestrow"
              aria-label={`${t("call.join")}: ${t("call.guestName")}`}
              title={[t("call.guestName"), who.join(", ")].filter(Boolean).join(": ")}
              onClick={() => void calls.start(call.channelId)}
            >
              <span className="call-guestrow__name">
                <Icon name="call" size={16} className="call-guestrow__icon" />
                <RowLabel>{t("call.guestName")}</RowLabel>
              </span>
              <span className="call-guestrow__end">
                <StripFaces faces={there} />
                <span className="call-guestrow__join">{t("call.join")}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
