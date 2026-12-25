import { useChannels } from "@agenteschat/client";
import { startsDm } from "@agenteschat/client/lib/audience";
import { makesAgents } from "@agenteschat/client/lib/permissions";
import { searchTerms } from "@agenteschat/client/lib/search-filters";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Refreshing, SkeletonList, useRowSize } from "@/ui";
import { router } from "@/ui/navigation";
import { useOpenFile } from "../files/open";
import { chatHref } from "../links/logic";
import { useWarm } from "../links/warm";
import { useOpenDm } from "../new/useOpenDm";
import { PATH_SEPARATOR, useFoundSettings, useOpenSetting } from "../settings/SettingsSearchScreen";
import { AgentFace, Face } from "../shared/Face";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { Tile } from "../shared/parts";
import { useConversations } from "../shared/queries";
import { ConversationGroup } from "./ConversationRows";
import { useSearchHits } from "./hooks";
import {
  hitHref,
  hitResults,
  isEmpty,
  localResults,
  localSearchIndex,
  SEARCH_KINDS,
  type SearchAction,
  talksOf,
} from "./logic";
import { type NamedResult, ResultGroup } from "./ResultGroup";

const ACTION_ICON = { newConversation: "compose", newTask: "target", newAgent: "agent" } as const;

const runAction = (a: SearchAction) => {
  if (a === "newConversation") router.push("/new-chat");
  else if (a === "newAgent") router.push("/new-agent");
  else router.navigate("/agents");
};

/** A hit's conversation's name, when it is a channel the list knows. */
const nameIn = (names: ReadonlyMap<string, string>, id: string | undefined) => (id ? names.get(id) : undefined);

/**
 * What the words find (the phone's ⌘K), a few per section, each with its count: my conversations first, as the home
 * draws them, then the agents and the people I have none with, the actions and the settings the words name (each with
 * where it lives), then what the server finds, the words lit in the lines. A person opens our DM and an agent what its
 * row in the Agents list opens (its DM where I write to it, else its page); a message opens its conversation at that
 * message, a file the app's own viewer. While the server's come, rows of their shape stand in; words typed quickly are
 * asked of it once they settle. Drawn again only when the words or what they found change, each group's rows kept apart.
 */
export const SearchResults = memo(function SearchResults({ q, onClear }: { q: string; onClear: () => void }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const meId = useMeId();
  const { org } = useOrg();
  const createsAgents = makesAgents(org);
  const openDm = useOpenDm();
  const channels = useChannels(orgId);
  const { rows } = useConversations();
  const hits = useSearchHits(orgId, q, SEARCH_KINDS);
  const { avatar } = useRowSize();
  const labels = useMemo<Record<SearchAction, string>>(
    () => ({
      newConversation: t("mobile.find.action.newConversation"),
      newTask: t("mobile.find.action.newTask"),
      newAgent: t("mobile.find.action.newAgent"),
    }),
    [t],
  );
  // What the phone finds and what the server's hits fill, apart: hits coming in leave the conversations' rows alone. And
  // the directory apart from the conversations, which every new message moves.
  const index = useMemo(
    () =>
      localSearchIndex({
        actionLabels: labels,
        people: dir.memberById.values(),
        meId,
        agents: dir.agents,
        opensDm: (a) => startsDm(org, a),
      }),
    [labels, dir.memberById, meId, dir.agents, org],
  );
  const talks = useMemo(() => talksOf(rows), [rows]);
  const local = useMemo(() => localResults(q, index, talks), [q, index, talks]);
  const found = useMemo(() => hitResults(q, hits.data ?? []), [q, hits.data]);
  // "Novo agente" only for who may create one (ADR 0085).
  const actions = useMemo(
    () => (createsAgents ? local.actions : local.actions.filter((a) => a !== "newAgent")),
    [createsAgents, local.actions],
  );
  const r = { ...local, ...found, actions };
  // The channels by id, once: every hit names its conversation.
  const channelNames = useMemo(() => new Map((channels.data ?? []).map((x) => [x.id, x.name])), [channels.data]);
  // The app's own viewer (a document, an image), never the browser: a picture's name opens it straight in the pictures.
  const openFileNow = useOpenFile();
  // A result's conversation or page is asked for as the finger lands on it.
  const warm = useWarm();
  const words = Boolean(q.trim());
  const terms = useMemo(() => searchTerms(q), [q]);
  const group = { query: q, terms };
  // The server's results didn't come: said so with a retry, never as "nothing found".
  const failed = words && hits.isError && !hits.data;

  const actionItems = useMemo<NamedResult[]>(
    () =>
      actions.map((a) => ({
        key: a,
        leading: <Tile icon={ACTION_ICON[a]} size={avatar} />,
        label: labels[a],
        onPress: () => runAction(a),
      })),
    [actions, labels, avatar],
  );
  // The settings the words name, the person's and the workspace's, as Você's search finds them: where each lives under
  // its name, a tap opening it as its row does. One letter names no setting: nearly all of them have it.
  const settings = useFoundSettings(q.trim().length > 1 ? q : "");
  const openSetting = useOpenSetting();
  const settingItems = useMemo<NamedResult[]>(
    () =>
      settings.map((f) => ({
        key: `s:${f.entry.id}`,
        leading: <Tile icon={f.entry.icon} size={avatar} />,
        label: f.name,
        hint: f.where.join(PATH_SEPARATOR),
        onPress: () => openSetting(f.entry),
      })),
    [settings, openSetting, avatar],
  );
  // A person's handle identifies who matched, even when the query isn't in their name.
  const peopleItems = useMemo<NamedResult[]>(
    () =>
      local.people.map((m) => ({
        key: `p:${m.userId}`,
        leading: <Face who={{ type: "person", id: m.userId }} size={avatar} live={false} />,
        label: m.name,
        ...(m.handle ? { hint: `@${m.handle}` } : {}),
        onPress: () => void openDm({ userId: m.userId }, { push: true }),
      })),
    [local.people, openDm, avatar],
  );
  // An agent opens what its row in the Agents list opens: its DM where I write to it (`startsDm`, ADR 0085), else its
  // page, whose reads start as the finger lands (its DM warms as it opens).
  const agentItems = useMemo<NamedResult[]>(
    () =>
      local.agents.map((a) => ({
        key: `a:${a.id}`,
        leading: <AgentFace agentId={a.id} size={avatar} live={false} />,
        label: a.name,
        ...(a.role ? { hint: a.role } : {}),
        ...(startsDm(org, a)
          ? { onPress: () => void openDm({ agentId: a.id }, { push: true }) }
          : { onPress: () => router.push(`/agent/${a.id}`), onWarm: () => warm(`/agent/${a.id}`) }),
      })),
    [local.agents, org, openDm, warm, avatar],
  );
  const teamItems = useMemo(
    () =>
      found.team.map((hit) => {
        const channelId = hit.channelIds[0] ?? "";
        const href = chatHref(channelId);
        return {
          hit,
          channel: nameIn(channelNames, channelId),
          onPress: () => router.push(href),
          onWarm: () => warm(href),
        };
      }),
    [found.team, channelNames, warm],
  );
  const messageItems = useMemo(
    () =>
      found.messages.map((hit) => {
        const href = hitHref(hit);
        return {
          hit,
          channel: nameIn(channelNames, hit.channelIds[0]),
          onPress: () => router.push(href),
          onWarm: () => warm(href),
        };
      }),
    [found.messages, channelNames, warm],
  );
  const fileItems = useMemo(
    () =>
      found.files.map((hit) => ({
        hit,
        channel: nameIn(channelNames, hit.channelIds[0]),
        onPress: () => void openFileNow({ id: hit.sourceId, title: hit.title }),
      })),
    [found.files, channelNames, openFileNow],
  );

  return (
    <View style={styles.res}>
      {words ? (
        <>
          <ConversationGroup query={q} found={local.conversations} all={rows} />
          <ResultGroup {...group} title={t("mobile.find.agents")} items={agentItems} />
          <ResultGroup {...group} title={t("mobile.find.people")} items={peopleItems} />
        </>
      ) : null}
      <ResultGroup {...group} title={t("mobile.find.actions")} items={actionItems} />
      <ResultGroup {...group} title={t("settings.title")} items={settingItems} />
      <Refreshing busy={hits.isPlaceholderData} label={t("common.loading")}>
        <View
          collapsable={false}
          pointerEvents={hits.isPlaceholderData ? "none" : "auto"}
          aria-hidden={hits.isPlaceholderData}
        >
          <ResultGroup {...group} title={t("mobile.find.messages")} items={messageItems} />
          <ResultGroup {...group} title={t("mobile.find.files")} items={fileItems} />
          <ResultGroup {...group} title={t("searchPage.kinds.action")} items={teamItems} />
        </View>
      </Refreshing>
      {words && hits.isLoading ? <SkeletonList rows={3} /> : null}
      {failed ? <LoadFailed onRetry={() => void hits.refetch()} /> : null}
      {words && !failed && isEmpty(r) && settingItems.length === 0 && !hits.isFetching ? (
        <NoResults title={t("common.noMatch", { q: q.trim() })} label={t("filters.clearSearch")} onPress={onClear} />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  res: { paddingTop: 2 },
});
