import { useChannelName, useInCallWhere } from "@agenteschat/client";
import { inCallWords } from "@agenteschat/client/lib/call-card";
import { cx, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { StatusLine } from "@/components/Presence";

/**
 * "In a call", or "In a call in #standup" when the call is in a channel the reader may see (never a DM's), or "In the
 * call" in that channel's own list (`here`), for a member row or a profile card. Null when they aren't in a call.
 */
export function useInCallLine(kind: "person" | "agent", id: string, here?: string): string | null {
  const { t } = useTranslation();
  const { org } = useOrg();
  const where = useInCallWhere(org.id, kind, id);
  const channel = useChannelName(org.id, where?.channelId);
  if (!where) return null;
  return inCallWords(t, where, channel, here);
}

/** The in-call line under a name: the call's icon in the live colour, then `useInCallLine`'s words. */
export function InCallLine({ text, className }: { text: string; className?: string }) {
  return <StatusLine icon="call" text={text} className={cx("status-line--call", className)} />;
}

/** On a profile card, under the name and the person's or agent's own line: the call they are in. */
export function InCallNote({ kind, id }: { kind: "person" | "agent"; id: string }) {
  const inCall = useInCallLine(kind, id);
  if (!inCall) return null;
  return (
    <div className="profile-card__status profile-card__status--call ac-iconline">
      <span className="profile-card__status-emoji" aria-hidden="true">
        <Icon name="call" size={16} />
      </span>
      <span>{inCall}</span>
    </div>
  );
}
