import type { Agent, Credential, Edition, MachineAccount } from "@agenteschat/client";
import { keys, useApi, useCredentials, useMachines, useModels } from "@agenteschat/client";
import { accountTitle, type ExistingAi } from "@agenteschat/client/lib/ai-accounts";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { computerName, managedNamed } from "@agenteschat/client/lib/computer";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { brainTool } from "@agenteschat/client/lib/machines";
import {
  dimmedLine,
  FIRST_PLANS,
  FREE_PLAN,
  gateDims,
  kindOf,
  OTHER_PLANS,
  othersOffSystem,
  PLAN_CHOICES,
  type PlanChoice,
  type PlanGate,
  planLabel,
  planMark,
  planOfAccount,
  planOffSystem,
} from "@agenteschat/client/lib/no-ai";
import { agentOnKey, isRightHand, rightHandOnKey } from "@agenteschat/client/lib/right-hand";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet } from "react-native";
import { useOrg } from "@/providers/org";
import {
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Locked,
  ProviderLogo,
  ProviderStack,
  SkeletonList,
  useToast,
} from "@/ui";
import { SCREEN_X, SPACE } from "@/ui/rhythm";
import { ToolOffWayOut } from "../devices/ToolOneClick";
import { PickList } from "../shared/PickList";
import { useGatesWithoutAgent, usePlanGates } from "./ConnectAiSteps";
import { AgentThinks, type Thinks } from "./ConnectEnd";
import { useAskedComputer } from "./ConnectPlan";
import { ConnectScene } from "./ConnectScene";
import { CoverStep } from "./CoverStep";
import { type PushedPage, patchConnectAi } from "./connect-flow";
import { existingNotes, existingRows, haveLayout, PLAN_POLL_MS, pollsPlan, takenFrom } from "./logic";
import { AiRow, alertKeyRefused } from "./parts";
import type { Flow } from "./use-connect-flow";

/** Each plan's gate, and the computer it would sign in on. */
type GateAt = (choice: PlanChoice) => {
  gate: PlanGate;
  computer?: { machineId: string; name: string } | null | undefined;
};

type HaveRow = ReturnType<typeof existingRows>[number];

/** Its plan can't be used on that computer at all: the row dims, and one line under the rows says why. */
const dims = (r: HaveRow, at: GateAt) =>
  r.row.kind === "account" && gateDims(at(planOfAccount(r.row.choice.login)).gate);

const noPlanAt = (at: GateAt) => PLAN_CHOICES.every((c) => gateDims(at(c).gate));

/**
 * The flow's first page: which AI. For the one agent that waits, what the person may give it already comes first, used in
 * one tap. For a team, their own accounts that think for all of them at once, which "Quem usa?" then puts them on.
 */
export function HomeStep({ f }: { f: Flow }) {
  return f.one ? <ForAgent f={f} one={f.one} /> : <ForAny f={f} />;
}

/** Every account the agent may think with ("Ver as N contas"), by whose it is, with a search: one tap uses it. */
export function HaveStep({ f }: { f: Flow }) {
  return f.one ? <AllHave f={f} one={f.one} /> : <ForAny f={f} />;
}

/**
 * What the person may give the agent already (`existingAi`) and what a tap does: it goes on that account or key at once,
 * after a question where somebody else would notice (the agent it is taken from, the person whose plan it is); one more
 * sign-in of an account is asked on its plan's page. `now`: what it thinks with since that tap.
 */
function useHave(f: Flow, one: Agent) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const models = useModels().data?.models ?? [];
  const [polls, setPolls] = useState(false);
  const gates = usePlanGates(orgId, one.id, polls ? PLAN_POLL_MS : false);
  const asks = pollsPlan(gates.gateOf("claude"), gates.edition);
  useEffect(() => setPolls(asks), [asks]);
  // Who manages the agent may give it a workspace key (ADR 0041 §4).
  const credentials = useCredentials(orgId, managesAgent(one));
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState<Thinks | null>(null);
  const { view } = gates;
  const stored = credentials.data ?? [];
  const at: GateAt = (choice) => ({ gate: gates.gateOf(choice), computer: view?.computer });

  const put = async (move: () => Promise<Thinks>) => {
    setBusy(true);
    try {
      const next = await move();
      for (const k of [keys.agentPages(orgId), keys.agents(orgId), keys.aiAccounts(orgId)])
        void qc.invalidateQueries({ queryKey: k });
      setNow(next);
      f.answer();
    } catch (error) {
      const refusal = keyRefusal(t, error);
      if (refusal) alertKeyRefused(t, refusal);
      else toast({ title: errorText(t, error), icon: "x" });
    } finally {
      setBusy(false);
    }
  };
  const onAccount = (a: MachineAccount, moveAccount: boolean) =>
    void put(async () => {
      const brain = { brain: a.kind, account: a.id, ...(moveAccount ? { moveAccount } : {}) };
      qc.setQueryData(keys.agentBrain(orgId, one.id), await api.agents.setBrain(orgId, one.id, brain));
      return { choice: planOfAccount(a), account: a };
    });
  // Tried first: a key kept earlier may have run out of credit, and "now thinks with it" has to be true. An endpoint's
  // has no call of its own to try: its models' last tests say whether it thinks (`keyThinks`).
  const onKey = (key: Credential) =>
    void put(async () => {
      const { check } = await api.agents.checkCredential(orgId, key.id);
      if (isRightHand(one)) await rightHandOnKey(api, orgId, one, key, models);
      else await agentOnKey(api, orgId, { id: one.id, model: one.model, brain: view?.brain }, key, models);
      return {
        key: key.provider === CUSTOM_PROVIDER ? key : { ...key, check },
        outcome: { kind: "agent", agent: one.name },
      };
    });
  const pick = (row: ExistingAi) => {
    if (row.kind === "key") return onKey(row.key);
    const a = row.choice.login;
    if (row.act === "use" || row.act === "move") {
      const move = row.act === "move";
      const lends = !a.mine && a.ownerId !== one.ownerUserId;
      if (!move && !lends) return onAccount(a, false);
      const says = move
        ? t("agentPage.work.brain.accountMove", { agents: takenFrom(a, one.name).join(", ") })
        : t("connectAi.chat.told", { name: firstName(a.ownerName ?? "") });
      return Alert.alert(accountTitle(t, a), says, [
        { text: t("common.cancel"), style: "cancel" },
        { text: t(move ? "mobile.ai.moveHere" : "aiFlow.use"), onPress: () => onAccount(a, move) },
      ]);
    }
    const choice = planOfAccount(a);
    patchConnectAi(f.id, {
      login: { choice, from: a.id, email: a.email, ...(row.act === "again" ? { again: a.id } : {}) },
    });
    f.go({ page: "plan", choice });
  };
  return {
    rows: view ? existingRows(t, view, stored, one.name, i18n.language) : [],
    notes: view ? existingNotes(t, view, stored) : [],
    loading: (!view && !gates.failed) || credentials.isLoading,
    at,
    edition: gates.edition,
    busy,
    now,
    pick,
  };
}

/** Few rows by whose they are, many the three with most room and a row to the rest, then a new one. */
function ForAgent({ f, one }: { f: Flow; one: Agent }) {
  const { t } = useTranslation();
  const { rows, notes, loading, at, edition, busy, now, pick } = useHave(f, one);
  if (now) return <AgentThinks f={f} agent={one} now={now} />;
  const layout = haveLayout(rows, notes);
  const row = (r: HaveRow) => <AiRow key={r.key} row={r} disabled={dims(r, at)} onPress={() => pick(r.row)} />;
  const dimmed = noPlanAt(at) ? undefined : rows.find((r) => dims(r, at));
  return (
    <CoverStep
      scene={(y, height) => <ConnectScene y={y} height={height} agents={[one]} asleep={f.asleep} />}
      title={t("connectAi.titleFor", agentGrammar(one.name))}
    >
      {loading ? (
        <SkeletonList rows={4} />
      ) : (
        <Locked when={busy}>
          {layout.best ? (
            <>
              <GroupedHeader>{t("connectAi.chat.best")}</GroupedHeader>
              <GroupedList>
                {layout.best.map(row)}
                <GroupedRow
                  icon="list"
                  label={t("connectAi.chat.seeAll", { count: rows.length })}
                  chevron
                  onPress={() => f.go({ page: "have" })}
                />
              </GroupedList>
            </>
          ) : null}
          {layout.groups.map((g) => (
            <Fragment key={g.key}>
              {g.rows.length > 0 ? (
                <>
                  <GroupedHeader>{g.label ?? ""}</GroupedHeader>
                  <GroupedList>{g.rows.map(row)}</GroupedList>
                </>
              ) : null}
              {g.note ? <GroupedFooter>{g.note}</GroupedFooter> : null}
            </Fragment>
          ))}
          {dimmed?.row.kind === "account" ? (
            <DimmedWhy choice={planOfAccount(dimmed.row.choice.login)} at={at} edition={edition} />
          ) : null}
          {rows.length > 0 || notes.length > 0 ? <GroupedHeader>{t("connectAi.have.other")}</GroupedHeader> : null}
          <Choices f={f} at={at} edition={edition} />
        </Locked>
      )}
    </CoverStep>
  );
}

function AllHave({ f, one }: { f: Flow; one: Agent }) {
  const { t } = useTranslation();
  const { rows, notes, loading, at, busy, now, pick } = useHave(f, one);
  if (now) return <AgentThinks f={f} agent={one} now={now} />;
  const { groups } = haveLayout(rows, notes, true);
  return (
    <CoverStep
      scene={(y, height) => <ConnectScene y={y} height={height} agents={[one]} asleep={f.asleep} />}
      title={t("connectAi.chat.allTitle")}
      fields
    >
      {loading ? (
        <SkeletonList rows={5} />
      ) : (
        <Locked when={busy}>
          <PickList
            options={groups.flatMap((g) =>
              g.rows.map((r) => ({
                value: r.key,
                label: r.label,
                group: r.group.label,
                groupKey: r.group.key,
                mark: r.mark,
                off: r.off,
                ...(r.sub ? { description: r.sub } : {}),
                ...(r.below ? { below: r.below } : {}),
                keywords: `${r.label} ${r.group.label}`,
                disabled: dims(r, at),
              })),
            )}
            value={undefined}
            onPick={(o) => {
              const picked = rows.find((r) => r.key === o.value);
              if (picked) pick(picked.row);
            }}
            placeholder={t("connectAi.chat.search")}
            searchLabel={t("connectAi.chat.search")}
            noResults={t("connectAi.chat.none")}
            notes={groups.flatMap((g) => (g.note ? [{ key: g.key, text: g.note }] : []))}
          />
        </Locked>
      )}
    </CoverStep>
  );
}

/** For the team that waits, or for nobody in particular ("Adicionar IA"). */
function ForAny({ f }: { f: Flow }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const machineId = useAskedComputer(f);
  const [polls, setPolls] = useState(false);
  const gates = useGatesWithoutAgent(orgId, machineId, polls ? PLAN_POLL_MS : false);
  const asks = pollsPlan(gates.at("claude").gate, gates.edition);
  useEffect(() => setPolls(asks), [asks]);
  const team = f.way === "connect";
  const shared = (gates.accounts ?? []).filter(
    (a) =>
      a.mine && a.shared === true && a.status === "active" && (machineId === undefined || a.machineId === machineId),
  );
  const rows = team ? existingRows(t, { accounts: shared, account: null }, [], "", i18n.language) : [];
  const [first] = rows;
  return (
    <CoverStep
      scene={(y, height) => <ConnectScene y={y} height={height} agents={f.cast} asleep={f.asleep} />}
      title={t(!team ? "aiFlow.title" : isPersonal(org) ? "connectAi.team.titlePersonal" : "connectAi.team.title")}
    >
      {team && gates.loading ? (
        <SkeletonList rows={4} />
      ) : (
        <>
          {first ? (
            <>
              <GroupedHeader>{first.group.label}</GroupedHeader>
              <GroupedList>
                {rows.map((r) => (
                  <AiRow key={r.key} row={r} disabled={dims(r, gates.at)} onPress={() => f.added({ account: r.key })} />
                ))}
              </GroupedList>
              <GroupedHeader>{t("connectAi.have.other")}</GroupedHeader>
            </>
          ) : null}
          <Choices f={f} at={gates.at} edition={gates.edition} />
        </>
      )}
    </CoverStep>
  );
}

/** The other plans' row ends with three of their makers. */
const OTHERS_SHOWN = 3;

/**
 * Which AI, one row each, as the web's `ConnectChoices`: the only line under a name is a fact that changes the pick. A
 * plan that can't sign in now has its mark dimmed and says why on its page; when none can, one line here does.
 */
function Choices({ f, at, edition }: { f: Flow; at: GateAt; edition: Edition | null }) {
  const { t } = useTranslation();
  const [others, setOthers] = useState(false);
  const off = (c: PlanChoice) => planOffSystem(t, at(c).gate);
  const go = (next: PushedPage) => {
    // A new one: no sign-in a row of theirs asked for goes along.
    patchConnectAi(f.id, { login: null });
    f.go(next);
  };
  const plan = (c: PlanChoice, label = planLabel(t, c)) => {
    const system = off(c);
    return (
      <GroupedRow
        key={c}
        leading={<ProviderLogo id={planMark(c)} size="row" off={gateDims(at(c).gate)} />}
        label={label}
        {...(system ? { sub: t("connectAi.offSystem", { system }) } : {})}
        chevron
        onPress={() => go({ page: "plan", choice: c })}
      />
    );
  };
  const offOthers = othersOffSystem(t, off);
  return (
    <>
      <GroupedList>
        {FIRST_PLANS.map((c) => plan(c))}
        {others ? (
          OTHER_PLANS.map((c) => plan(c))
        ) : (
          <GroupedRow
            icon="plus"
            label={t("arrival.connect.others")}
            {...(offOthers ? { sub: offOthers, subLines: 2 } : {})}
            valueLeading={<ProviderStack ids={OTHER_PLANS.slice(0, OTHERS_SHOWN).map(planMark)} />}
            onPress={() => setOthers(true)}
          />
        )}
        {f.mayAddKey ? (
          <GroupedRow icon="key" label={t("connectAi.key.title")} chevron onPress={() => go({ page: "key" })} />
        ) : null}
        {plan(FREE_PLAN, t("arrival.connect.free"))}
      </GroupedList>
      {noPlanAt(at) ? <DimmedWhy choice="claude" at={at} edition={edition} /> : null}
    </>
  );
}

/** Why a plan can't sign in there, once under the rows it dims, and the way out where its program is off there. */
function DimmedWhy({ choice, at, edition }: { choice: PlanChoice; at: GateAt; edition: Edition | null }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const { gate, computer } = at(choice);
  const machine = useMachines(orgId, edition !== null).data?.find((m) => m.id === computer?.machineId);
  const kind = kindOf(choice);
  const toolOff = gate.state === "unsupported" && gate.reason === "tool_off";
  return (
    <>
      <GroupedFooter>
        {dimmedLine(t, gate, {
          edition,
          kind,
          computer: computerName(t, org?.name ?? "", managedNamed(computer), isPersonal(org)),
          machine,
        })}
      </GroupedFooter>
      {toolOff && machine && machine.kind !== "managed" ? (
        <ToolOffWayOut machine={machine} tool={brainTool(kind)} style={styles.out} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // Under a list's footer, on its edge.
  out: { paddingTop: SPACE[2], paddingHorizontal: SCREEN_X },
});
