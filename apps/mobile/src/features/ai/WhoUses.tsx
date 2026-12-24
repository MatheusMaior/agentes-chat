import type { Agent } from "@agenteschat/client";
import { useAgentAi, useAiAccounts, useCredentials, useSetAccountPermissions, useWhoUses } from "@agenteschat/client";
import { accountInLine } from "@agenteschat/client/lib/ai-accounts";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import { can, makesAgents } from "@agenteschat/client/lib/permissions";
import { keyResult } from "@agenteschat/client/lib/right-hand";
import {
  type AiSource,
  type PlanAi,
  WHO_SEARCH_FROM,
  type WhoAi,
  type WhoRow,
  type WhoStart,
  whoAction,
  whoAnswers,
  whoLine,
  whoName,
  whoSaid,
} from "@agenteschat/client/lib/who-uses";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  AgentAvatar,
  Button,
  EmptyState,
  GroupedList,
  GroupedRow,
  Icon,
  Locked,
  ProviderLogo,
  rowFace,
  SearchField,
  SkeletonList,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useBulkToast } from "../agents/bulk-toast";
import { usePersonalView } from "../settings/hooks";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useEndOnce, useMeId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ConnectScene } from "./ConnectScene";
import { CoverStep } from "./CoverStep";
import { AnswersLine, Note, useAnswer } from "./parts";
import { type WhoAdded, whoUsesHref } from "./who-uses";

/*
 * "Quem usa esta IA?" on the phone, the web's one list that puts agents on an AI and takes them off it (ADR 0061,
 * addendum of 2026-12-21): the end of adding an AI, and a screen of its own from an account, a key or a computer's own
 * sign-in.
 */

/** Opens "Quem usa?" for an AI, `start` the agents that start checked; `added`: it ends adding that AI. */
export const openWhoUses = (source: AiSource, start: WhoStart = "none", added?: WhoAdded) =>
  router.push(whoUsesHref(source, start, added) as never);

/**
 * The shared list (`useWhoUses`) with this screen's toast and its button's words. `finish` saves and says how it went
 * in one toast, with Desfazer; false: it failed, which it said.
 */
export function useWhoList(source: AiSource | null, start: WhoStart = "none") {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const who = useWhoUses(orgId, source, { start });
  const toast = useToast();
  const bulk = useBulkToast();
  const name = who.ai ? whoName(t, who.ai).inline : "";
  const count = who.added.length + who.removed.length;
  const finish = async () => {
    const { removed } = who;
    try {
      const { undo, ...went } = await who.save();
      const said = whoSaid(t, { ...went, removed, name });
      const title = said.done ?? said.missed;
      if (title)
        toast({
          title,
          ...(said.done && said.missed ? { subtitle: said.missed } : {}),
          icon: said.done ? "check" : "x",
          ...(undo ? { action: bulk.undo(undo) } : {}),
        });
      return true;
    } catch (e) {
      toast({ title: errorText(t, e), icon: "x" });
      return false;
    }
  };
  return { ...who, name, count, action: whoAction(t, who), finish };
}

export type WhoListState = ReturnType<typeof useWhoList>;

/** An AI's mark on the sky: its maker's, or a key. */
export const whoMark = (ai: WhoAi | null): ReactNode =>
  !ai ? undefined : "key" in ai ? (
    <Icon name="key" size={18} />
  ) : (
    <ProviderLogo
      id={"own" in ai ? (ai.own.provider ?? ai.own.kind) : (ai.account.provider ?? ai.account.kind)}
      size="sm"
    />
  );

/** A row's agent on the lists that check them. */
export const AgentLead = ({ agent }: { agent: Agent }) => (
  <AgentAvatar agent={{ ...agentLook(agent), id: agent.id }} size={rowFace(32)} live={false} />
);

/** "Selecionar todos" over a list with a check per agent: how many are checked, out of the ones it reaches. */
export function SelectAllRow({
  count,
  total,
  disabled,
  onChange,
}: {
  count: number;
  total: number;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <GroupedRow
      icon="members"
      label={t("aiFlow.selectAll")}
      sub={t("aiFlow.of", { count, total })}
      checked={total > 0 && count === total}
      many
      disabled={disabled}
      onPress={() => onChange(count < total)}
    />
  );
}

/**
 * The agents with a check each, "Selecionar todos" over them with how many are checked: those that use the AI first,
 * then those that start checked, the others that can and, dimmed with why, those that can't (`whoRows`). Under each name
 * what it thinks with now, or where it goes once unchecked. Many agents get a search, and "Selecionar todos" is then for
 * the ones it shows. `locked`: from the press that saves it.
 */
export function WhoList({ who, locked }: { who: WhoListState; locked: boolean }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const dir = useDirectory();
  const aiOf = useAgentAi(orgId);
  const [q, setQ] = useState("");
  if (who.loading) return <SkeletonList rows={4} />;
  if (who.error || who.missing) return <LoadFailed onRetry={who.retry} />;
  if (who.rows.length === 0) return <EmptyState size="panel" icon="members" title={t("aiFlow.noAgents")} />;
  const query = q.trim().toLowerCase();
  const shown = who.rows.filter((r) => !query || r.agent.name.toLowerCase().includes(query));
  const all = who.all(shown);
  const line = (r: WhoRow) => {
    const owner = r.agent.ownerUserId ? dir.memberById.get(r.agent.ownerUserId)?.name : undefined;
    const now = aiOf(t, r.agent);
    return whoLine(t, r, {
      now: now.none ? now.name : t("agentPage.work.brain.copy.now", { brain: now.text }),
      hand: who.hand,
      owner: owner ? firstName(owner) : undefined,
    });
  };
  return (
    <Locked when={locked} style={styles.list}>
      {who.rows.length >= WHO_SEARCH_FROM ? (
        <SearchField raised value={q} onChangeText={setQ} placeholder={t("agentPage.work.brain.copy.search")} />
      ) : null}
      {shown.length === 0 ? (
        <NoResults
          title={t("agentPage.work.brain.copy.noMatch", { q: q.trim() })}
          label={t("filters.clearSearch")}
          onPress={() => setQ("")}
        />
      ) : (
        <GroupedList>
          {all.total > 1 ? (
            <SelectAllRow
              count={all.count}
              total={all.total}
              disabled={!all.free}
              onChange={(on) => who.setAll(shown, on)}
            />
          ) : null}
          {shown.map((r) => (
            <GroupedRow
              key={r.agent.id}
              leading={<AgentLead agent={r.agent} />}
              label={r.agent.name}
              labelLines={0}
              sub={line(r)}
              subLines={0}
              checked={r.checked}
              many
              disabled={r.fixed}
              onPress={() => who.toggle(r.agent.id, !r.checked)}
            />
          ))}
        </GroupedList>
      )}
    </Locked>
  );
}

/**
 * Whom the agents going onto a plan answer there (`whoAnswers`), one line under the title: the words with the plan's
 * terms behind their ⓘ, and what opens the viewer's own account to the team in place. Alone in a personal workspace
 * there is nobody else to answer. `inset`: under a group, on its footer's edge.
 */
export function PlanAnswers({
  ai,
  agents,
  busy,
  inset = false,
}: {
  ai: PlanAi;
  agents: readonly Agent[];
  busy: boolean;
  inset?: boolean;
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const meId = useMeId();
  const { solo } = usePersonalView();
  const toast = useToast();
  const save = useSetAccountPermissions(orgId);
  const [opened, setOpened] = useState(false);
  const says = whoAnswers(t, { ai, agents, meId: meId ?? "", opened });
  if (!says || solo) return null;
  const change = () => {
    if (!("account" in ai)) return;
    setOpened(true);
    save.mutate(
      {
        accountId: ai.account.id,
        permissions: { reply: { mode: says.on ? "owner" : "everyone", userIds: [], roleIds: [] } },
      },
      { onError: (e) => toast({ title: errorText(t, e), icon: "x" }) },
    );
  };
  return (
    <AnswersLine
      line={says.line}
      text={says.text}
      action={says.action}
      saving={save.isPending}
      disabled={busy}
      inset={inset}
      onPress={change}
    />
  );
}

/**
 * "Quem usa X?": the agents it is for under the day and the AI's mark, whom they answer there, the list, and one button
 * that says how many it goes to. `added`: the AI was just added, so with nothing to change the button ends the flow
 * ("Concluir", or "Deixar de reserva" with nobody on it); over an AI already there it waits for a change. `name`: the AI
 * just added, until the list has it. `over`: what adding it left to say, over the list.
 */
function WhoUsesStep({
  who,
  added = false,
  name = "",
  over,
  onEnd,
}: {
  who: WhoListState;
  added?: boolean;
  name?: string;
  over?: ReactNode;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { ending, end } = useEndOnce();
  const picked = who.rows.filter((r) => r.checked).map((r) => r.agent);
  const cast = picked.length > 0 ? picked : who.rows.map((r) => r.agent);
  const called = who.name || name;
  const used = who.rows.some((r) => r.on);
  const save = () => {
    if (who.count > 0) return who.finish();
    toast({ title: t(used ? "aiFlow.connected" : "aiFlow.spareSaved", { name: called }), icon: "check" });
    return true;
  };
  const failed = Boolean(who.error) || who.missing;
  return (
    <CoverStep
      scene={(y, height) => <ConnectScene y={y} height={height} agents={cast} mark={whoMark(who.ai)} day />}
      title={called ? t("aiFlow.who", { name: called }) : t("mobile.ai.whoUses")}
      line={
        !who.loading && who.ai && !("key" in who.ai) ? <PlanAnswers ai={who.ai} agents={picked} busy={ending} /> : null
      }
      fields
      day
      {...(failed
        ? {}
        : {
            foot: (
              <Button
                variant="primary"
                wide
                label={
                  !added || who.loading || who.count > 0 ? who.action : t(used ? "connectAi.done" : "aiFlow.spare")
                }
                loading={ending}
                disabled={who.loading || ending || (!added && who.count === 0)}
                onPress={() => void end(save, onEnd)}
              />
            ),
          })}
    >
      {over}
      <WhoList who={who} locked={ending} />
    </CoverStep>
  );
}

/**
 * "Quem usa X?" from its address (`whoSourceOf`): of an AI already there, or (`added`) as the end of adding one, which
 * then has the message it was added for answered.
 */
export function WhoUsesScreen({
  source,
  start,
  added,
}: {
  source: AiSource | null;
  start: WhoStart;
  added: WhoAdded | null;
}) {
  const { t } = useTranslation();
  const who = useWhoList(source, start);
  const answer = useAnswer(added?.from);
  const just = useAddedAi(added ? source : null);
  const name = who.name || just.name;
  if (!added) return <WhoUsesStep who={who} onEnd={() => router.back()} />;
  const end = () => {
    answer();
    router.back();
  };
  // A computer's own sign-in was there before: nothing was added that could wait with nobody on it.
  if (source && "own" in source) return <WhoUsesStep who={who} onEnd={end} />;
  // Nobody to ask about: no agent yet, or a server that lists no accounts.
  const nobody = !who.loading && !who.error && (who.missing || who.rows.length === 0);
  const said = added.said ?? [];
  const lines =
    source && "key" in source
      ? keyResult(t, nobody && said.includes("all") ? { kind: "all" } : null, {
          label: name,
          reused: said.includes("reused"),
          check: said.includes("unchecked") ? "unchecked" : "ok",
        }).lines
      : [];
  if (nobody)
    return (
      <NobodyYet
        name={name}
        lines={lines}
        mark={who.ai ? whoMark(who.ai) : just.mark}
        isKey={source !== null && "key" in source}
        account={just.mine}
        answer={answer}
      />
    );
  return (
    <WhoUsesStep
      who={who}
      added
      name={name}
      over={lines.map((line) => (
        <Note key={line} icon="info" inset>
          {line}
        </Note>
      ))}
      onEnd={end}
    />
  );
}

/** The AI just added, for as long as (or where) the list doesn't have it: its name, its mark, and whether it is mine. */
function useAddedAi(source: AiSource | null) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const accountId = source && "account" in source ? source.account : null;
  const keyId = source && "key" in source ? source.key : null;
  const account = useAiAccounts(orgId, accountId !== null).data?.accounts.find((a) => a.id === accountId);
  const key = useCredentials(orgId, keyId !== null && can(org, "manage_credentials")).data?.find((k) => k.id === keyId);
  return {
    name: account ? accountInLine(t, account) : (key?.label ?? ""),
    mark: account ? <ProviderLogo id={account.provider ?? account.kind} size="sm" /> : <Icon name="key" size={18} />,
    mine: account?.mine ? account.id : null,
  };
}

/**
 * Added with nobody to ask about: it is connected, what that means for the agents to come, and, for whoever may make one
 * on a plan of their own (`account`), an agent that thinks with it. `lines`: what saving a key came to.
 */
function NobodyYet({
  name,
  lines,
  mark,
  isKey,
  account,
  answer,
}: {
  name: string;
  lines: readonly string[];
  mark: ReactNode;
  isKey: boolean;
  account: string | null;
  answer: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory();
  const make = account !== null && makesAgents(org) ? account : null;
  const none = dir.agents.length === 0;
  return (
    <CoverStep
      scene={(y, height) => <ConnectScene y={y} height={height} agents={dir.agents} mark={mark} day />}
      title={t(isKey ? "connectAi.result.saved" : "aiAccounts.addFlow.done", { label: name })}
      line={isKey ? lines.join(" ") : t(none ? "connectAi.forNewAgentsHint" : "aiHub.order.sub")}
      day
      foot={
        <View style={styles.foot}>
          {make ? (
            <Button
              variant="primary"
              wide
              label={t("connectAi.makeAgent")}
              onPress={() => {
                answer();
                // Criar agente takes this screen's place: its back lands where the flow was opened from.
                router.back();
                router.push(`/new-agent?account=${encodeURIComponent(make)}` as never);
              }}
            />
          ) : null}
          <Button
            variant={make ? "secondary" : "primary"}
            wide
            label={t("connectAi.done")}
            onPress={() => {
              answer();
              router.back();
            }}
          />
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { gap: SPACE[4] },
  foot: { gap: SPACE[2] },
});
