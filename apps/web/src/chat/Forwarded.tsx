import type { Forwarded } from "@agenteschat/client/lib/forward";
import { Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ClippedBody } from "@/chat/ClippedBody";
import { MessageBody } from "@/chat/MessageBody";
import { OriginalAuthor, OriginalCard, OriginalTime } from "@/chat/OriginalCard";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { Trans } from "@/i18n/Trans";

/** Whose message was passed on: "Forwarded from", their face, their name and when they wrote it. */
export function ForwardedFrom({ forwarded: f, className }: { forwarded: Forwarded; className: string }) {
  const { t } = useTranslation();
  return (
    <span className={`fwd-from ${className}`}>
      <Icon name="forward" size={14} />
      <Trans
        t={t}
        i18nKey="forward.from"
        components={{ who: <OriginalAuthor author={f.author} saved={f.authorName} /> }}
      />
      <OriginalTime at={f.createdAt} />
    </span>
  );
}

/** A message passed on (ADR 0337), whole, in a block of its own inside the one that brings it; deleted since, only that. */
export function ForwardedBlock({ id, forwarded, own }: { id: string; forwarded: Forwarded; own: boolean }) {
  const dir = useDirectory(useOrg().org.id);
  if (forwarded.deleted) return <OriginalCard own={own} gone="forward" />;
  return (
    <OriginalCard own={own}>
      <ForwardedFrom forwarded={forwarded} className="fwd__head" />
      <ClippedBody id={`${id}-f`}>
        {(clip) => (
          <MessageBody
            className={clip}
            body={forwarded.body}
            resolveMention={dir.mentionName}
            mentionTone={dir.mentionTone}
          />
        )}
      </ClippedBody>
    </OriginalCard>
  );
}
