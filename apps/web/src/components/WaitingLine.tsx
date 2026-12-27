import type { WaitingItem } from "@agenteschat/client";
import { useWaitOrigin, useWaitSelection } from "@agenteschat/client/lib/conversation-waits";
import {
  type ConversationApproval,
  type ConversationWait,
  waitingBarOf,
  waitingOpen,
} from "@agenteschat/client/lib/waiting";
import { Button, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useNotificationHref } from "@/components/NotificationOpen";
import { useOrg } from "@/components/org-context";
import { WaitMark } from "@/components/RequestCard";
import { useDockState, useRequestDock } from "@/components/RequestDock";
import { useDirectory } from "@/hooks/useDirectory";
import { TYPED_VALUES } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import { inPlaceClick } from "@/lib/navigate";

/** The source is separate from the decision. Only the card in front reads its thread. */
export function ApprovalSource({ item, onSee }: { item: ConversationApproval; onSee: (item: WaitingItem) => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dock = useDockState(useRequestDock());
  const origin = useWaitOrigin(
    org.id,
    dock.front === item.review.id ? item : undefined,
    t("threads.dm"),
    t("channel.deleted"),
  );
  const href = useNotificationHref();
  // Beside the card's own "See details": the link says what it opens.
  const label = item.fromThread ? t("threads.open") : t("followUps.see");
  return (
    <a
      className="wait-review__thread"
      href={href(waitingOpen(item), org.id)}
      onClick={(event) => inPlaceClick(event, () => onSee(item))}
      aria-label={[label, origin].filter(Boolean).join(" · ")}
      title={origin}
    >
      {item.fromThread && <Icon name="thread" size={14} inline />} {origin || label}
    </a>
  );
}

/** A request without a card in the dock still links to its original message. */
export function WaitingLine({
  items,
  onSee,
}: {
  items: readonly ConversationWait[];
  onSee: (item: WaitingItem) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const { current: item, next } = useWaitSelection(items);
  const origin = useWaitOrigin(org.id, item, t("threads.dm"), t("channel.deleted"));
  const href = useNotificationHref();
  if (!item) return null;
  const bar = waitingBarOf(item);
  const agent = bar ? dir.anyAgent(bar.agentId) : undefined;
  const name = agent?.name ?? t("channel.unknownAgent");
  const avatar = agent && (
    <span aria-hidden="true">
      <AgentAvatar agentId={agent.id} size="xs" name={name} state="waiting" />
    </span>
  );
  const request = bar ? (
    <Trans i18nKey={`ask.bar.${bar.kind}` as const} values={{ name }} components={{ b: <b /> }} {...TYPED_VALUES} />
  ) : (
    <b>{t("ask.bar.here", { count: items.length })}</b>
  );
  const more = next && (
    <Button variant="ghost" size="sm" aria-label={t("ask.dock.next")} title={t("ask.dock.next")} onClick={next}>
      <span className="ac-typing__more">{t("ask.bar.more", { count: items.length - 1 })}</span>
      <Icon name="chevronRight" size={14} />
    </Button>
  );
  const target = href(waitingOpen(item), org.id);
  const open = (event: React.MouseEvent) => inPlaceClick(event, () => onSee(item));
  const line = (
    <>
      {avatar && (
        <span className="ac-typing__avatars" aria-hidden="true">
          <span className="ac-typing__tok">{avatar}</span>
        </span>
      )}
      <WaitMark />
      <span className="wait-line__words">
        <span className="ac-typing__text">
          <span className="wait-line__status">
            {request}
            {bar?.what && (
              <span className="wait-line__summary">
                <span className="ac-typing__about-dot"> · </span>
                {bar.what}
              </span>
            )}
          </span>
        </span>
        {origin && (
          <span className="wait-line__place">
            {item.fromThread && <Icon name="thread" size={14} />}
            <span className="ac-typing__text wait-line__origin" title={origin}>
              {origin}
            </span>
          </span>
        )}
      </span>
    </>
  );
  return (
    <div className="ac-typing" aria-live="polite" data-active="true" data-ask="true">
      {item.fromThread || item.fromChannel !== undefined ? (
        <a className="wait-line" href={target} onClick={open}>
          {line}
          <span className="wait-line__action">
            <span className="ac-typing__sep" aria-hidden="true" />
            <span className="ac-typing__see">{item.fromThread ? t("threads.open") : t("ask.bar.see")}</span>
          </span>
        </a>
      ) : (
        <>
          {line}
          <span className="ac-typing__sep" aria-hidden="true" />
          <Button variant="bare" className="ac-typing__see" onClick={() => onSee(item)}>
            {t("ask.bar.see")}
          </Button>
        </>
      )}
      {more}
    </div>
  );
}
