import {
  type Agent,
  type AgentEmailItem,
  ApiError,
  keys,
  useAgentEmailActions,
  useAgentEmailSettings,
  useAgentEmailThread,
  useArtifact,
} from "@agenteschat/client";
import {
  type EmailFolder,
  type EmailNames,
  type EmailOwner,
  emailAsk,
  emailFolderOf,
  emailLine,
  emailWho,
  firstShown,
  heldLine,
  unansweredLine,
  waitsLine,
} from "@agenteschat/client/lib/agent-email";
import { editsAgent, mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatBytes } from "@agenteschat/client/lib/files";
import { clockAt, formatShortDate, formatTime, isolate } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { breaksAfterAt, isEmail, savedFileName, sentLine, sentText, visibleText } from "@agenteschat/client/lib/text";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedList,
  type HeaderMenuItem,
  Icon,
  type IconName,
  LIST_TIME,
  LineIcon,
  MEDIA_ROW,
  MediaRow,
  PersonAvatar,
  Pressable,
  RADIUS,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { goBack, router, useListUnder } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useOpenFile } from "../files/open";
import { shareMade } from "../files/source";
import { useOpenDm } from "../new/useOpenDm";
import { useFailed } from "../routines/hooks";
import { Gap, moreAction, SettingsPage } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useRefetchOnReturn, useWhen } from "../shared/hooks";
import { AsksLine, EmailNotes, NoAgentEmail, useCopyAddress, useEmailNames, useMoveToSpam } from "./AgentEmailScreen";
import { LINE_ICON } from "./agent-email";

/** Opens one conversation of an agent's email from one of its folders. */
export const openAgentEmailThread = (id: string, thread: string, folder: EmailFolder) =>
  router.push({ pathname: "/agent-email-thread/[id]", params: { id, thread, folder } });

/**
 * One conversation of an agent's email (ADR 0333), the oldest email first. Opened, it is read. What strangers wrote is
 * drawn as plain text: no HTML, no live link, no picture, the characters that turn a text's direction written out, and
 * an address with every unseen character written out: it is what tells who really wrote. "Ask Ada about this" opens our
 * conversation with it, the message begun with who the emails are with and when: none of the stranger's words, which
 * would go to the agent as the person's own. `folder`: where it was opened from; none by a link or a push, and then
 * Back goes to the folder it belongs to.
 */
export function AgentEmailThreadScreen({
  id,
  thread: threadId,
  folder,
}: {
  id: string;
  thread: string;
  folder?: EmailFolder;
}) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const qc = useQueryClient();
  const dir = useDirectory();
  const agent = dir.agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const thread = useAgentEmailThread(orgId, id, reads ? threadId : null);
  const settings = useAgentEmailSettings(orgId, id, reads);
  const { markRead, markUnread } = useAgentEmailActions(orgId, id);
  const moveToSpam = useMoveToSpam(id);
  const names = useEmailNames();
  const failed = useFailed();
  const openDm = useOpenDm();
  // An answer given elsewhere takes the notice away, here and in the list.
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: keys.agentEmail(orgId, id) }), [qc, orgId, id]);
  useRefetchOnReturn(refresh);
  // Email is erased in time: an old link finds none, and trying again brings nothing back.
  const gone = thread.error instanceof ApiError && thread.error.status === 404;
  const conversation = gone ? undefined : thread.data;
  const items = conversation?.items ?? [];
  const ask = conversation?.mine ? emailAsk(conversation) : null;
  const from = folder ?? emailFolderOf(items);
  useListUnder("agent-email/[id]", conversation || gone ? { id, folder: from } : null);
  // Also what arrives while it is open. On its way out it has just been marked as unread.
  const reading = useIsFocused();
  const unread = conversation?.unread === true && reading;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time it turns unread, up to what is shown then
  useEffect(() => {
    if (unread) markRead.mutate({ id: threadId, asOf: conversation?.asOf });
  }, [unread]);
  const [whole, setWhole] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  // Settled as it opens: an email that comes in meanwhile is added under what is being read, and hides none of it.
  const [firstId, setFirstId] = useState<string>();
  if (firstId === undefined && items.length > 0) setFirstId(items[firstShown(items, from)]?.id);
  const title = t("agentPage.tabs.email");
  if (!agent || !reads)
    return (
      <SettingsPage title={title}>
        <NoAgentEmail rows={3} />
      </SettingsPage>
    );
  const older = whole
    ? 0
    : Math.max(
        0,
        items.findIndex((item) => item.id === firstId),
      );
  const g = agentGrammar(agent.name);
  const owner: EmailOwner = { agent: agent.name, org: org?.name ?? "", writers: settings.data?.writers };
  const cameIn = items.findLast((item) => item.direction === "in");
  const unanswered = unansweredLine(t, conversation, cameIn, owner);
  const runFailed = Boolean(unanswered) && conversation?.reason === "run_failed";
  // The agent never reads one held back.
  const last = items.findLast((item) => item.state !== "held");
  const other = last && (last.direction === "in" ? last.fromAddress : last.to[0]);
  const asks = last && mayAsk(org, agent) && writesDm(org, agent);
  const nameOf = (address: string) => {
    const by = items.find((item) => item.direction === "in" && item.fromAddress === address);
    return emailWho(by?.fromName ?? null, address, names);
  };
  // First back to the list: open, it would be read again at once, and in Spam it is no longer in this folder.
  const menu: HeaderMenuItem[] = [];
  // A server that says no `asOf` is older than both.
  const marks = Boolean(conversation?.asOf);
  if (marks && cameIn)
    menu.push({
      icon: "unread",
      sf: "message.badge",
      label: t("contextMenu.markUnread"),
      onPress: () => {
        goBack();
        void markUnread.mutateAsync(threadId).catch(failed);
      },
    });
  if (marks && items.some((item) => item.direction === "in" && item.state !== "held"))
    menu.push({
      icon: "eyeoff",
      sf: "eye.slash",
      label: t("agentEmail.spam.move"),
      onPress: () => {
        goBack();
        moveToSpam(threadId);
      },
    });
  const more = moreAction(title, menu, { label: t("common.more"), cancel: t("common.cancel") });
  return (
    <SettingsPage
      title={title}
      onRefresh={refresh}
      {...(more ? { actions: [more] } : {})}
      {...(asks
        ? {
            bottom: (
              <Button
                variant="primary"
                wide
                wrap
                label={t(runFailed ? "agentEmail.askAnswer" : "agentEmail.ask", g)}
                onPress={() =>
                  void openDm(
                    { agentId: id },
                    {
                      compose: true,
                      push: true,
                      ...(other && isEmail(other)
                        ? {
                            text: t(runFailed ? "agentEmail.answerDraft" : "agentEmail.askDraft", {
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
            {isolate(sentLine(conversation.subject) || t("approval.email.noSubject"))}
          </Text>
          {conversation.state !== "waiting" ? null : ask ? (
            <View style={styles.asks}>
              <EmailNotes>
                <AsksLine ask={ask}>{waitsLine(t, ask, agent.name)}</AsksLine>
              </EmailNotes>
            </View>
          ) : (
            <View style={styles.outside}>
              <FactLine icon="clock">
                {conversation.mine ? t("agentEmail.waitingYou") : t("agentEmail.waitsOther", g)}
              </FactLine>
            </View>
          )}
          {older > 0 ? (
            <View style={styles.outside}>
              <Button
                variant="text"
                size="sm"
                muted
                expanded={false}
                label={t("agentEmail.showEarlier", { count: older })}
                onPress={() => setWhole(true)}
              />
            </View>
          ) : conversation.more ? (
            <Text variant="footnote" tone="muted" style={styles.outside}>
              {t("agentEmail.earlier")}
            </Text>
          ) : null}
          {items.map((item, i) =>
            i < older ? null : (
              <View key={item.id}>
                <Gap />
                <GroupedList>
                  <EmailCard
                    threadId={threadId}
                    item={item}
                    // Every read moves it, also one that finds the same: what is said of an email's age moves with it.
                    readAt={thread.dataUpdatedAt}
                    agent={agent}
                    owner={owner}
                    names={names}
                    nameOf={nameOf}
                    answers={conversation.more || items.slice(0, i).some((before) => before.direction === "in")}
                    unanswered={item === cameIn ? unanswered : null}
                    sending={sending}
                    onSending={setSending}
                  />
                </GroupedList>
              </View>
            ),
          )}
        </>
      ) : gone ? (
        <EmptyState size="page" icon="mail" title={errorText(t, thread.error)} />
      ) : thread.isPending && thread.fetchStatus === "paused" ? (
        <LoadFailed title={t("common.offline")} onRetry={() => void thread.refetch()} />
      ) : thread.isError ? (
        <LoadFailed onRetry={() => void thread.refetch()} />
      ) : (
        <SkeletonList rows={3} />
      )}
    </SettingsPage>
  );
}

const FactLine = ({ icon, children }: { icon: IconName; children: string }) => (
  <View style={styles.line}>
    <LineIcon name={icon} variant="footnote" size={14} color={useColors().muted} />
    <Text variant="footnote" tone="muted" style={styles.grow}>
      {children}
    </Text>
  </View>
);

/**
 * Addresses behind their label, breaking where an address may. Held, they are copied: a system selection would take the
 * breaks along, and no mail server knows an address with those in it.
 */
function Addresses({ label, all }: { label: string; all: string[] }) {
  const { t } = useTranslation();
  const copyAddress = useCopyAddress();
  if (all.length === 0) return null;
  const people = all.map(visibleText).join(", ");
  const copy = () => copyAddress(people);
  return (
    <Pressable
      onLongPress={copy}
      accessibilityActions={[{ name: "longpress", label: t("agentEmail.copy") }]}
      onAccessibilityAction={copy}
    >
      <Fact label={label} value={breaksAfterAt(people)} />
    </Pressable>
  );
}

const Fact = ({ label, value }: { label: string; value: string }) => (
  <Text variant="footnote" tone="ink2">
    <Text variant="footnote" tone="muted">
      {`${label}  `}
    </Text>
    {value}
  </Text>
);

/**
 * One email: who and when, its text, and in one small line what became of it. The addresses are behind the name.
 * `answers`: something came in before it. `unanswered`: why it got no answer, when the conversation knows and the email
 * doesn't. `nameOf`: who an address is, as this conversation calls it.
 */
function EmailCard({
  threadId,
  item,
  readAt,
  agent,
  owner,
  names,
  nameOf,
  answers,
  unanswered,
  sending,
  onSending,
}: {
  threadId: string;
  item: AgentEmailItem;
  readAt: number;
  agent: Agent;
  owner: EmailOwner;
  names: EmailNames;
  nameOf: (address: string) => string;
  answers: boolean;
  unanswered: string | null;
} & FileOnItsWay) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const dir = useDirectory();
  const [open, setOpen] = useState(false);
  const ours = item.direction === "out";
  const who = ours ? agent.name : emailWho(item.fromName, item.fromAddress, names);
  const [to, more] = [item.to[0], item.to.length + item.cc.length - 1];
  // Whose answer it is says nothing of who got it.
  const sentTo =
    ours && to ? t("agentEmail.to", { people: `${isolate(nameOf(to))}${more > 0 ? ` +${more}` : ""}` }) : null;
  const when = useWhen();
  const line = emailLine(t, item, { answers, readAt, nameOf: (userId) => dir.memberById.get(userId)?.name }, owner);
  return (
    <View style={styles.email}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[who, sentTo, clockAt(i18n.language, item.at)].filter(Boolean).join(", ")}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => (pressed ? styles.pressed : null)}
      >
        <MediaRow
          face={
            ours ? (
              <AgentFace agentId={agent.id} size={MEDIA_ROW.card.face} live={false} />
            ) : (
              <PersonAvatar name={who} size={MEDIA_ROW.card.face} />
            )
          }
          name={isolate(breaksAfterAt(who))}
          {...(sentTo ? { meta: breaksAfterAt(sentTo) } : {})}
          end={
            <View style={styles.when}>
              <Text variant="footnote" tone="muted" style={LIST_TIME}>
                {when.short(item.at)}
              </Text>
              <View style={open ? styles.flip : null}>
                <Icon name="chev" size={14} color={c.faint} />
              </View>
            </View>
          }
        />
      </Pressable>
      {open ? (
        <View style={styles.facts}>
          <Addresses label={t("approval.email.from")} all={[item.fromAddress]} />
          <Addresses label={t("approval.email.to")} all={item.to} />
          <Addresses label={t("approval.email.cc")} all={item.cc} />
          <Fact
            label={t("agentEmail.date")}
            value={`${formatShortDate(i18n.language, item.at, true)} ${formatTime(i18n.language, item.at)}`}
          />
        </View>
      ) : null}
      {item.state === "held" ? (
        <HeldEmail threadId={threadId} item={item} agent={agent} />
      ) : item.text ? (
        <Text variant="body" selectable>
          {sentText(item.text)}
        </Text>
      ) : null}
      <EmailFiles threadId={threadId} item={item} agentId={agent.id} sending={sending} onSending={onSending} />
      {line ? <FactLine icon={LINE_ICON[line.sign]}>{line.text}</FactLine> : null}
      {unanswered ? <FactLine icon="info">{unanswered}</FactLine> : null}
    </View>
  );
}

/** The file on its way to the share sheet: one in the whole conversation, since the system refuses a second sheet. */
interface FileOnItsWay {
  sending: string | null;
  onSending: (file: string | null) => void;
}

/**
 * The files of an email. One that came in goes out by the share sheet when pressed, and one the agent
 * attached opens as the Drive's do. From a server older than that, a line each.
 */
function EmailFiles({
  threadId,
  item,
  agentId,
  sending,
  onSending,
}: { threadId: string; item: AgentEmailItem; agentId: string } & FileOnItsWay) {
  const { t, i18n } = useTranslation();
  const failed = useFailed();
  const { file: get } = useAgentEmailActions(useOrg().orgId, agentId);
  const keyOf = (n: number) => `${item.id}:${n}`;
  const send = async (n: number, name: string) => {
    onSending(keyOf(n));
    try {
      // With no type of its own: the system knows one by its name.
      await shareMade(name, await get.mutateAsync({ threadId, itemId: item.id, n }), "");
    } catch (error) {
      failed(error);
    } finally {
      onSending(null);
    }
  };
  return item.attachments.map(({ n, id, version, name: given, size }, i) => {
    const name = sentLine(given) || t("live.conversation.untitled");
    const label = `${isolate(name)} ${formatBytes(i18n.language, size)}`;
    const key = `${i}`;
    if (id) return <SentFile key={key} file={{ id, name, version: version ?? null }} label={label} />;
    if (n === undefined)
      return (
        <FactLine key={key} icon="file">
          {label}
        </FactLine>
      );
    return (
      <Button
        key={key}
        variant="secondary"
        size="sm"
        wrap
        label={label}
        hint={t("mobile.files.sendCopy")}
        loading={sending === keyOf(n)}
        disabled={sending !== null && sending !== keyOf(n)}
        onPress={() => void send(n, savedFileName(given) || t("live.conversation.untitled"))}
      />
    );
  });
}

/** A file the agent attached, which opens for whoever sees it in the Drive. */
function SentFile({ file, label }: { file: { id: string; name: string; version: number | null }; label: string }) {
  const seen = useArtifact(useOrg().orgId, file.id).data;
  const open = useOpenFile();
  if (!seen) return <FactLine icon="file">{label}</FactLine>;
  return (
    <Button
      variant="secondary"
      size="sm"
      wrap
      label={label}
      onPress={() => void open({ id: file.id, title: file.name, ...(file.version ? { version: file.version } : {}) })}
    />
  );
}

/** An email in Spam: why, its text only when the person asks, then the way out, which lets the agent at it. */
function HeldEmail({ threadId, item, agent }: { threadId: string; item: AgentEmailItem; agent: Agent }) {
  const { t } = useTranslation();
  const c = useColors();
  const toast = useToast();
  const failed = useFailed();
  const { release, heldText } = useAgentEmailActions(useOrg().orgId, agent.id);
  const g = agentGrammar(agent.name);
  const words = heldText.data?.text;
  const email = { threadId, itemId: item.id };
  return (
    <>
      <View style={styles.line}>
        <LineIcon name="eyeoff" variant="small" size={16} color={c.muted} />
        <Text variant="small" tone="ink" style={styles.grow}>
          {heldLine(t, item.reason, agent.name)}
        </Text>
      </View>
      {words !== undefined ? (
        <View style={[styles.held, { borderColor: c.line2 }]}>
          <Text variant="body" selectable>
            {sentText(words) || t("agentEmail.spam.noText")}
          </Text>
        </View>
      ) : null}
      {/* Neither on a server older than both, which doesn't say whether it can be let out. */}
      {item.releasable || (item.releasable === false && words === undefined) ? (
        <View style={styles.acts}>
          {words === undefined ? (
            <Button
              variant="secondary"
              size="sm"
              label={t("agentEmail.spam.show")}
              loading={heldText.isPending}
              disabled={release.isPending}
              onPress={() => heldText.mutate(email, { onError: failed })}
            />
          ) : null}
          {item.releasable ? (
            <Button
              variant={words === undefined ? "text" : "secondary"}
              size="sm"
              wrap
              label={t("agentEmail.spam.not", g)}
              loading={release.isPending}
              onPress={() =>
                // The email is no longer held once it is out, and this part goes with it.
                void release.mutateAsync(email).then(() => toast({ title: t("agentEmail.spam.moved", g) }), failed)
              }
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  subject: { paddingHorizontal: SPACE[4], paddingTop: SPACE[4] },
  asks: { paddingTop: SPACE[3] },
  outside: { paddingHorizontal: SPACE[4], paddingTop: SPACE[3] },
  email: { padding: SPACE[4], gap: SPACE[3] },
  pressed: { opacity: 0.6 },
  when: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  flip: { transform: [{ rotate: "180deg" }] },
  facts: { gap: SPACE[1] },
  line: { flexDirection: "row", gap: SPACE[2] },
  grow: { flex: 1, minWidth: 0 },
  held: { padding: SPACE[3], borderWidth: 1, borderRadius: RADIUS.md },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE[4], rowGap: SPACE[2] },
});
