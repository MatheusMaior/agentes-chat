import {
  type Agent,
  type AgentEmailItem,
  ApiError,
  keys,
  useAgentEmailSettings,
  useAgentEmailThread,
} from "@agenteschat/client";
import { editsAgent, mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatBytes } from "@agenteschat/client/lib/files";
import { formatShortDate, isolate } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { breaksAfterAt, isEmail, sentLine, sentText, visibleText } from "@agenteschat/client/lib/text";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedList,
  LineIcon,
  MEDIA_ROW,
  MediaRow,
  Notice,
  PersonAvatar,
  SkeletonList,
  Text,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useOpenDm } from "../new/useOpenDm";
import { Gap, SettingsPage } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useRefetchOnReturn, useWhen } from "../shared/hooks";
import { NoAgentEmail, useCopyAddress } from "./AgentEmailScreen";
import { type EmailNames, itemMarks, senderOf, unansweredLine } from "./agent-email";

/** Opens one conversation of an agent's email. */
export const openAgentEmailThread = (id: string, thread: string) =>
  router.push({ pathname: "/agent-email-thread/[id]", params: { id, thread } });

/**
 * One conversation of an agent's email (ADR 0333), the oldest email first: who wrote, to whom and when, its words, its
 * files' names, and how each of the agent's own went out. What strangers wrote is drawn as plain text: no HTML, no
 * live link, no picture, the characters that turn a text's direction written out. "Ask Ada about this" opens our
 * conversation with it, the message begun with who the emails are with and when: none of the stranger's words, which
 * would go to the agent as the person's own.
 */
export function AgentEmailThreadScreen({ id, thread: threadId }: { id: string; thread: string }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const qc = useQueryClient();
  const dir = useDirectory();
  const agent = dir.agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const thread = useAgentEmailThread(orgId, id, reads ? threadId : null);
  const settings = useAgentEmailSettings(orgId, id, reads);
  // An answer given elsewhere takes the notice away, here and in the list.
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: keys.agentEmail(orgId, id) }), [qc, orgId, id]);
  useRefetchOnReturn(refresh);
  const openDm = useOpenDm();
  const title = t("agentPage.tabs.email");
  if (!agent || !reads)
    return (
      <SettingsPage title={title}>
        <NoAgentEmail rows={3} />
      </SettingsPage>
    );
  // Email is erased in time: an old link finds none, and trying again brings nothing back.
  const gone = thread.error instanceof ApiError && thread.error.status === 404;
  const conversation = gone ? undefined : thread.data;
  const items = conversation?.items ?? [];
  const subject = sentLine(conversation?.subject ?? "") || t("approval.email.noSubject");
  const names: EmailNames = { agent: agent.name, org: org?.name ?? "", writers: settings.data?.writers };
  const g = agentGrammar(agent.name);
  const lastIn = items.findLast((item) => item.direction === "in");
  const unanswered = unansweredLine(t, conversation, lastIn, names);
  // The agent never reads one held back.
  const last = items.findLast((item) => item.state !== "held");
  const other = last && (last.direction === "in" ? last.fromAddress : last.to[0]);
  const asks = last && mayAsk(org, agent) && writesDm(org, agent);
  return (
    <SettingsPage
      title={title}
      onRefresh={refresh}
      {...(asks
        ? {
            bottom: (
              <Button
                variant="primary"
                wide
                wrap
                label={t("agentEmail.ask", g)}
                onPress={() =>
                  void openDm(
                    { agentId: id },
                    {
                      compose: true,
                      push: true,
                      ...(other && isEmail(other)
                        ? {
                            text: t("agentEmail.askDraft", {
                              address: visibleText(other),
                              date: formatShortDate(i18n.language, last.at),
                            }),
                          }
                        : {}),
                    },
                  )
                }
              />
            ),
          }
        : {})}
    >
      {conversation ? (
        <>
          <Text variant="title2" accessibilityRole="header" selectable style={styles.subject}>
            {subject}
          </Text>
          {conversation.state === "waiting" ? (
            <>
              <Gap />
              <Notice
                icon="wait"
                style={styles.notice}
                {...(conversation.mine
                  ? {
                      action: {
                        label: t("agentEmail.seeRequest"),
                        onPress: () => router.push({ pathname: "/activity", params: { filter: "waiting" } }),
                      },
                    }
                  : {})}
              >
                <Text variant="small" tone="ink2">
                  {t(conversation.mine ? "agentEmail.waits" : "agentEmail.waitsOther", g)}
                </Text>
              </Notice>
            </>
          ) : null}
          {conversation.more ? (
            <Text variant="footnote" tone="muted" style={styles.subject}>
              {t("agentEmail.earlier")}
            </Text>
          ) : null}
          {items.map((item, i) => (
            <View key={item.id}>
              <Gap />
              <GroupedList>
                <EmailCard
                  item={item}
                  // Every read moves it, also one that finds the same: what is said of an email's age moves with it.
                  readAt={thread.dataUpdatedAt}
                  agent={agent}
                  names={names}
                  answers={conversation.more || items.slice(0, i).some((before) => before.direction === "in")}
                  unanswered={item === lastIn ? unanswered : null}
                />
              </GroupedList>
            </View>
          ))}
        </>
      ) : gone ? (
        <EmptyState size="page" icon="mail" title={errorText(t, thread.error)} />
      ) : thread.isError ? (
        <LoadFailed onRetry={() => void thread.refetch()} />
      ) : (
        <SkeletonList rows={3} />
      )}
    </SettingsPage>
  );
}

/**
 * Addresses on a line of their own, breaking where an address may. Held, it copies them: a system selection would take
 * the breaks along, and no mail server knows an address with those in it.
 */
function Addresses({ all, say = (people) => people }: { all: string[]; say?: (people: string) => string }) {
  const { t } = useTranslation();
  const copyAddress = useCopyAddress();
  const people = all.map(visibleText).join(", ");
  const copy = () => copyAddress(people);
  return (
    <Pressable
      onLongPress={copy}
      accessibilityActions={[{ name: "longpress", label: t("agentEmail.copy") }]}
      onAccessibilityAction={copy}
    >
      <Text variant="footnote">{say(breaksAfterAt(people))}</Text>
    </Pressable>
  );
}

/**
 * One email. One held for safety gives its sender and why, never its words. `answers`: something came in before it.
 * `unanswered`: why it got no answer, when the conversation knows and the email doesn't.
 */
function EmailCard({
  item,
  readAt,
  agent,
  names,
  answers,
  unanswered,
}: {
  item: AgentEmailItem;
  readAt: number;
  agent: Agent;
  names: EmailNames;
  answers: boolean;
  unanswered: string | null;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const when = useWhen();
  const dir = useDirectory();
  const ours = item.direction === "out";
  const from = senderOf(item.fromName, item.fromAddress);
  const who = ours ? agent.name : from.who;
  const marks = itemMarks(
    t,
    item,
    { answers, readAt, nameOf: (userId) => dir.memberById.get(userId)?.name ?? null },
    names,
  );
  if (unanswered) marks.push({ icon: "info", text: unanswered, tone: "neutral" });
  return (
    <View style={styles.email}>
      <MediaRow
        face={
          ours ? (
            <AgentFace agentId={agent.id} size={MEDIA_ROW.card.face} live={false} />
          ) : (
            <PersonAvatar name={who} size={MEDIA_ROW.card.face} />
          )
        }
        name={who}
        dense
      >
        <View>
          {/* With no name of its own, the address is the name already. */}
          {ours ? (
            <Addresses all={item.to} say={(people) => t("agentEmail.to", { people })} />
          ) : from.name ? (
            <Addresses all={[item.fromAddress]} />
          ) : null}
          {item.cc.length > 0 ? <Addresses all={item.cc} say={(people) => t("agentEmail.cc", { people })} /> : null}
          <Text variant="footnote">{`${when.day(item.at)} · ${when.time(item.at)}`}</Text>
        </View>
      </MediaRow>
      {item.text ? (
        <Text variant="body" selectable>
          {sentText(item.text)}
        </Text>
      ) : null}
      {item.attachments.map((file, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an email's files in their order, two may share a name
        <View key={i} style={styles.line}>
          <LineIcon name="file" variant="small" size={15} color={c.muted} />
          <Text variant="small" style={styles.grow}>
            {`${isolate(sentLine(file.name) || t("live.conversation.untitled"))} · ${formatBytes(i18n.language, file.size)}`}
          </Text>
        </View>
      ))}
      {marks.map((mark) => (
        <View key={mark.text} style={styles.line}>
          <LineIcon name={mark.icon} variant="small" size={15} color={mark.tone === "danger" ? c.danger : c.muted} />
          <Text variant="small" tone={mark.tone === "danger" ? "danger" : "muted"} style={styles.grow}>
            {mark.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  subject: { paddingHorizontal: SPACE[4], paddingTop: SPACE[4] },
  notice: { marginBottom: 0 },
  email: { padding: SPACE[4], gap: SPACE[3] },
  line: { flexDirection: "row", gap: SPACE[2] },
  grow: { flex: 1, minWidth: 0 },
});
