import { useChannels, useDms } from "@agenteschat/client";
import { startsDm } from "@agenteschat/client/lib/audience";
import { makesAgents } from "@agenteschat/client/lib/permissions";
import { searchTerms } from "@agenteschat/client/lib/search-filters";
import { memo, useDeferredValue, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { LIST_AVATAR, Refreshing, SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { useOpenFile } from "../files/open";
import { chatHref } from "../links/logic";
import { useWarm } from "../links/warm";
import { useOpenDm } from "../new/useOpenDm";
import { PATH_SEPARATOR, useFoundSettings, useOpenSetting } from "../settings/SettingsSearchScreen";
import { AgentFace, Face } from "../shared/Face";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { ChannelTile, Tile } from "../shared/parts";
import { useSearchHits } from "./hooks";
import { hitHref, hitResults, isEmpty, localResults, localSearchIndex, SEARCH_KINDS, type SearchAction } from "./logic";
import { type NamedResult, ResultGroup } from "./ResultGroup";

type ResultProps = { q: string; onClear: () => void };

const ACTION_ICON = { newConversation: "compose", newTask: "target", newAgent: "agent" } as const;

const runAction = (a: SearchAction) => {
  if (a === "newConversation") router.push("/new-chat");
  else if (a === "newAgent") router.push("/new-agent");
  else router.navigate("/agents");
};

/** A hit's conversation's name, when it is a channel the list knows. */
const nameIn = (names: ReadonlyMap<string, string>, id: string | undefined) => (id ? names.get(id) : undefined);

/**
 * Busca, under the field of the search tab (the phone's ⌘K): a few results per section, their count in the header
 * and the words looked for lit in the lines. A person opens our DM and an agent what its row in the Agents list
 * opens (its DM where I write to it, else its page); a DM with one of them listed there isn't listed again.
 * Configurações are the settings Você's search finds, each with where it lives. A message opens its conversation at
 * that message; a file opens in the app's own viewer. While the results come, rows of their shape stand in. They
 * follow the field a beat behind: a keystroke draws the field first, and words typed quickly are asked of the server
 * once they settle.
 */
export function SearchResults({ q, onClear }: ResultProps) {
  const settled = useDeferredValue(q);
  const stale = q !== settled;
  return (
    <View pointerEvents={stale ? "none" : "auto"} aria-hidden={stale}>
      <Results q={settled} onClear={onClear} />
    </View>
  );
}

/** The results for `q`, drawn again only when the words or what they found change; each group's rows kept apart. */
const Results = memo(function Results({ q, onClear }: ResultProps) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const meId = useMeId();
  const { org } = useOrg();
  const createsAgents = makesAgents(org);
  const openDm = useOpenDm();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  const hits = useSearchHits(orgId, q, SEARCH_KINDS);
  const labels = useMemo<Record<SearchAction, string>>(
    () => ({
      newConversation: t("mobile.find.action.newConversation"),
      newTask: t("mobile.find.action.newTask"),
      newAgent: t("mobile.find.action.newAgent"),
    }),
    [t],
  );
  // What the phone finds and what the server's hits fill, apart: hits coming in leave the conversations' rows alone.
  const index = useMemo(
    () =>
      localSearchIndex({
        actionLabels: labels,
        people: dir.memberById.values(),
        meId,
        agents: dir.agents,
        opensDm: (a) => startsDm(org, a),
        channels: (channels.data ?? []).filter((x) => x.isMember),
        dms: dms.data ?? [],
      }),
    [labels, dir.memberById, meId, dir.agents, org, channels.data, dms.data],
  );
  const local = useMemo(() => localResults(q, index), [q, index]);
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
        leading: <Tile icon={ACTION_ICON[a]} size={LIST_AVATAR} />,
        label: labels[a],
        onPress: () => runAction(a),
      })),
    [actions, labels],
  );
  // The settings the words name, the person's and the workspace's, as Você's search finds them: where each lives under
  // its name, a tap opening it as its row does.
  const settings = useFoundSettings(q);
  const openSetting = useOpenSetting();
  const settingItems = useMemo<NamedResult[]>(
    () =>
      settings.map((f) => ({
        key: `s:${f.entry.id}`,
        leading: <Tile icon={f.entry.icon} size={LIST_AVATAR} />,
        label: f.name,
        hint: f.where.join(PATH_SEPARATOR),
        onPress: () => openSetting(f.entry),
      })),
    [settings, openSetting],
  );
  // A person's handle identifies who matched, even when the query isn't in their name.
  const peopleItems = useMemo<NamedResult[]>(
    () =>
      local.people.map((m) => ({
        key: `p:${m.userId}`,
        leading: <Face who={{ type: "person", id: m.userId }} size={LIST_AVATAR} live={false} />,
        label: m.name,
        ...(m.handle ? { hint: `@${m.handle}` } : {}),
        onPress: () => void openDm({ userId: m.userId }, { push: true }),
      })),
    [local.people, openDm],
  );
  // An agent opens what its row in the Agents list opens: its DM where I write to it (`startsDm`, ADR 0085), else its
  // page, whose reads start as the finger lands (its DM warms as it opens).
  const agentItems = useMemo<NamedResult[]>(
    () =>
      local.agents.map((a) => ({
        key: `a:${a.id}`,
        leading: <AgentFace agentId={a.id} size={LIST_AVATAR} live={false} />,
        label: a.name,
        ...(a.role ? { hint: a.role } : {}),
        ...(startsDm(org, a)
          ? { onPress: () => void openDm({ agentId: a.id }, { push: true }) }
          : { onPress: () => router.push(`/agent/${a.id}`), onWarm: () => warm(`/agent/${a.id}`) }),
      })),
    [local.agents, org, openDm, warm],
  );
  const chatItems = useMemo<NamedResult[]>(
    () => [
      ...local.dms.map((d) => ({
        key: `d:${d.channelId}`,
        leading: <Face who={{ type: d.with.type, id: d.with.id }} size={LIST_AVATAR} live={false} />,
        label: d.with.name,
        ...(d.with.handle ? { hint: `@${d.with.handle}` } : {}),
        onPress: () => router.push(chatHref(d.channelId)),
        onWarm: () => warm(chatHref(d.channelId)),
      })),
      ...local.channels.map((ch) => ({
        key: `c:${ch.id}`,
        leading: <ChannelTile channelId={ch.id} size={LIST_AVATAR} />,
        label: `#${ch.name}`,
        ...(ch.topic ? { hint: ch.topic } : {}),
        onPress: () => router.push(chatHref(ch.id)),
        onWarm: () => warm(chatHref(ch.id)),
      })),
    ],
    [local.dms, local.channels, warm],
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
      <ResultGroup {...group} title={t("mobile.find.actions")} items={actionItems} />
      {words ? (
        <>
          <ResultGroup {...group} title={t("mobile.find.people")} items={peopleItems} />
          <ResultGroup {...group} title={t("mobile.find.agents")} items={agentItems} />
          <ResultGroup {...group} title={t("settings.title")} items={settingItems} />
          <ResultGroup {...group} title={t("mobile.find.conversations")} items={chatItems} />
        </>
      ) : null}
      <Refreshing busy={hits.isPlaceholderData} label={t("common.loading")}>
        <View pointerEvents={hits.isPlaceholderData ? "none" : "auto"} aria-hidden={hits.isPlaceholderData}>
          <ResultGroup {...group} title={t("mobile.find.messages")} items={messageItems} />
          <ResultGroup {...group} title={t("mobile.find.files")} items={fileItems} />
          <ResultGroup {...group} title={t("searchPage.kinds.action")} items={teamItems} />
        </View>
      </Refreshing>
      {words && hits.isLoading ? <SkeletonList rows={3} /> : null}
      {failed ? <LoadFailed onRetry={() => void hits.refetch()} /> : null}
      {words && !failed && isEmpty(r) && settingItems.length === 0 && !hits.isFetching ? (
        <NoResults
          title={t("mobile.find.nothing", { q: q.trim() })}
          label={t("filters.clearSearch")}
          onPress={onClear}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  res: { paddingTop: 2 },
});
