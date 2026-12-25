import type { Credential, MachineAccount } from "@agenteschat/client";
import {
  keys,
  useAddCredential,
  useAiAccounts,
  useAiStatus,
  useApi,
  useMachines,
  useModels,
} from "@agenteschat/client";
import { accountInLine } from "@agenteschat/client/lib/ai-accounts";
import type { AiChoice as AgentAiChoice } from "@agenteschat/client/lib/ai-choice";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import {
  type AiChoice,
  aiStateOf,
  connectsPlanFor,
  gateDims,
  type PlanChoice,
  planOfAccount,
  planOffSystem,
  planTitle,
} from "@agenteschat/client/lib/no-ai";
import { can, makesAgents } from "@agenteschat/client/lib/permissions";
import { AUTO, keyThinks, providerGuess } from "@agenteschat/client/lib/providers";
import { isRightHand, keyResult, type SavedKey, sceneTeam, settleSavedKey } from "@agenteschat/client/lib/right-hand";
import type { AiSource } from "@agenteschat/client/lib/who-uses";
import { Button, DialogFooter, SettingNote } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type KeyDraft,
  KeyPanel,
  KeyUntested,
  keyInput,
  PlanWithoutAgent,
  useGatesWithoutAgent,
} from "@/components/ai/ConnectAiSteps";
import { EndpointForm } from "@/components/ai/EndpointForm";
import { PlanHold, usePlanHold } from "@/components/ai/plan-hold";
import { ConnectChoices } from "@/components/arrival/ConnectChoices";
import { useDawn } from "@/components/arrival/TeamScene";
import { useOrg } from "@/components/org-context";
import { ProviderKeySelect } from "@/components/ProviderKey";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { BandDialog } from "./BandDialog";
import { RefusedKey } from "./ConnectResult";
import { PlanAnswers } from "./PlanReplies";
import { useWhoList, WhoList } from "./WhoUses";

/**
 * "Adicionar IA" (ADR 0061, addendum of 2026-12-21): the one flow that adds an AI and says who uses it, in one narrow
 * dialog under the sky: which AI, its sign-in (always a new one) or its API key, then "Quem usa {conta}?" with every
 * agent. Where it was opened only picks its first step and who starts checked: Settings, the agents with no AI; an
 * agent, that agent; one more account for another's limit, nobody. `who`: straight to the last step for an AI already
 * there. `onAdded`: no last step, the agent being made under it uses the AI.
 */
export function AddAccountDialog({
  start,
  provider,
  apiKey,
  who: opened,
  agentIds,
  spare = false,
  poll,
  onClose,
  onConnected,
  onAdded,
  onBack,
  onPairComputer,
  onMakeAgent,
}: {
  /** The maker already picked: it opens on its sign-in; `key` (an agent's card asking for it) on the API key. */
  start?: PlanChoice | "key";
  /** With `start` "key": the provider to pick. */
  provider?: string;
  /** With `start` "key": a key pasted in a message, already in its field. */
  apiKey?: string;
  /** An AI already there: only who uses it. */
  who?: AiSource;
  /** The agents it was opened for: they start checked, and a plan signs in on their computer. */
  agentIds?: readonly string[];
  /** One more account for when another reaches its limit: nobody starts checked. */
  spare?: boolean;
  poll: number | false;
  onClose: () => void;
  /** It ended with an AI in place: what waited for one goes on (a message to answer, the onboarding's step). */
  onConnected?: (choice: AiChoice) => void;
  /** Opened over the form of an agent still being made: the AI just added, for that agent to start on. */
  onAdded?: (ai: AgentAiChoice) => void;
  /** Back from the step it opened on: the dialog that closed for this one opens again. */
  onBack?: () => void;
  /** Connect a computer, over this dialog; none on the onboarding. */
  onPairComputer?: () => void;
  /** Criar agente on an account of the person's, where there is no agent yet to use it; none on the onboarding. */
  onMakeAgent?: (accountId: string) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const qc = useQueryClient();
  const toast = useToast();
  // On a billing hold nothing is added: its notice is the whole dialog, whichever step it was opened on.
  const held = usePlanHold();
  const hold = opened ? null : held;
  const status = useAiStatus(org.id, true, poll);
  const machines = useMachines(org.id, agentIds !== undefined, poll);
  const computers = useAiAccounts(org.id, agentIds !== undefined, poll).data?.computers;
  // Where those agents work: of several computers, one the viewer adds accounts to.
  const hosts = machines.data?.filter((m) => m.agents.some((a) => agentIds?.includes(a.id))) ?? [];
  const at = (hosts.find((m) => computers?.some((c) => c.machineId === m.id && c.canAdd)) ?? hosts[0])?.id;
  const gates = useGatesWithoutAgent(org.id, true, poll, at);
  // A key is the workspace's: only who manages keys adds one, anyone else starts on the choices.
  const mayAddKey = can(org, "manage_credentials");
  const [choice, setChoice] = useState<PlanChoice | null>(hold || start === "key" ? null : (start ?? null));
  const [keyOn, setKeyOn] = useState(!hold && start === "key" && mayAddKey);
  // The AI whose agents are asked: the one it was opened for, else the one added here.
  const [added, setAdded] = useState<AiSource | null>(null);
  const [account, setAccount] = useState<MachineAccount | null>(null);
  const source = opened ?? added;
  // An AI that was there before: the list is asked over it, and nothing was added that could wait with nobody on it.
  const there = source !== null && (source === opened || "own" in source);
  const who = useWhoList(source, spare ? "none" : agentIds?.length ? agentIds : opened ? "none" : "idle");
  const forDraft = (ai: AgentAiChoice, label: string) => {
    toast.show(t("aiFlow.connected", { name: label }));
    onClose();
    onAdded?.(ai);
  };
  const key = useKeyStep(provider, apiKey, (saved, outcome) =>
    onAdded
      ? // The workspace's default by now, unless another one still answers for it.
        forDraft(
          { brain: "model", model: AUTO, key: outcome && outcome.kind !== "other" ? null : saved.id },
          saved.label,
        )
      : setAdded({ key: saved.id }),
  );
  const failed = keyOn && !source ? key.refused : null;
  const [footAt, setFootAt] = useState<HTMLElement | null>(null);
  const day = useDawn(source !== null);
  const mine = dir.agents.filter((a) => connectsPlanFor(a, me.user.id));
  const asleep = (id: string) => (aiStateOf(status.data, id) ?? "no_ai") === "no_ai";
  const done = (signedIn: MachineAccount) => {
    const said = [keys.aiAccounts(org.id), keys.planUsage(org.id), keys.brainMachines(org.id), keys.agentPages(org.id)];
    for (const k of said) void qc.invalidateQueries({ queryKey: k });
    if (onAdded && choice) {
      const machineId = gates.at(choice).computer?.machineId ?? null;
      const ai = { brain: signedIn.kind, machineId, account: signedIn.id, model: null };
      return forDraft(ai, accountInLine(t, signedIn));
    }
    setAccount(signedIn);
    setAdded({ account: signedIn.id });
  };
  const onFree = (machineId: string) => {
    if (!onAdded) return setAdded({ own: { kind: "opencode", machineId } });
    onClose();
    onAdded({ brain: "opencode", machineId, account: null, model: null });
  };
  const toKey = () => {
    setChoice(null);
    setKeyOn(true);
  };
  const name = who.name || (account ? accountInLine(t, account) : (key.saved?.label ?? ""));
  // Nobody to ask about (no agent yet, or a server that lists no accounts): it is connected, and that's it.
  const nobody = source !== null && !("own" in source) && !who.loading && (who.missing || who.rows.length === 0);
  const screen = source ? (nobody ? "done" : "who") : keyOn ? (failed ? "failed" : "steps") : choice ? "steps" : "pick";
  // Then a plan's next step is an agent that thinks with it, for whoever may make one.
  const plan = who.ai && "account" in who.ai ? who.ai.account : account;
  const forNew = nobody && plan?.mine && onMakeAgent && makesAgents(org) ? plan : null;
  const title = source
    ? nobody || !name
      ? t(key.saved ? "connectAi.result.saved" : "aiAccounts.addFlow.done", { label: name })
      : t("aiFlow.who", { name })
    : keyOn
      ? failed
        ? t("connectAi.result.refused")
        : t("connectAi.title.api_key")
      : choice
        ? planTitle(t, choice)
        : t("aiFlow.title");
  // Who is under the sky: the agents checked once there is a list. Before it, whom it was opened for, else the person's
  // agents with no AI, which start checked there, else their whole team, awake.
  const picked = who.rows.filter((r) => r.checked).map((r) => r.agent);
  const asked = agentIds ? dir.agents.filter((a) => agentIds.includes(a.id)) : [];
  const idle = mine.filter((a) => asleep(a.id));
  const team = [picked, asked, idle].find((set) => set.length > 0) ?? mine;
  const lead = team.find((a) => isRightHand(a));
  const cast = sceneTeam(team, lead);
  const mark: AiChoice | null =
    source && who.ai
      ? "key" in who.ai
        ? "key"
        : planOfAccount("own" in who.ai ? who.ai.own : who.ai.account)
      : keyOn
        ? "key"
        : choice;
  // From the step it opened on, back to the dialog it came from; any other step goes to the choices.
  const leave =
    onBack &&
    (() => {
      onClose();
      onBack();
    });
  const picks = () => {
    setKeyOn(false);
    setChoice(null);
  };
  const back = added
    ? "own" in added
      ? () => setAdded(null)
      : undefined
    : source || failed
      ? undefined
      : keyOn || choice
        ? ((keyOn ? "key" : choice) === start && leave) || picks
        : leave;
  const end = () => {
    onClose();
    if (mark) onConnected?.(mark);
  };
  const finish = async () => {
    if (await who.finish()) end();
  };
  // Just added, and left as it is: a backup, or its agents (a sign-in made again) go on with it.
  const used = who.rows.some((r) => r.on);
  const leaveIt = () => {
    toast.show(t(used ? "aiFlow.connected" : "aiFlow.spareSaved", { name }));
    end();
  };
  // What saving a key came to: that it was there already, that its maker didn't answer, and who thinks with it where
  // there is nobody to ask about.
  const saved = key.saved ? keyResult(t, nobody ? key.outcome : null, key.saved).lines : [];
  return (
    <BandDialog
      title={title}
      screen={`${keyOn ? "key:" : ""}${screen}`}
      depth={screen}
      onClose={() => !who.saving && onClose()}
      {...(back ? { onBack: back } : {})}
      scene={{
        agents: cast,
        lead: lead?.id,
        awake: source !== null || (team.length > 0 && team.every((a) => !asleep(a.id))),
        day,
        more: team.length - cast.length,
        ...(mark ? { mark, trail: failed ? "failed" : source ? "done" : "walk" } : {}),
      }}
      actsRef={screen === "steps" && !keyOn ? setFootAt : undefined}
      footer={
        failed ? (
          <DialogFooter>
            <Button variant="primary" onClick={key.retry}>
              {t("common.retry")}
            </Button>
          </DialogFooter>
        ) : screen === "done" ? (
          <DialogFooter>
            <Button variant={forNew ? "default" : "primary"} onClick={end}>
              {t("connectAi.done")}
            </Button>
            {forNew && (
              <Button
                variant="primary"
                onClick={() => {
                  end();
                  onMakeAgent?.(forNew.id);
                }}
              >
                {t("connectAi.makeAgent")}
              </Button>
            )}
          </DialogFooter>
        ) : (
          screen === "who" && (
            <DialogFooter bar>
              {!there && used && who.count === 0 ? (
                <Button variant="primary" onClick={leaveIt}>
                  {t("connectAi.done")}
                </Button>
              ) : (
                <>
                  <Button disabled={who.saving} onClick={there ? onClose : leaveIt}>
                    {t(there ? "common.cancel" : "arrival.connect.later")}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={who.loading || who.saving || who.count === 0}
                    loading={who.saving}
                    onClick={() => void finish()}
                  >
                    {who.action}
                  </Button>
                </>
              )}
            </DialogFooter>
          )
        )
      }
    >
      {hold ? (
        <PlanHold hold={hold} />
      ) : failed ? (
        <RefusedKey refusal={failed} />
      ) : source ? (
        <div className="arrival-main__steps">
          {saved.map((line) => (
            <SettingNote key={line} icon="info">
              {line}
            </SettingNote>
          ))}
          {!nobody ? (
            <>
              {!who.loading && who.ai && !("key" in who.ai) && (
                <PlanAnswers ai={who.ai} agents={picked} busy={who.saving} />
              )}
              <WhoList who={who} />
            </>
          ) : (
            !key.saved && (
              <SettingNote icon="check" live>
                {t(dir.agents.length === 0 ? "connectAi.forNewAgentsHint" : "aiHub.order.sub")}
              </SettingNote>
            )
          )}
        </div>
      ) : keyOn ? (
        <KeyStep step={key} />
      ) : choice ? (
        <PlanWithoutAgent
          key={choice}
          choice={choice}
          gates={gates}
          mayAddKey={mayAddKey}
          onKey={toKey}
          {...(onPairComputer ? { onComputer: onPairComputer } : {})}
          onDone={done}
          onFree={onFree}
          actionsAt={footAt}
        />
      ) : (
        <ConnectChoices
          mayAddKey={mayAddKey}
          dims={(c) => gateDims(gates.at(c).gate)}
          offSystem={(c) => planOffSystem(t, gates.at(c).gate)}
          onPick={(next) => (next === "key" ? toKey() : setChoice(next))}
        />
      )}
    </BandDialog>
  );
}

/**
 * The API key's save, kept by the dialog so its title, its sky and its footer follow what it came to. Saved, it becomes
 * the workspace's default where the default can't think (`settleSavedKey`, as in Connect), then the list asks who uses
 * it (`onReady`). An endpoint none of whose models passed a test yet stays on its step. A refused key keeps nothing:
 * `retry` empties the field, the maker stays.
 */
function useKeyStep(
  provider: string | undefined,
  pasted: string | undefined,
  onReady: (key: Credential, outcome: SavedKey | null) => void,
) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const models = useModels();
  const add = useAddCredential(org.id, true);
  const [draft, setDraft] = useState<KeyDraft>(() => ({
    provider: provider === CUSTOM_PROVIDER ? CUSTOM_PROVIDER : providerGuess(pasted, provider),
    apiKey: pasted ?? "",
  }));
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const [saved, setSaved] = useState<Credential>();
  // Whom it reaches by itself; null until then, and where that failed, which said why.
  const [outcome, setOutcome] = useState<SavedKey | null>(null);
  const [settling, setSettling] = useState(false);
  const settle = async (key: Credential) => {
    setSaved(key);
    if (!keyThinks(key)) return;
    setSettling(true);
    let came: SavedKey | null = null;
    try {
      came = await settleSavedKey(api, org.id, key, undefined, models.data?.models ?? []);
    } catch (error) {
      toast.show(errorText(t, error), "error");
    }
    setOutcome(came);
    for (const k of [keys.settings(org.id), keys.credentials(org.id), keys.aiAccounts(org.id)])
      void qc.invalidateQueries({ queryKey: k });
    setSettling(false);
    onReady(key, came);
  };
  const save = () => {
    if (draft.provider === CUSTOM_PROVIDER) return;
    setRefused(null);
    add.mutate(keyInput(draft, draft.provider), {
      onError: (error) => {
        const refusal = keyRefusal(t, error);
        setRefused(refusal);
        if (!refusal) toast.show(errorText(t, error), "error");
      },
      onSuccess: (key) => void settle(key),
    });
  };
  const retry = () => {
    setRefused(null);
    setDraft((d) => ({ ...d, apiKey: "" }));
  };
  return { draft, setDraft, saving: add.isPending || settling, refused, saved, outcome, settle, save, retry };
}

/** The API key's step: the maker, its steps and the key, saved here (`useKeyStep`). */
function KeyStep({ step }: { step: ReturnType<typeof useKeyStep> }) {
  const { org } = useOrg();
  const { draft, setDraft, saved } = step;
  return (
    <div className="arrival-main__steps">
      {!saved && (
        <ProviderKeySelect
          value={draft.provider}
          disabled={step.saving}
          onChange={(provider) => setDraft((d) => ({ ...d, provider }))}
        />
      )}
      <KeyPanel
        draft={draft}
        onDraft={setDraft}
        more
        saved={saved !== undefined}
        savedNote={
          saved && !keyThinks(saved) ? (
            <KeyUntested cred={saved} onTested={(key) => void step.settle(key)} />
          ) : undefined
        }
        saving={step.saving}
        onSave={step.save}
        endpoint={<EndpointForm orgId={org.id} onDone={(key) => void step.settle(key)} />}
      />
    </div>
  );
}
