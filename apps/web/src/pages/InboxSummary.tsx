import type { AppNotification } from "@agenteschat/client";
import { dateFormat, formatShortDate } from "@agenteschat/client/lib/format";
import { briefCounts, briefQuestion, type InboxBrief, messageSubject } from "@agenteschat/client/lib/inbox-brief";
import { excerpt } from "@agenteschat/client/lib/text";
import { Button, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { type Dir, Headline, nameOf } from "@/components/NotificationParts";
import { InboxSky } from "./InboxSky";

export function SummaryRow({
  brief,
  today,
  selected,
  narrow,
  onSelect,
}: {
  brief: InboxBrief;
  today: Date;
  selected: boolean;
  narrow: boolean;
  onSelect: () => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <Button variant="bare" className="ib-summary" aria-current={selected || undefined} onClick={onSelect}>
      <span className="ib-summary__label">
        <strong>{t("notifications.brief.title")}</strong>
        <span>{briefCounts(t, brief)}</span>
      </span>
      {narrow ? (
        <Icon name="chevronRight" size={16} tone="muted" />
      ) : (
        <span className="ib-summary__date">{formatShortDate(i18n.language, today.toISOString())}</span>
      )}
    </Button>
  );
}

interface SummaryProps {
  brief: InboxBrief;
  today: Date;
  dir: Dir;
  channelName: (id: string) => string;
  onSelect: (item: AppNotification) => void;
  onBack: () => void;
  onWaiting: () => void;
}

export function InboxSummary({ brief, today, dir, channelName, onSelect, onBack, onWaiting }: SummaryProps) {
  const { t, i18n } = useTranslation();
  const { first, pending, updates, groups } = brief;
  const row = (n: AppNotification) => {
    const question = briefQuestion(n, i18n.language);
    const subject = question?.title || messageSubject(t, n) || <Headline n={n} dir={dir} channelName={channelName} />;
    const context = question
      ? [nameOf(t, dir, n.actors[0]), question.detail].filter(Boolean).join(" · ")
      : n.kind === "approval" && n.latest.text
        ? excerpt(n.latest.text, 160)
        : n.kind === "join_request"
          ? n.source.label
          : null;
    return (
      <Button key={n.id} variant="bare" className="ib-brief__row" onClick={() => onSelect(n)}>
        {n.waiting ? (
          <span className="ib-brief__request">
            <strong>{subject}</strong>
            {context && <span>{context}</span>}
          </span>
        ) : (
          <span>{subject}</span>
        )}
        <Icon name="chevronRight" size={16} tone="faint" />
      </Button>
    );
  };

  return (
    <section className="ib-read ib-brief" aria-labelledby="ib-brief-title" data-scroll-restoration-id="inbox-summary">
      <div className="ib-brief__in">
        <Button variant="ghost" size="sm" icon="chevronLeft" className="ib-read__back" onClick={onBack}>
          {t("notifications.title")}
        </Button>
        <header className="ib-brief__cover">
          <InboxSky />
          <h2 id="ib-brief-title">{t("notifications.brief.title")}</h2>
          <span className="ib-brief__date">
            {dateFormat(i18n.language, { weekday: "long", day: "numeric", month: "long" }).format(today)}
          </span>
          {first && (
            <Button size="sm" variant="primary" wrap onClick={() => onSelect(first)}>
              {t("notifications.brief.review", { count: pending })}
              <Icon name="arrowRight" size={16} />
            </Button>
          )}
        </header>
        <div className="ib-brief__copy">
          {!first && (
            <div>
              <h3>{t("notifications.calmTitle")}</h3>
              <p>{t("notifications.noneWaiting")}</p>
            </div>
          )}
          {Array.from(groups, ([key, items]) => {
            const channel = channelName(key);
            return (
              <div key={key}>
                <h3>
                  {key === "join"
                    ? t("notifications.brief.workspace")
                    : channel
                      ? t("notifications.source.channel", { name: channel })
                      : t("notifications.brief.attention")}
                </h3>
                {items.map(row)}
              </div>
            );
          })}
          {brief.hasMoreWaiting && (
            <Button variant="ghost" size="sm" onClick={onWaiting}>
              {t("notifications.more")}
              <Icon name="arrowRight" size={16} />
            </Button>
          )}
          {updates.length > 0 && (
            <div>
              <h3>{t("notifications.brief.changed")}</h3>
              {updates.map(row)}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
