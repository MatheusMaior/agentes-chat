import type { Message, TeamCheck } from "@agenteschat/client";
import { targetKind, teamChecksOf } from "@agenteschat/client/lib/team-checks";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { EventPill, EventPillAction, EventPillText, type IconName, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { agoOf } from "../agents/logic";
import { agoText } from "../agents/work";
import { chatHref } from "../links/logic";
import { boldRuns } from "./actions";
import { useCardTop } from "./look";

const ICONS: Record<ReturnType<typeof targetKind>, IconName> = {
  email: "mail",
  phone: "chat",
  code: "code",
  url: "globe",
  other: "reply",
};

/**
 * Team actions (ADR 0064) on the phone: under an agent's reply, what it didn't do because the team
 * already had (the same address, number, page or pull request), whose action it found and Ver, which
 * opens that conversation. The conversation's automatic line (`EventPill`), as the web's: what it found and where
 * open under it.
 */
export function TeamChecks({ message: m }: { message: Message }) {
  const list = teamChecksOf(m.meta, m.author.id);
  // Lines under the message's words: the body's card gap above them, as every card in a message.
  const cardTop = useCardTop();
  if (m.author.type !== "agent" || list.length === 0) return null;
  return (
    <View style={[styles.list, cardTop]}>
      {list.map((c) => (
        <Row key={c.id} check={c} />
      ))}
    </View>
  );
}

function Row({ check }: { check: TeamCheck }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const match = check.matches[0];
  const target = check.targets[0] ?? "";
  if (!match) return null;
  const when = agoText(t, agoOf(match.at, Date.now()));
  const key = !match.agentId ? "teamChecks.someone" : "teamChecks.teammate";
  const runs = boldRuns(t(key as "teamChecks.teammate", { target, when, who: match.agentName ?? "" }) as string);
  const detail = [match.summary, match.channelName ? t("teamChecks.inChannel", { channel: match.channelName }) : null]
    .filter(Boolean)
    .join(" · ");
  const channelId = match.channelId;
  return (
    <EventPill
      mark={ICONS[targetKind(target)]}
      actions={[
        channelId ? (
          <EventPillAction key="open" label={t("teamChecks.open")} onPress={() => router.push(chatHref(channelId))} />
        ) : null,
        detail ? (
          <EventPillAction
            key="show"
            label={open ? t("chat.notice.hide") : t("chat.notice.show")}
            expanded={open}
            onPress={() => setOpen(!open)}
          />
        ) : null,
      ]}
      below={
        open && detail ? (
          <EventPillText>
            <Text variant="footnote" tone="muted">
              {detail}
            </Text>
          </EventPillText>
        ) : null
      }
    >
      {runs.map((r, i) =>
        r.bold ? (
          <Text key={String(i)} variant="small" tone="ink" style={styles.bold}>
            {r.text}
          </Text>
        ) : (
          r.text
        ),
      )}
    </EventPill>
  );
}

const styles = StyleSheet.create({
  list: { gap: 8 },
  bold: { fontWeight: "600" },
});
