import {
  type AgentEmailFilter,
  type AgentEmailHealth,
  type AgentEmailThread,
  useAgentEmail,
  useAgentEmailMutations,
  useAgentEmailSettings,
  useAllAgents,
  useSettled,
} from "@agenteschat/client";
import { EMAIL_SEARCH_MAX, emailHealthNotice } from "@agenteschat/client/lib/agent-email";
import { editsAgent } from "@agenteschat/client/lib/audience";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { breaksAfterAt, sentLine } from "@agenteschat/client/lib/text";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  CHROME_MAX_SCALE,
  Chip,
  EmptyState,
  Filters,
  GroupedList,
  GroupedRow,
  LIST_TIME,
  LineIcon,
  MEDIA_ROW,
  MediaRow,
  Notice,
  PersonAvatar,
  RefreshControl,
  Refreshing,
  RowPressable,
  SCREEN_X,
  SearchField,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { openAgentAi } from "../ai/AgentAiScreen";
import { useFailed } from "../routines/hooks";
import { Gap } from "../settings/parts";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, usePullRefresh, useRefetchOnReturn, useWhen } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { changesAgentAi } from "../shared/owner";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { copyText } from "../shared/parts";
import { openAgentEmailSettings } from "./AgentEmailSettingsScreen";
import { openAgentEmailThread } from "./AgentEmailThreadScreen";
import { type EmailNames, senderOf, threadMark } from "./agent-email";

const ANDROID = Platform.OS === "android";

/** How long the search waits for the typing to rest before it asks the server. */
const SEARCH_AFTER_MS = 300;

/** What the agent does over an address that isn't on: it waits for it, or it didn't come. */
const STANDING_MOOD = { off: "wave", creating: "thinking", failed: "dizzy" } as const;

const FILTERS: readonly AgentEmailFilter[] = ["all", "waiting", "held"];

/** Opens an agent's email. */
export const openAgentEmail = (id: string) => router.push({ pathname: "/agent-email/[id]", params: { id } });

/** Copies an email address, and says so where the system doesn't. */
export function useCopyAddress() {
  const { t } = useTranslation();
  const toast = useToast();
  return (address: string) =>
    void copyText(address, { confirm: () => toast({ title: t("agentEmail.copied"), icon: "check" }) });
}

/** Many of the workspace's emails come back or are marked as spam, or sending stopped for it. `gap`: room above it. */
export function EmailHealthNotice({ health, gap = false }: { health: AgentEmailHealth | undefined; gap?: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const notice = emailHealthNotice(t, i18n.language, health, org?.name ?? "");
  if (!notice) return null;
  return (
    <>
      {gap ? <Gap /> : null}
      <Notice icon="info" tone={notice.paused ? "danger" : "neutral"} style={styles.notice}>
        <Text variant="small" tone="ink" style={styles.strong}>
          {notice.title}
        </Text>
        <Text variant="small" tone="ink2">
          {notice.text}
        </Text>
      </Notice>
    </>
  );
}

/** In place of an agent's email that can't be shown: the agents still load, they didn't, or it isn't there. */
export function NoAgentEmail({ rows }: { rows: number }) {
  const { t } = useTranslation();
  const agents = useAllAgents(useOrg().orgId);
  if (useDirectory().loading) return <SkeletonList rows={rows} />;
  if (agents.isError && !agents.data) return <LoadFailed size="page" onRetry={() => void agents.refetch()} />;
  return <EmptyState size="page" icon="mail" title={t("common.gone")} />;
}

/**
 * An agent's own email (ADR 0333), as the web's Email tab: its address, what stops it from answering, and its
 * conversations with the filters and the search. An address on its way, off or refused is said over them, or in their
 * place while there are none: a new address leaves the email there was. For who edits the agent (the server refuses
 * the rest). Every name, subject and text here was typed by a stranger: shown as text, the characters that turn its
 * direction written out.
 */
export function AgentEmailScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const meId = useMeId();
  const failed = useFailed();
  const agent = dir.agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const settings = useAgentEmailSettings(orgId, id, reads);
  const { update } = useAgentEmailMutations(orgId);
  const copyAddress = useCopyAddress();
  const [filter, setFilter] = useState<AgentEmailFilter>("all");
  const [q, setQ] = useState("");
  const search = useSettled(q, SEARCH_AFTER_MS).trim();
  const state = settings.data?.state ?? agent?.email?.state;
  const address = settings.data?.address ?? agent?.email?.address ?? "";
  const list = useAgentEmail(orgId, id, { filter, q: search, enabled: reads });
  useRefetchOnReturn(list.refetch);
  const pull = usePullRefresh(() => Promise.allSettled([settings.refetch(), list.refetch()]));
  const threads = useMemo(() => list.data?.pages.flatMap((p) => p.threads) ?? [], [list.data]);
  const first = list.data?.pages[0];
  const title = t("agentPage.tabs.email");

  if (!agent || !reads) {
    return (
      <PushedLargeTitle title={title}>
        <NoAgentEmail rows={5} />
      </PushedLargeTitle>
    );
  }

  const writers = settings.data?.writers;
  const names: EmailNames = { agent: agent.name, org: org?.name ?? "", writers };
  const facts = { ...agentGrammar(agent.name), org: names.org, address };
  const plain = filter === "all" && !search;
  // The last filter's conversations stand while the next one's load: an empty one says nothing of the next.
  const loading = list.isPending || (list.isPlaceholderData && threads.length === 0);
  const nothing = list.isSuccess && !list.isPlaceholderData && threads.length === 0;
  const some = threads.length > 0 || !plain || list.isPlaceholderData;
  const standing = state === "on" ? undefined : state;
  const turnOn =
    standing === "off" || standing === "failed"
      ? {
          label: t(standing === "failed" ? "common.retry" : "agentEmail.off.turnOn"),
          loading: update.isPending,
          onPress: () => update.mutate({ agentId: id, enabled: true }, { onError: failed }),
        }
      : undefined;

  return (
    <PushedLargeTitle
      title={title}
      keyboard
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      actions={[
        {
          icon: "gear",
          sf: "gearshape",
          label: t("agentEmail.settings"),
          onPress: () => openAgentEmailSettings(id),
        },
      ]}
    >
      <View style={styles.head}>
        <GroupedList>
          <GroupedRow
            label={address}
            labelLines={0}
            buttons={[{ icon: "copy", label: t("agentEmail.copy"), onPress: () => copyAddress(address) }]}
          />
        </GroupedList>
        <EmailHealthNotice health={first?.health} />
        {first?.notice === "plan" && state === "on" ? (
          <Notice
            icon="info"
            style={styles.notice}
            {...(changesAgentAi(dir.memberById, meId, agent)
              ? { action: { label: t("agentEmail.notice.changePlan"), onPress: () => openAgentAi(id) } }
              : {})}
          >
            <Text variant="small" tone="ink2">
              {t("agentEmail.notice.plan", facts)}
            </Text>
          </Notice>
        ) : first?.notice === "workspace_paused" && (state === "on" || state === "creating") ? (
          <Notice icon="info" style={styles.notice}>
            <Text variant="small" tone="ink2">
              {t("agentEmail.notice.workspacePaused", facts)}
            </Text>
          </Notice>
        ) : null}
        {some && standing ? (
          <Notice icon="mail" style={styles.notice} {...(turnOn ? { action: turnOn } : {})}>
            <Text variant="small" tone="ink2">
              {t(`agentEmail.${standing}.title`, facts)}
            </Text>
          </Notice>
        ) : null}
        {some ? (
          <SearchField
            value={q}
            onChangeText={setQ}
            placeholder={t("agentEmail.search")}
            accessibilityLabel={t("agentEmail.search")}
            returnKeyType="search"
            maxLength={EMAIL_SEARCH_MAX}
          />
        ) : null}
      </View>
      {some ? (
        <Filters
          items={FILTERS.map((key) => ({
            key,
            label: t(`agentEmail.filter.${key}`),
            ...(key !== "all" && first?.counts[key] ? { count: first.counts[key] } : {}),
          }))}
          value={filter}
          onChange={(key) => setFilter(key as AgentEmailFilter)}
        />
      ) : null}
      <Refreshing busy={list.isPlaceholderData} label={t("common.loading")}>
        {loading ? <SkeletonList rows={5} /> : null}
        {list.isError && !list.data ? <LoadFailed onRetry={() => void list.refetch()} /> : null}
        {!nothing ? null : search ? (
          <NoResults
            title={t("common.noMatch", { q: search })}
            label={t("filters.clearSearch")}
            onPress={() => setQ("")}
          />
        ) : filter === "waiting" ? (
          <EmptyState size="panel" icon="check" title={t("agentEmail.empty.waiting")} />
        ) : filter === "held" ? (
          <EmptyState
            size="panel"
            icon="eyeoff"
            title={t("agentEmail.empty.held")}
            subtitle={t("agentEmail.empty.heldText", facts)}
          />
        ) : standing ? (
          <EmptyState
            size="panel"
            agent={agentLook(agent)}
            mood={STANDING_MOOD[standing]}
            title={t(`agentEmail.${standing}.title`, facts)}
            subtitle={t(`agentEmail.${standing}.text`, facts)}
            {...(turnOn ? { action: <Button variant="primary" size="sm" wrap {...turnOn} /> } : {})}
          />
        ) : (
          <EmptyState
            size="panel"
            agent={agentLook(agent)}
            title={t("agentEmail.empty.title")}
            {...(writers
              ? {
                  subtitle: t(
                    writers === "anyone"
                      ? "agentEmail.empty.text"
                      : writers === "team"
                        ? "agentEmail.empty.textTeam"
                        : settings.data?.writerRules.length
                          ? "agentEmail.empty.textList"
                          : "agentEmail.nobody",
                    facts,
                  ),
                }
              : {})}
          />
        )}
        {threads.map((thread, i) => (
          <ThreadRow
            key={thread.id}
            thread={thread}
            names={names}
            divider={i > 0}
            onOpen={() => openAgentEmailThread(id, thread.id)}
          />
        ))}
        {list.hasNextPage ? (
          <View style={styles.more}>
            <Button
              variant="secondary"
              size="sm"
              label={t("audit.loadMore")}
              loading={list.isFetchingNextPage}
              onPress={() => void list.fetchNextPage()}
            />
          </View>
        ) : null}
      </Refreshing>
    </PushedLargeTitle>
  );
}

/** One conversation: who it is with and when, its subject, then how it stands or how its last email starts. */
function ThreadRow({
  thread,
  names,
  divider,
  onOpen,
}: {
  thread: AgentEmailThread;
  names: EmailNames;
  divider: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const when = useWhen();
  const { name, address, who } = senderOf(thread.name, thread.address);
  const mark = threadMark(t, thread, names);
  const snippet = sentLine(thread.snippet);
  return (
    <View>
      {divider && !ANDROID ? <View style={[styles.divider, { backgroundColor: c.separator }]} /> : null}
      <RowPressable style={styles.row} hold accessibilityRole="button" onPress={onOpen}>
        <MediaRow
          size="row"
          dense
          face={<PersonAvatar name={who} size={MEDIA_ROW.row.face} />}
          name={who}
          end={
            <Text variant="footnote" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={LIST_TIME}>
              {when.short(thread.at)}
            </Text>
          }
        >
          {/* Whoever writes picks the name: only the address tells two of one name apart. */}
          {name ? (
            <Text variant="footnote" tone="muted">
              {breaksAfterAt(address)}
            </Text>
          ) : null}
          <Text variant="small" tone="ink2" numberOfLines={2}>
            {sentLine(thread.subject) || t("approval.email.noSubject")}
          </Text>
          {mark ? (
            <Chip icon={mark.icon} label={mark.text} tone={mark.tone === "wait" ? "wait" : "neutral"} />
          ) : snippet ? (
            <View style={styles.last}>
              {thread.lastIsOurs ? <LineIcon name="replyTo" variant="small" size={14} color={c.muted} /> : null}
              <Text
                variant="small"
                numberOfLines={1}
                style={styles.shrink}
                {...(thread.lastIsOurs ? { accessibilityLabel: `${names.agent}: ${snippet}` } : {})}
              >
                {snippet}
              </Text>
            </View>
          ) : null}
        </MediaRow>
      </RowPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: SCREEN_X, paddingTop: SPACE[2], paddingBottom: SPACE[2], gap: SPACE[3] },
  notice: { marginBottom: 0 },
  strong: { fontWeight: "600" },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: SCREEN_X },
  row: { paddingHorizontal: SCREEN_X, paddingVertical: SPACE[3] },
  last: { flexDirection: "row", gap: SPACE[1] },
  shrink: { flexShrink: 1 },
  more: { alignItems: "center", paddingTop: SPACE[4] },
});
