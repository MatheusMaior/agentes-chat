import { type AppNotification, type Approval, useChannels } from "@agenteschat/client";
import { approvalDoing } from "@agenteschat/client/lib/approval-words";
import { briefCounts, briefQuestion, type InboxBrief, messageSubject } from "@agenteschat/client/lib/inbox-brief";
import { excerpt } from "@agenteschat/client/lib/text";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Button, Row, SectionHeader, Sheet, SheetBar } from "@/ui";
import { useOrgId } from "../shared/hooks";
import { approvalDoingLine, joinRequestLine } from "./logic";
import { useNoticeTitle } from "./noticeTitle";

function SummaryItem({
  item,
  approval,
  onPress,
}: {
  item: AppNotification;
  approval: Approval | undefined;
  onPress: () => void;
}) {
  const { t, i18n } = useTranslation();
  const notice = useNoticeTitle(item);
  const question = briefQuestion(item, i18n.language);
  const join = item.kind === "join_request";
  const subject = join
    ? joinRequestLine(t, item).text
    : approval
      ? approvalDoingLine(t, notice.names, approvalDoing(t, approval, i18n.language), i18n.language).whole
      : item.kind === "approval"
        ? t("notifications.source.approval")
        : question?.title || messageSubject(t, item) || notice.title;
  const context = question
    ? [notice.names, question.detail].filter(Boolean).join(" · ")
    : item.kind === "approval" && item.latest.text
      ? excerpt(item.latest.text, 160)
      : join
        ? item.source.label
        : undefined;
  return <Row title={subject} titleLines={0} subtitle={context} subtitleLines={0} chevron onPress={onPress} />;
}

/** A read-only overview. Close the native sheet before pushing a question or presenting an approval sheet. */
export function ActivitySummary({
  brief,
  approvals,
  onSelect,
  onWaiting,
}: {
  brief: InboxBrief;
  approvals: Map<string, Approval>;
  onSelect: (item: AppNotification) => void;
  onWaiting: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const afterClose = useRef<(() => void) | null>(null);
  const channels = useChannels(useOrgId());
  const close = () => setOpen(false);
  const visit = (next: () => void) => {
    afterClose.current = next;
    close();
  };
  const onGone = () => {
    const run = afterClose.current;
    afterClose.current = null;
    run?.();
  };
  const row = (item: AppNotification) => (
    <SummaryItem
      key={item.id}
      item={item}
      approval={item.source.approvalId ? approvals.get(item.source.approvalId) : undefined}
      onPress={() => visit(() => onSelect(item))}
    />
  );
  const first = brief.first;
  const title = t("notifications.brief.title");
  return (
    <>
      <Row title={title} subtitle={briefCounts(t, brief)} subtitleLines={2} chevron onPress={() => setOpen(true)} />
      <Sheet open={open} onClose={close} onGone={onGone} header={<SheetBar title={title} onClose={close} />}>
        {first ? (
          <Button
            variant="primary"
            label={t("notifications.brief.review", { count: brief.pending })}
            onPress={() => visit(() => onSelect(first))}
          />
        ) : (
          <SectionHeader title={t("notifications.noneWaiting")} />
        )}
        {Array.from(brief.groups, ([key, items]) => {
          const channel = channels.data?.find((c) => c.id === key);
          return (
            <View key={key}>
              <SectionHeader
                title={
                  key === "join"
                    ? t("notifications.brief.workspace")
                    : channel
                      ? t("notifications.source.channel", { name: channel.name })
                      : t("notifications.brief.attention")
                }
              />
              {items.map(row)}
            </View>
          );
        })}
        {brief.hasMoreWaiting ? (
          <Button label={t("notifications.more")} variant="secondary" onPress={() => visit(onWaiting)} />
        ) : null}
        {brief.updates.length ? (
          <View>
            <SectionHeader title={t("notifications.brief.changed")} />
            {brief.updates.map(row)}
          </View>
        ) : null}
      </Sheet>
    </>
  );
}
