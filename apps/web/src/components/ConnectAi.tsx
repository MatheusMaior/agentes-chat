import type { Agent, Credential, MachineAccount } from "@agenteschat/client";
import {
  keys,
  useAddCredential,
  useAiAccounts,
  useAiStatus,
  useApi,
  useCredentials,
  useMachines,
  useModels,
} from "@agenteschat/client";
import { ownsAgentMe } from "@agenteschat/client/lib/agent-owner";
import { accountInLine, ownSignInLower, pickable } from "@agenteschat/client/lib/ai-accounts";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import { firstName, namesText, rosterText } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  type AgentAi,
  type AiChoice,
  ALL_AGENTS,
  agentAi,
  aiStateOf,
  allAgents,
  type ConnectWay,
  choiceOfIntent,
  connectWay,
  defaultTarget,
  type ExistingSignIn,
  FREE_PLAN,
  gateDims,
  kindOf,
  maySetAgentAi,
  noAiLockedLine,
  type PlanChoice,
  planLabel,
  planOfAccount,
  planOffSystem,
  planTitle,
  signsInOnce,
} from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { geminiPersonal, planOf } from "@agenteschat/client/lib/plans";
import { keyThinks, providerGuess } from "@agenteschat/client/lib/providers";
import {
  isRightHand,
  keyResult,
  rightHandOnKey,
  type SavedKey,
  sceneTeam,
  settleSavedKey,
} from "@agenteschat/client/lib/right-hand";
import type { AiSource } from "@agenteschat/client/lib/who-uses";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { AvatarStack, Button, Checkbox, DialogFooter, Icon, SettingNote } from "@agenteschat/ui";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AddAccountDialog } from "@/components/ai/AddAccountDialog";
import { BandDialog } from "@/components/ai/BandDialog";
import {
  DimmedWhy,
  type ExistingUsed,
  FaceStrip,
  type KeyDraft,
  KeyPanel,
  KeyUntested,
  keyInput,
  PlanAudience,
  PlanPanel,
  type PlanStage,
  useExistingAi,
  usePlanGates,
} from "@/components/ai/ConnectAiSteps";
import { ConnectResult, RefusedKey } from "@/components/ai/ConnectResult";
import { EndpointForm } from "@/components/ai/EndpointForm";
import { usePlanHold } from "@/components/ai/plan-hold";
import { SignInAgain } from "@/components/ai/SignInAgain";
import { AudienceCard } from "@/components/arrival/AudienceCard";
import { ConnectChoices } from "@/components/arrival/ConnectChoices";
import { bestHave, ConnectHave, haveId } from "@/components/arrival/ConnectHave";
import { useDawn } from "@/components/arrival/TeamScene";
import { FootNote } from "@/components/FootNote";
import { NEW_AGENT_EVENT } from "@/components/new-agent/events";
import type { NewAgentRequest } from "@/components/new-agent/new-agent-context";
import { useOrg } from "@/components/org-context";
import { KeyRefused, ProviderKeySelect } from "@/components/ProviderKey";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";
import "./no-ai.css";
import { type ConnectAiRequest, useConnectAi } from "./connect-ai-context";

export {
  type AnswerState,
  type ConnectAi,
  ConnectAiProvider,
  type ConnectAiRequest,
  useConnectAi,
  useMayConnectAi,
} from "./connect-ai-context";

/*
 * "Conectar uma IA" (ADR 0061, addendum of 2026-12-21): what opens wherever something says an agent has no AI (the
 * banner, the agent's card, the receipt under a message, its "Sem IA" chip, the widgets). For agents that wait for one
 * it is the narrow dialog under the sky (ADR 0160, addendum: `BandDialog`): what the person already has first, then
 * which AI, then that AI's own steps, and who woke. Everything else is "Adicionar IA" (`AddAccountDialog`), which asks
 * who uses it. Connected from a card or a message, the agent then answers it by itself.
 */

/** A chosen plan's steps, named as its maker sells it; the key's, as the picker names it. */
const stepTitle = (t: TFunction, choice: AiChoice) =>
  choice === "key" ? t("connectAi.title.api_key") : planTitle(t, choice);

/**
 * A plan's title where its panel is (`PlanStage`): which of the person's accounts the agent (`agent`; none: all of them)
 * will use, or another account to sign in; else the plan's steps (`stepTitle`).
 */
const panelTitle = (t: TFunction, choice: AiChoice, stage: PlanStage | null, agent?: string) => {
  if (choice === "key" || !stage) return stepTitle(t, choice);
  const brand = planLabel(t, choice);
  if (stage.kind === "other") return t("connectAi.which.other", { brand });
  return agent
    ? t("connectAi.which.title", { brand, ...agentGrammar(agent) })
    : t("connectAi.which.titleAll", { brand });
};

/** How many names a line of who stayed without an AI says before "and N more". */
const NAMES_TEAM = 3;

type ConnectAiDialogProps = {
  request: ConnectAiRequest;
  poll: number | false;
  settingUp: boolean;
  onClose: () => void;
  onConnected: (choice: AiChoice) => void;
  /** Connect a computer, in place over this dialog. */
  onPairComputer: () => void;
};

/** Criar agente, on this plan account of the person's. */
const makeAgentWith = (accountId: string) => {
  const detail: NewAgentRequest = { accountId };
  window.dispatchEvent(new CustomEvent(NEW_AGENT_EVENT, { detail }));
};

/** A request for the person's team, not for one agent: whoever of them has no AI. */
const asksTeam = (r: ConnectAiRequest) =>
  !r.chat && (r.agentIds?.length ? r.agentIds.length >= 2 : r.agentId === undefined);

/** Whether it is "Adicionar IA" whoever waits: asked for as such, an API key, an agent still being made. */
const addsAi = (r: ConnectAiRequest) =>
  r.account === true ||
  r.who !== undefined ||
  r.forNewAgent === true ||
  r.apiKey !== undefined ||
  r.intent === "api_key";

/**
 * Connect an AI, for the agents that wait for one: it knows whom, so nothing asks who uses it. Else "Adicionar IA" and
 * who uses it (ADR 0061, addendum of 2026-12-21), in the same look: asked for as such (`addsAi`), nobody of the
 * person's waiting, or someone else's agent the person may only give a workspace key. An agent whose AI isn't theirs to
 * set says who sets it. Decided once, as the agents and their AI load: connecting changes who waits. On a billing hold
 * nothing connects, whatever was asked: "Adicionar IA" says so.
 */
export function ConnectAiDialog(props: ConnectAiDialogProps) {
  const { again, ...asked } = props.request;
  return again ? (
    <SignInAgain
      accountId={again}
      onClose={props.onClose}
      onDone={props.onConnected}
      gone={<AskedDialog {...props} request={{ ...asked, account: true }} />}
    />
  ) : (
    <AskedDialog {...props} />
  );
}

function AskedDialog(props: ConnectAiDialogProps) {
  const { request } = props;
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const machines = useMachines(org.id);
  const held = usePlanHold() !== null;
  const asks = asksTeam(request);
  const waits =
    asks &&
    dir.agents.some(
      (a) =>
        (ownsAgentMe(a, me.user.id) || isRightHand(a)) &&
        (request.agentIds?.length ? request.agentIds.includes(a.id) : true) &&
        (aiStateOf(status.data, a.id) ?? "no_ai") === "no_ai",
    );
  const one = asks ? undefined : agentAsked(request, dir.agentById);
  const coming = useComing(request.agentIds?.length ? request.agentIds : request.agentId ? [request.agentId] : []);
  const known = addsAi(request) || !(dir.loading || status.isPending || machines.isPending || coming);
  const [kept, setKept] = useState<ConnectWay>();
  const way = kept ?? connectWay({ adds: addsAi(request), one, waits }, me.user.id, org);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as they load
  useEffect(() => {
    if (known) setKept(way);
  }, [known]);
  if (!known) return null;
  if (way === "locked" && !held) return <WhoConnects request={request} onClose={props.onClose} />;
  if (way === "connect" && !held) return <ConnectAiFlow {...props} />;
  const { intent } = request;
  const start =
    way === "key" || intent === "api_key" || request.apiKey
      ? "key"
      : (request.start ?? (intent === "claude" || intent === "chatgpt" ? intent : undefined));
  const agentIds = request.agentIds ?? (request.agentId ? [request.agentId] : undefined);
  return (
    <AddAccountDialog
      {...(start ? { start } : {})}
      {...(request.provider ? { provider: request.provider } : {})}
      {...(request.apiKey ? { apiKey: request.apiKey } : {})}
      {...(request.who ? { who: request.who } : {})}
      {...(agentIds ? { agentIds } : {})}
      {...(request.forNewAgent ? { onAdded: request.onAdded ?? (() => {}) } : {})}
      spare={request.spare === true}
      poll={props.poll}
      onClose={props.onClose}
      onConnected={props.onConnected}
      {...(request.onBack ? { onBack: request.onBack } : {})}
      onPairComputer={props.onPairComputer}
      {...(props.settingUp ? {} : { onMakeAgent: makeAgentWith })}
    />
  );
}

/** Whether one of these agents, just made, is on its way into the directory: the list being read, or read this instant. */
function useComing(ids: readonly string[]) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const queryKey = keys.agents(org.id);
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const read = useQueryClient().getQueryData<Agent[]>(queryKey);
  return ids.some((id) => !dir.agentById.has(id) && (reading || read?.some((a) => a.id === id)));
}

/** The one agent a request is for: named, or alone on its list. */
const agentAsked = (r: ConnectAiRequest, byId: ReadonlyMap<string, Agent>) =>
  byId.get(r.agentId ?? (r.agentIds?.length === 1 ? (r.agentIds[0] ?? "") : ""));

/** Someone else's agent, whose AI this person can't set: who does, and the way to them. */
function WhoConnects({ request, onClose }: { request: ConnectAiRequest; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const agent = agentAsked(request, dir.agentById);
  if (!agent) return null;
  const owner = agent.ownerUserId === me.user.id ? undefined : dir.memberById.get(agent.ownerUserId ?? "");
  return (
    <BandDialog
      title={t("connectAi.titleFor", agentGrammar(agent.name))}
      screen="pick"
      onClose={onClose}
      scene={{ agents: [agent], lead: agent.id, awake: false, day: 0 }}
      footer={
        <DialogFooter>
          <Button onClick={onClose}>{t("common.close")}</Button>
          {owner && (
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                void navigate({
                  to: "/org/$orgId/dm/person/$userId",
                  params: { orgId: org.id, userId: owner.userId },
                });
              }}
            >
              {t("audience.messageOwner", { owner: firstName(owner.name) })}
            </Button>
          )}
        </DialogFooter>
      }
    >
      <SettingNote icon="lock">{noAiLockedLine(t, agent, dir.ownerName(agent))}</SettingNote>
    </BandDialog>
  );
}

function ConnectAiFlow({ request, poll, settingUp, onClose, onConnected, onPairComputer }: ConnectAiDialogProps) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id, true, poll);
  // Another dialog in place of this one: the right hand's own Connect from the team's end.
  const connect = useConnectAi();
  const qc = useQueryClient();
  const add = useAddCredential(org.id, true);
  const api = useApi();
  const toast = useToast();
  const models = useModels();
  // An API key is the organization's (admins); a plan thinks only for its owner's agents (ADR 0059 §3).
  const mayAddKey = can(org, "manage_credentials");
  // The team's right hand thinks with each person's own AI (ADR 0137 §11): everyone's to connect for their DM.
  const mine = dir.agents.filter((a) => ownsAgentMe(a, me.user.id) || isRightHand(a));
  const machines = useMachines(org.id, true, poll);
  const machineOf = (id: string) => machines.data?.find((m) => m.agents.some((a) => a.id === id))?.id;
  const asleep = (id: string) => (aiStateOf(status.data, id) ?? "no_ai") === "no_ai";
  // Past its own screens, Back goes to the dialog it was opened from, when there is one.
  const leave = request.onBack
    ? () => {
        onClose();
        request.onBack?.();
      }
    : undefined;
  // Opened for several agents or none (the channel's notice, the first-run list, a team just made, a receipt or a card
  // for several agents, the onboarding's AI step): for every agent of the person's that can't think, on the computer of
  // the first of them since a plan signs in on one computer (ADR 0160, addendum).
  // The right hand never has a computer (ADR 0137), so it never picks the one a plan signs in on: that is the first
  // other agent's. It wakes with the others and comes last, so neither whom a plan's panel is for nor whose computer
  // it reads is ever the right hand. One agent alone to wake, the right hand too, is no team: the dialog is its own.
  const teamAsk = asksTeam(request);
  const handOf = (id: string) => isRightHand(dir.agentById.get(id));
  // Kept as the dialog opened, once the agents and their AI are known (`ConnectAiDialog`): connecting changes both.
  const [{ ids: teamIds, alone }] = useState((): { ids: string[]; alone?: string } => {
    if (!teamAsk) return { ids: [] };
    const waiting = (request.agentIds?.length ? request.agentIds : mine.map((a) => a.id)).filter(
      (id) => mine.some((a) => a.id === id) && asleep(id),
    );
    const lead = waiting.find((id) => !handOf(id));
    const where = lead === undefined ? null : (machineOf(lead) ?? null);
    const ids = [
      ...waiting.filter((id) => !handOf(id) && (machineOf(id) ?? null) === where),
      ...waiting.filter((id) => handOf(id)),
    ];
    return ids.length >= 2 ? { ids } : { ids: [], alone: ids[0] };
  });
  const team = teamIds.length > 0;
  // The one agent the dialog is for: the one asked for, or the only one of the team without an AI.
  const asked = teamAsk ? (alone ? dir.agentById.get(alone) : undefined) : agentAsked(request, dir.agentById);
  // "All agents" from a conversation: its agent first, then the person's other agents that can't think either, on
  // the same computer (a plan signs in on one computer). The right hand is everyone's to connect (ADR 0137 §11) and
  // has no computer, and someone else's agent is asked about alone, so each is always for it alone.
  const [chatSet] = useState(() =>
    !asked
      ? []
      : isRightHand(asked) || !ownsAgentMe(asked, me.user.id)
        ? [asked.id]
        : [
            asked.id,
            ...mine
              .filter(
                (a) =>
                  a.id !== asked.id &&
                  !isRightHand(a) &&
                  asleep(a.id) &&
                  (machineOf(a.id) ?? null) === (machineOf(asked.id) ?? null),
              )
              .map((a) => a.id),
          ],
  );
  // Whom of them it is for ("Choose": all of them until the person narrows it), the list being edited meanwhile, and
  // each new start for those a round left without an AI ("Connect Lia").
  const [teamPick, setTeamPick] = useState<string[]>();
  const forTeam = teamPick ?? teamIds;
  const [draftPick, setDraftPick] = useState<string[] | null>(null);
  const [round, setRound] = useState(0);
  // The end counts the whole team across those rounds (`whole`, set by the first "Connect Lia"), names why each agent
  // passed over stayed without an AI (its login's reason), and says what they think with: the account signed in.
  const [whole, setWhole] = useState<string[]>();
  const [why, setWhy] = useState<Record<string, string | null>>({});
  const [nobody, setNobody] = useState(false);
  const [thinksWith, setThinksWith] = useState<MachineAccount | null>(null);
  // Outside the team: the agents that think with the plan now, which may not be every one it was for.
  const [woken, setWoken] = useState<string[]>([]);
  const dom = useId();
  // Asked for on one AI (a new agent's plan, a card's "Sign in again"), it is for that agent alone.
  const [scope, setScope] = useState<"all" | "one" | undefined>(request.start && asked ? "one" : undefined);
  const several = chatSet.length >= 2;
  const wide = several && scope !== "one";
  const only = team ? (forTeam.length === 1 ? forTeam[0] : undefined) : wide ? undefined : asked?.id;
  const one = only ? dir.agentById.get(only) : undefined;
  const rightHand = isRightHand(one);
  // In the order asked for: the conversation's agent leads "All agents", so its computer is the one a plan signs in on.
  const pool = one ? [one.id] : team ? forTeam : wide ? chatSet : null;
  const pooled = pool ? pool.flatMap((id) => dir.agentById.get(id) ?? []) : mine;
  const agents = pooled.map((a) => ({
    id: a.id,
    name: a.name,
    appearance: lookOf(a),
    initials: dir.agentInitials(a.id),
  }));
  // Whom a plan signs in for, among other agents: never the right hand, which has no computer (its AI follows the
  // person's), so its missing computer never picks the set or whom the panel is for. Alone, it is its own.
  const others = agents.filter((a) => !handOf(a.id));
  const planAgents = others.length > 0 ? others : agents;
  // The agents a plan or a key was connected for here: they think with it before the AI status says so.
  const [linked, setLinked] = useState<Record<string, AiChoice>>({});
  // From a conversation an agent that can't think has no AI, whatever it is set to (a plan nobody is signed in to):
  // "All agents" on the first screen and in a plan's panel are then the same agents.
  const aiOf = (id: string): AgentAi =>
    linked[id] ?? ((asked || team) && asleep(id) ? null : agentAi(dir.agentById.get(id), aiStateOf(status.data, id)));
  const hasAi = (id: string) => aiOf(id) !== null;
  // By the AI status, as its "Sem IA" chip: an agent on a plan whose sign-in is gone has none either.
  const noAi = (id: string) => !linked[id] && (aiStateOf(status.data, id) ?? "no_ai") === "no_ai";
  const accounts = useAiAccounts(org.id);
  const setOf = (c: AiChoice) =>
    c === "key"
      ? []
      : allAgents({
          choice: c,
          agents: planAgents,
          aiOf,
          machineOf,
          sharedOn: (id) =>
            signsInOnce(
              c,
              accounts.data?.computers.find((m) => m.machineId === id),
            ),
        });
  // Only a pick is kept; else whom it's for is worked out on each render.
  const [pickedTarget, setPickedTarget] = useState<string>();
  // Held once a sign-in starts (`onStart`): every move it makes gives an agent an AI, which would move the default.
  const [heldReader, setHeldReader] = useState<string>();
  // For all of them, the agent of the conversation is still the one a plan that can't be shared signs in for.
  const aimed = {
    agents: planAgents,
    hasAi,
    // For the team, its plan's panel is for all of them whenever the plan may sign in for more than one.
    picked: pickedTarget ?? (team ? ALL_AGENTS : undefined),
    ...(wide || team ? { host: asked?.id ?? request.agentId } : { asked: asked?.id }),
  };
  // With no set, the agent whose computer the panel reads, "All agents" too (they're on that one's computer).
  const reader = heldReader ?? defaultTarget({ ...aimed, set: [] });
  const gates = usePlanGates(org.id, reader, poll);
  // Who manages the one agent it is for may give it a workspace key (ADR 0041 §4).
  const credentials = useCredentials(org.id, managesAgent(one));
  const { gateOf } = gates;
  // The plan behind a computer's own sign-in, as that computer says it.
  const ownPlanOf = (c: PlanChoice) => gates.row?.own?.[kindOf(c)]?.plan ?? null;
  const offSystem = (c: PlanChoice) => planOffSystem(t, gateOf(c));
  const [used, setUsed] = useState<ExistingUsed | null>(null);
  const [login, setLogin] = useState<ExistingSignIn | null>(null);
  // Where a plan's panel is (its list of the person's accounts, or another sign-in): the title asks it.
  const [planStage, setPlanStage] = useState<PlanStage | null>(null);
  // An AI already picked (`start`, a message that asked for Claude or ChatGPT) opens on its steps.
  const asksFor = request.start ?? choiceOfIntent(request.intent);
  const [picked, setPicked] = useState<AiChoice | null>(asksFor);
  const choice = picked ?? "claude";
  const all = setOf(choice).map((a) => ({ ...a, done: aiOf(a.id) === choice }));
  const target = defaultTarget({ ...aimed, set: all });
  const [draft, setDraft] = useState<KeyDraft>(() => ({
    provider: request.provider === CUSTOM_PROVIDER ? CUSTOM_PROVIDER : providerGuess(undefined, request.provider),
    apiKey: "",
  }));
  // Anything connected shows Done; only a saved key closes the key's field (after a plan, it's for the other agents).
  const [connected, setConnected] = useState(false);
  // Its first screen is the choices; a pick moves on to that plan's steps, and Back returns to the choices.
  const [chosen, setChosen] = useState(asksFor !== null);
  // An account picked for every agent: its plan's panel uses it at once.
  const [use, setUse] = useState<MachineAccount>();
  // What the person already has: the row picked (the best one until they pick), or the choices of a new one instead.
  const [haveSel, setHaveSel] = useState<string>();
  const [adding, setAdding] = useState(false);
  // Many accounts: the list of every one, under its search.
  const [allOpen, setAllOpen] = useState(false);
  // Where a plan's panel puts its own two actions (an account to use, another sign-in): the dialog's footer.
  const [footAt, setFootAt] = useState<HTMLElement | null>(null);
  const day = useDawn(connected);
  const [keySaved, setKeySaved] = useState(false);
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  // A key its provider refused: a screen of its own, the night and a broken trail, and a way to try again.
  const failed = choice === "key" ? refused : null;
  // `connectedNow`: what was connected, when it isn't the choice on screen (an account the person already had).
  const done = (connectedNow: AiChoice = choice) => {
    setConnected(true);
    void qc.invalidateQueries({ queryKey: keys.aiStatus(org.id) });
    // What "Quem pensa" lists (a new agent's step, an agent's page): the plan's models there are ready now.
    void qc.invalidateQueries({ queryKey: keys.brainMachines(org.id) });
    onConnected(connectedNow);
  };
  // The right hand among the agents it was opened for (one, or the whole team with no AI yet): the key becomes the
  // workspace's AI, so its DM answers with it too.
  const hand = rightHand
    ? one
    : forTeam.flatMap((id) => {
        const a = dir.agentById.get(id);
        return a && isRightHand(a) && noAi(a.id) ? [a] : [];
      })[0];
  // The one agent the dialog is for, the right hand aside: a key saved here goes on it. Else it is for every agent.
  const keyAgent = one && !hand ? one : undefined;
  // What the save came to (`settleSavedKey`); null where moving onto it failed, which said why.
  const [savedKey, setSavedKey] = useState<{ key: Credential; outcome: SavedKey | null }>();
  const [makingDefault, setMakingDefault] = useState(false);
  const settleKey = async (key: Credential) => {
    try {
      const agent = keyAgent && { ...keyAgent, brain: keyAgent.brain?.kind };
      const outcome = await settleSavedKey(api, org.id, key, agent, models.data?.models ?? []);
      setSavedKey({ key, outcome });
      if (keyAgent) {
        void qc.invalidateQueries({ queryKey: keys.agents(org.id) });
        void qc.invalidateQueries({ queryKey: keys.agentBrain(org.id, keyAgent.id) });
      }
      if (outcome.kind === "made") void qc.invalidateQueries({ queryKey: keys.settings(org.id) });
    } catch (error) {
      setSavedKey({ key, outcome: null });
      toast.show(errorText(t, error), "error");
    }
  };
  const keyForAll = async (key: Credential) => {
    setMakingDefault(true);
    try {
      await api.agents.makeDefaultCredential(org.id, key.id);
      setSavedKey({ key, outcome: { kind: "all" } });
      void qc.invalidateQueries({ queryKey: keys.settings(org.id) });
      void qc.invalidateQueries({ queryKey: keys.aiStatus(org.id) });
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setMakingDefault(false);
    }
  };
  // A workspace endpoint none of whose models passed a test yet stays on its panel, which tests them. A key that thinks
  // has a screen of its own (`thought`).
  const savedLine = savedKey && !keyThinks(savedKey.key) && (
    <KeyUntested cred={savedKey.key} onTested={(key) => setSavedKey({ ...savedKey, key })} />
  );
  const saveKey = () => {
    if (draft.provider === CUSTOM_PROVIDER) return;
    setRefused(null);
    add.mutate(keyInput(draft, draft.provider), {
      onError: (error) => {
        setRefused(keyRefusal(t, error));
        if (!keyRefusal(t, error)) toast.show(errorText(t, error), "error");
      },
      onSuccess: async (key) => {
        // The right hand asked for a key ("Usar uma chave de API"): the workspace's AI from now on, and the person's
        // own DM goes back to it.
        if (hand) {
          const moved = await rightHandOnKey(api, org.id, hand, key, models.data?.models ?? []).then(
            () => true,
            (error) => {
              toast.show(errorText(t, error), "error");
              return false;
            },
          );
          void qc.invalidateQueries({ queryKey: keys.agents(org.id) });
          void qc.invalidateQueries({ queryKey: keys.agentBrain(org.id, hand.id) });
          setSavedKey({ key, outcome: moved ? { kind: "agent", agent: hand.name } : null });
        } else await settleKey(key);
        setKeySaved(true);
        done();
      },
    });
  };
  // What saving a key came to, as a screen of its own (ADR 0160, addendum of 2026-12-13): a key that thinks says who
  // thinks with it now, under the day; a refused one says why under the night (`failed`), and tries again with an
  // empty field. The dialog's title says which.
  const thought = choice === "key" && savedKey && keyThinks(savedKey.key) ? savedKey : undefined;
  const result = thought && keyResult(t, thought.outcome, thought.key);
  const retry = () => {
    setRefused(null);
    setDraft((d) => ({ ...d, apiKey: "" }));
  };
  const keyEnd =
    thought && result ? (
      <ConnectResult lines={result.lines}>
        {thought.outcome?.kind === "other" && (
          <Button loading={makingDefault} disabled={makingDefault} onClick={() => void keyForAll(thought.key)}>
            {t("connectAi.key.useForAll")}
          </Button>
        )}
      </ConnectResult>
    ) : failed ? (
      <RefusedKey refusal={failed} />
    ) : null;
  const retryFooter = (
    <DialogFooter>
      <Button variant="primary" onClick={retry}>
        {t("common.retry")}
      </Button>
    </DialogFooter>
  );

  const keySelect = mayAddKey && !keySaved && !failed && (
    <ProviderKeySelect
      value={draft.provider}
      disabled={add.isPending}
      onChange={(provider) => setDraft((d) => ({ ...d, provider }))}
    />
  );
  const panel =
    choice === "key" ? (
      <KeyPanel
        draft={draft}
        onDraft={setDraft}
        more
        locked={!mayAddKey}
        saved={keySaved}
        savedNote={savedLine || undefined}
        saving={add.isPending}
        onSave={saveKey}
        endpoint={
          <EndpointForm
            orgId={org.id}
            onDone={async (key) => {
              await settleKey(key);
              setKeySaved(true);
              done();
            }}
          />
        }
      />
    ) : (
      <PlanPanel
        key={`${choice}:${round}`}
        choice={choice}
        gates={gates}
        justReady={request.ready}
        agents={planAgents}
        all={all}
        target={target}
        onStart={() => {
          setPickedTarget(target);
          setHeldReader(reader);
        }}
        // AI status can turn ready before the directory reports the plan. Keep each successful sign-in
        // in the group while the remaining agents finish or retry.
        onAssigned={(id) => setLinked((l) => ({ ...l, [id]: choice }))}
        {...(login?.choice === choice ? { login } : {})}
        {...(use && planOfAccount(use) === choice ? { use } : {})}
        actionsAt={footAt}
        onStage={setPlanStage}
        onKey={() => {
          setPicked("key");
          setLogin(null);
        }}
        onComputer={onPairComputer}
        {...(team
          ? {
              // Any agent may be passed over, the last too; the end then says why it stayed without an AI.
              onSkip: (id: string, reason: string | null) => setWhy((w) => ({ ...w, [id]: reason })),
            }
          : {})}
        onDone={(ids, account) => {
          // Every agent of the round passed over: the end says nobody woke, with no dawn and nothing answered.
          if (ids.length === 0) return setNobody(true);
          setPickedTarget(target);
          setWoken(ids);
          setLinked((l) => ({ ...l, ...Object.fromEntries(ids.map((id) => [id, choice])) }));
          if (account) setThinksWith(account);
          done();
        }}
      />
    );
  // What was connected or picked here, for who else uses it: "Quem usa?" (`AddAccountDialog`), over the agents this
  // dialog wasn't for. Without them, more accounts of the same maker: straight to its next sign-in.
  const onKey = thought?.key ?? used?.key;
  const onAccount = thinksWith ?? used?.account;
  const now: AiSource | null = onKey ? { key: onKey.id } : onAccount ? { account: onAccount.id } : null;
  const last = used?.choice ?? choice;
  const more =
    now !== null &&
    !settingUp &&
    dir.agents.some((a) => !linked[a.id] && !isRightHand(a) && maySetAgentAi(a, me.user.id, org));
  const goOn =
    connect &&
    (more ? (
      <Button onClick={() => connect.open({ who: now })}>{t("aiFlow.more")}</Button>
    ) : (
      last !== "key" && (
        <Button onClick={() => connect.open({ account: true, start: last })}>
          {t("aiAccounts.addFlow.another", { brand: planLabel(t, last) })}
        </Button>
      )
    ));
  const doneFooter = (
    <DialogFooter>
      {goOn}
      <Button variant="primary" onClick={onClose}>
        {t("connectAi.done")}
      </Button>
    </DialogFooter>
  );
  // What the person already has is read for the agent whose computer the panel reads (the team's first).
  const askedAgent = agents.find((a) => a.id === (team ? reader : asked?.id)) ?? { id: "", name: "" };
  const have = useExistingAi({
    gates,
    agent: askedAgent,
    credentials: credentials.data ?? [],
    onUsed: (id, next) => {
      setLinked((l) => ({ ...l, [id]: next.choice }));
      setUsed(next);
      done(next.choice);
    },
  });
  const rowsOf = (ids: readonly string[]) => ids.flatMap((id) => dir.agentById.get(id) ?? []);
  const faces = (ids: readonly string[]) =>
    rowsOf(ids).map((a) => ({ id: a.id, name: a.name, appearance: lookOf(a), initials: dir.agentInitials(a.id) }));
  if (team) {
    // For the whole team (ADR 0160, addendum): which AI under one line saying for whom, whom of them, then the plan's
    // steps (one login per agent in turn where it can't share one sign-in there), and who woke.
    const dims = (c: PlanChoice) => gateDims(gateOf(c));
    // Only what thinks for all of them at once: the person's own accounts there, signed in, shared with all their agents.
    const rows = (have.rows ?? []).filter(
      (r) =>
        r.kind === "account" &&
        r.act === "use" &&
        r.choice.login.shared === true &&
        r.choice.login.mine &&
        r.choice.login.status === "active",
    );
    const choosing = draftPick !== null;
    const pickDraft = draftPick ?? [];
    const picking = !chosen && rows.length > 0 && !adding && !choosing;
    const selected = picking ? rows.find((r) => haveId(r) === (haveSel ?? bestHave(rows, dims))) : undefined;
    const account = selected?.kind === "account" ? selected.choice.login : undefined;
    const pick = (next: AiChoice, a?: MachineAccount) => {
      setPicked(next);
      setLogin(null);
      setUse(a);
      setChosen(true);
      if (next !== choice) setHeldReader(undefined);
    };
    const listing = picking && allOpen;
    const nameOf = (id: string | undefined) => (id ? (dir.agentById.get(id)?.name ?? "") : "");
    // The whole team, across "Connect Lia" rounds. An agent woke once a plan was connected for it here or the AI
    // status says it thinks; the right hand only by the status (read again as a round ends), since a plan's steps
    // never sign in for it.
    const everyone = whole ?? forTeam;
    const awoke = (id: string) => !asleep(id) || (!handOf(id) && linked[id] !== undefined);
    const woke = everyone.filter(awoke);
    const stayed = everyone.filter((id) => !awoke(id));
    // Those a round may go again for, and the right hand left without an AI, which has its own Connect.
    const left = stayed.filter((id) => !handOf(id));
    const handLeft = stayed.find(handOf);
    const thinking = woke.filter((id) => !handOf(id));
    // Done with a plan: who woke, who didn't and why, and whom they answer; or nobody, every agent passed over. A key's
    // own panel says it is saved.
    const finished = choice !== "key" && (nobody || (connected && woke.length > 0));
    // On a plan's steps: an end (nobody woke too, a refused key) has no way back to them, and no trail still walking.
    const stepping = chosen && !connected && !finished && !failed;
    // A personal workspace has no team (ADR 0159): its agents, in its own words.
    const personal = isPersonal(org);
    // What they think with: the account signed in, else the plan's name.
    // "o seu {{plan}}": the name its owner gave it, else the plan's.
    const plan = choice === "key" ? "" : thinksWith?.named === true ? thinksWith.label : planLabel(t, choice);
    const screen = choosing
      ? "agents"
      : finished || thought
        ? "done"
        : failed
          ? "failed"
          : chosen
            ? "steps"
            : listing
              ? "all"
              : adding && rows.length > 0
                ? "other"
                : "pick";
    const title =
      screen === "agents"
        ? t("connectAi.team.pickTitle")
        : finished
          ? woke.length === 0
            ? t("connectAi.team.wokeNone")
            : stayed.length === 0 && everyone.length > 1
              ? t(personal ? "connectAi.team.wokeAllPersonal" : "connectAi.team.wokeAll")
              : t("connectAi.team.woke", { count: woke.length })
          : result
            ? result.title
            : failed
              ? t("connectAi.result.refused")
              : chosen
                ? panelTitle(t, choice, planStage)
                : listing
                  ? t("connectAi.chat.allTitle")
                  : adding && rows.length > 0
                    ? t("connectAi.chat.other")
                    : t(personal ? "connectAi.team.titlePersonal" : "connectAi.team.title");
    const back = choosing || stepping || listing || (adding && rows.length > 0 && !chosen);
    // The sky shows whom it is for: the list as it is being ticked, then those who woke.
    const cast = rowsOf(
      choosing ? teamIds.filter((id) => pickDraft.includes(id)) : finished && woke.length > 0 ? woke : forTeam,
    );
    const drawn = sceneTeam(
      cast,
      cast.find((a) => isRightHand(a)),
    );
    const mark = chosen ? choice : account ? planOfAccount(account) : undefined;
    const applyPick = () => {
      const kept = teamIds.filter((id) => pickDraft.includes(id));
      // The right hand alone is one agent alone: its own Connect, as anywhere else.
      const [first] = kept;
      if (first !== undefined && kept.every(handOf)) return connect?.open({ agentId: first });
      setTeamPick(kept);
      setDraftPick(null);
      setHaveSel(undefined);
      setPickedTarget(undefined);
      setHeldReader(undefined);
    };
    // Those a round left without an AI: the same plan's steps again, for them alone. The right hand left alone without
    // one opens its own Connect instead.
    const again = () => {
      if (left.length === 0) {
        if (handLeft) connect?.open({ agentId: handLeft });
        return;
      }
      setWhole(everyone);
      setTeamPick(left);
      setNobody(false);
      setConnected(false);
      setChosen(true);
      setUse(undefined);
      setLogin(null);
      setPickedTarget(undefined);
      setHeldReader(undefined);
      setRound((n) => n + 1);
    };
    const shown = rowsOf(forTeam);
    return (
      <BandDialog
        title={title}
        screen={screen}
        onClose={onClose}
        onBack={
          back
            ? () => {
                if (choosing) setDraftPick(null);
                else if (chosen && planStage?.back) planStage.back();
                else if (chosen) {
                  setChosen(false);
                  setLogin(null);
                  setUse(undefined);
                } else if (listing) setAllOpen(false);
                else setAdding(false);
              }
            : leave
        }
        scene={{
          agents: drawn,
          lead: cast.find((a) => isRightHand(a))?.id,
          awake: connected || (finished && woke.length > 0),
          day,
          more: cast.length - drawn.length,
          mark,
          trail: failed ? "failed" : connected ? "done" : stepping ? "walk" : undefined,
        }}
        actsRef={stepping ? setFootAt : undefined}
        footer={
          choosing ? (
            <DialogFooter
              note={<FootNote>{t("connectAi.team.marked", { n: pickDraft.length, total: teamIds.length })}</FootNote>}
            >
              <Button variant="primary" disabled={pickDraft.length === 0} onClick={applyPick}>
                {t("connectAi.team.useThese", { count: pickDraft.length })}
              </Button>
            </DialogFooter>
          ) : finished ? (
            <DialogFooter>
              {left.length === 0 && !handLeft && goOn}
              {(left.length > 0 || handLeft) && (
                <Button onClick={again}>
                  {left.length === 0 || left.length === 1
                    ? t("connectAi.team.again", agentGrammar(nameOf(left[0] ?? handLeft)))
                    : t("connectAi.team.againMany", { n: left.length })}
                </Button>
              )}
              <Button variant="primary" onClick={onClose}>
                {t("connectAi.done")}
              </Button>
            </DialogFooter>
          ) : failed ? (
            retryFooter
          ) : connected ? (
            <DialogFooter>
              <Button variant="primary" onClick={onClose}>
                {t("connectAi.done")}
              </Button>
            </DialogFooter>
          ) : picking && selected && account ? (
            <DialogFooter>
              <Button variant="primary" onClick={() => pick(planOfAccount(account), account)}>
                {t("connectAi.use", { label: accountInLine(t, account) })}
              </Button>
            </DialogFooter>
          ) : (
            !chosen && (
              <DialogFooter>
                <Button onClick={onClose}>{t("arrival.connect.later")}</Button>
              </DialogFooter>
            )
          )
        }
      >
        {choosing ? (
          // Long names whole, wrapping on their row; the list scrolls inside the dialog. Named as its title asks (whom
          // it is for), not as the agents a plan already serves.
          // biome-ignore lint/a11y/useSemanticElements: a list of checkboxes, not a native fieldset
          <div className="arrival-picks" role="group" aria-label={t("connectAi.team.pickTitle")}>
            {rowsOf(teamIds).map((a) => {
              const on = pickDraft.includes(a.id);
              return (
                <label key={a.id} htmlFor={`${dom}-${a.id}`} className="arrival-pick ac-iconline" data-checked={on}>
                  <Checkbox
                    id={`${dom}-${a.id}`}
                    checked={on}
                    onCheckedChange={(next) =>
                      setDraftPick((d) => (d === null ? d : next ? [...d, a.id] : d.filter((id) => id !== a.id)))
                    }
                  />
                  <AgentAvatar name={a.name} initials={dir.agentInitials(a.id)} appearance={lookOf(a)} size="sm" />
                  <span className="arrival-pick__name">{a.name}</span>
                </label>
              );
            })}
          </div>
        ) : finished ? (
          <div className="ai-turn" role="status">
            {thinking.length > 0 && (
              <p className="ai-turn__title">
                {thinking.length === 1
                  ? t("connectAi.team.thinksOne", { ...agentGrammar(nameOf(thinking[0])), plan })
                  : t("connectAi.team.thinksAll", { plan })}
              </p>
            )}
            {left.length > 0 && (
              <span className="ai-turn__help">
                {left.length === 1
                  ? t("connectAi.team.stayed", agentGrammar(nameOf(left[0])))
                  : t("connectAi.team.stayedMany", {
                      names: namesText(t, left.map(nameOf), NAMES_TEAM),
                    })}
              </span>
            )}
            {/* Each one's own reason, as its login said it when it was passed over. */}
            {left.flatMap((id) => {
              const reason = why[id];
              return reason
                ? [
                    <span key={id} className="ai-turn__help">
                      {t("connectAi.team.why", { name: nameOf(id), why: reason })}
                    </span>,
                  ]
                : [];
            })}
            {handLeft && (
              <span className="ai-turn__help">{t("connectAi.team.stayedHand", agentGrammar(nameOf(handLeft)))}</span>
            )}
            {everyone.length > 1 && (
              <FaceStrip agents={faces(everyone)} stateOf={(a) => (awoke(a.id) ? "done" : "failed")} />
            )}
            {/* Whom they answer, on the plan just connected (its seat's own words): the team's right hand serves each
                person alone. A plan only: `finished` is never true for a key, which has no subscription to answer on. */}
            <PlanAudience
              agents={faces(thinking)}
              brain={kindOf(choice)}
              plan={thinksWith ? thinksWith.plan : ownPlanOf(choice)}
              coding={planOf(choice)}
              free={!thinksWith && choice === FREE_PLAN}
            />
          </div>
        ) : thought || failed ? (
          keyEnd
        ) : chosen ? (
          <div className="arrival-main__steps">
            {choice === "key" && keySelect}
            {panel}
          </div>
        ) : (
          <div className="arrival-main__pick">
            {!listing && (
              <div className="arrival-forline">
                <AvatarStack>
                  {shown.slice(0, 5).map((a) => (
                    <AgentAvatar
                      key={a.id}
                      name={a.name}
                      initials={dir.agentInitials(a.id)}
                      appearance={lookOf(a)}
                      size="xs"
                    />
                  ))}
                </AvatarStack>
                <b>
                  {forTeam.length === teamIds.length
                    ? t("connectAi.team.asleep", { count: teamIds.length })
                    : t("connectAi.team.asleepSome", { n: forTeam.length, total: teamIds.length })}
                </b>
                {teamIds.length >= 2 && (
                  <button type="button" className="ac-link arrival-forline__pick" onClick={() => setDraftPick(forTeam)}>
                    {t("connectAi.team.choose")}
                  </button>
                )}
              </div>
            )}
            {picking ? (
              <>
                <ConnectHave
                  rows={rows}
                  agentName={askedAgent.name}
                  value={selected ? haveId(selected) : undefined}
                  onChange={setHaveSel}
                  dims={dims}
                  all={listing}
                  onAll={() => setAllOpen(true)}
                />
                <DimmedWhy rows={rows} gates={gates} />
                {!listing && (
                  <button
                    type="button"
                    className="arrival-have__link arrival-have__link--other"
                    onClick={() => setAdding(true)}
                  >
                    <Icon name="plus" size={16} />
                    <span>{t("connectAi.chat.other")}</span>
                    <Icon name="chevronRight" size={16} />
                  </button>
                )}
              </>
            ) : (
              <ConnectChoices mayAddKey={mayAddKey} dims={dims} offSystem={offSystem} onPick={(next) => pick(next)} />
            )}
          </div>
        )}
      </BandDialog>
    );
  }
  if (asked) {
    const stepping = chosen && !connected && !failed;
    const dims = (c: PlanChoice) => gateDims(gateOf(c));
    // For every agent, only what thinks for all of its owner's agents there; for this one, everything it may use.
    const rows = (have.rows ?? []).filter(
      (r) => !wide || (r.kind === "account" && r.act === "use" && r.choice.login.shared === true),
    );
    // Someone else's that only they can give is nothing to pick: with only those, the choices come first.
    const has = pickable(rows).length > 0;
    const picking = !chosen && !used && has && !adding;
    const selected = picking ? rows.find((r) => haveId(r) === (haveSel ?? bestHave(rows, dims))) : undefined;
    const account = selected?.kind === "account" ? selected.choice.login : undefined;
    const pick = (next: AiChoice, picked?: MachineAccount) => {
      setPicked(next);
      setLogin(null);
      setUse(picked);
      setChosen(true);
      // Whom it is for stays as it was chosen, whatever connecting changes.
      setScope(wide ? "all" : "one");
      if (next !== choice) setHeldReader(undefined);
    };
    const confirm = () => {
      if (!selected) return;
      setScope(wide ? "all" : "one");
      if (selected.kind === "key") return void have.pickKey(selected.key);
      const a = selected.choice.login;
      if (wide) return pick(planOfAccount(a), a);
      if (selected.act === "use" || selected.act === "move") return void have.pickAccount(a, selected.act === "move");
      // One more sign-in of that account, for this agent: its plan's steps.
      setLogin({
        choice: planOfAccount(a),
        from: a.id,
        email: a.email,
        ...(selected.act === "again" ? { again: a.id } : {}),
      });
      setPicked(planOfAccount(a));
      setPickedTarget(asked.id);
      setChosen(true);
    };
    const listing = picking && allOpen;
    // Its end: something they already had, now in use, or a plan signed in. An endpoint's key none of whose models
    // passed a test yet is no end: its models are tested right there.
    const untested = used?.untested && !keyThinks(used.untested) ? used.untested : undefined;
    const ended = (used !== null && !chosen && !untested) || (connected && choice !== "key" && chosen);
    const ends = used ? [asked.id] : woken;
    const ai = used?.choice ?? choice;
    const plan = ai === "key" ? null : ai;
    const label =
      used?.label ?? (thinksWith ? accountInLine(t, thinksWith) : plan ? ownSignInLower(t, kindOf(plan)) : "");
    const at = used?.account ?? thinksWith;
    const seat = at ? at.plan : plan && ownPlanOf(plan);
    const title = result
      ? result.title
      : failed
        ? t("connectAi.result.refused")
        : ended
          ? ends.length === 1
            ? t("connectAi.result.thinks", { ...agentGrammar(rowsOf(ends)[0]?.name ?? asked.name), label })
            : t("connectAi.result.thinksAll", { label })
          : chosen
            ? panelTitle(t, choice, planStage, wide ? undefined : asked.name)
            : listing
              ? t("connectAi.chat.allTitle")
              : adding && has
                ? t("connectAi.chat.other")
                : wide
                  ? t("arrival.connect.title")
                  : t("connectAi.titleFor", agentGrammar(asked.name));
    const mark = chosen ? choice : account ? planOfAccount(account) : selected?.kind === "key" ? "key" : undefined;
    // Someone else's plan: its owner hears of it and may take it back.
    const lends = account !== undefined && !account.mine && account.ownerId !== asked.ownerUserId;
    const back = stepping || listing || (adding && has && !chosen && !used);
    const screen =
      thought || ended || untested
        ? "done"
        : failed
          ? "failed"
          : chosen
            ? "steps"
            : listing
              ? "all"
              : adding && has
                ? "other"
                : "pick";
    return (
      <BandDialog
        title={title}
        screen={screen}
        onClose={onClose}
        onBack={
          back
            ? () => {
                if (chosen && planStage?.back) planStage.back();
                else if (chosen) {
                  setChosen(false);
                  setLogin(null);
                  setUse(undefined);
                } else if (listing) setAllOpen(false);
                else setAdding(false);
              }
            : leave
        }
        scene={{
          agents: wide
            ? sceneTeam(
                mine.filter((a) => chatSet.includes(a.id)),
                asked,
              )
            : [asked],
          lead: asked.id,
          awake: connected && !untested,
          day,
          mark,
          trail: failed ? "failed" : connected ? "done" : chosen ? "walk" : undefined,
        }}
        // A plan's own actions, when it has any: the footer shows only while it holds them.
        actsRef={stepping ? setFootAt : undefined}
        footer={
          failed ? (
            retryFooter
          ) : connected ? (
            doneFooter
          ) : picking && selected ? (
            <DialogFooter
              note={
                lends ? (
                  <FootNote icon="mail">
                    {t("connectAi.chat.told", { name: account?.ownerName?.split(" ")[0] ?? "" })}
                  </FootNote>
                ) : undefined
              }
            >
              <Button variant="primary" loading={have.busy} disabled={have.busy} onClick={confirm}>
                {t("connectAi.use", {
                  label: account ? accountInLine(t, account) : selected.kind === "key" ? selected.key.label : "",
                })}
              </Button>
            </DialogFooter>
          ) : (
            !chosen && (
              <DialogFooter>
                <Button onClick={onClose}>{t("arrival.connect.later")}</Button>
              </DialogFooter>
            )
          )
        }
      >
        {thought || failed ? (
          keyEnd
        ) : used && untested ? (
          <KeyUntested cred={untested} onTested={(key) => setUsed({ ...used, untested: key })} />
        ) : ended ? (
          <div className="ai-turn" role="status">
            <span className="ac-visually-hidden">{title}</span>
            {rightHand && (
              <span className="ai-turn__help">
                {t(used?.scope === "workspace" ? "aiFlow.onKey" : "aiFlow.onlyYou")}
              </span>
            )}
            {wide && <FaceStrip agents={faces(chatSet)} stateOf={(a) => (ends.includes(a.id) ? "done" : "failed")} />}
            {at?.kind === "antigravity" && geminiPersonal(at) && (
              <SettingNote icon="alert">{t("connectAi.plan.gemini.warning")}</SettingNote>
            )}
            {plan && !rightHand && (
              <PlanAudience
                agents={faces(ends)}
                brain={kindOf(plan)}
                plan={seat}
                coding={planOf(plan)}
                free={!at && plan === FREE_PLAN}
              />
            )}
          </div>
        ) : chosen ? (
          <div className="arrival-main__steps">
            {choice === "key" && keySelect}
            {panel}
          </div>
        ) : (
          <div className="arrival-main__pick">
            {several &&
              !listing &&
              (() => {
                // Whom it is for, as two cards with their faces: everyone who can't think, or this agent alone. The
                // sky above follows the pick.
                const everyone = chatSet.flatMap((id) => {
                  const a = dir.agentById.get(id);
                  return a ? [a] : [];
                });
                const face = (a: (typeof everyone)[number]) => (
                  <AgentAvatar
                    key={a.id}
                    name={a.name}
                    initials={dir.agentInitials(a.id)}
                    appearance={lookOf(a)}
                    size="sm"
                  />
                );
                const choose = (next: "all" | "one") => {
                  setScope(next);
                  setHaveSel(undefined);
                };
                return (
                  // biome-ignore lint/a11y/useSemanticElements: pressable cards, not a native fieldset
                  <div className="arrival-for" role="group" aria-label={t("connectAi.agentAria")}>
                    <AudienceCard
                      pressed={wide}
                      onClick={() => choose("all")}
                      faces={<AvatarStack>{everyone.slice(0, 4).map(face)}</AvatarStack>}
                      title={t("connectAi.all")}
                      tip={rosterText(t, everyone)}
                    />
                    <AudienceCard
                      pressed={!wide}
                      onClick={() => choose("one")}
                      faces={face(asked)}
                      title={asked.name}
                      tip={asked.role || undefined}
                    />
                  </div>
                );
              })()}
            {picking ? (
              <>
                <ConnectHave
                  rows={rows}
                  agentName={asked.name}
                  value={selected ? haveId(selected) : undefined}
                  onChange={setHaveSel}
                  dims={dims}
                  all={listing}
                  onAll={() => setAllOpen(true)}
                  disabled={have.busy}
                />
                <DimmedWhy rows={rows} gates={gates} />
                {have.refused && <KeyRefused refusal={have.refused} />}
                {!listing && (
                  <button
                    type="button"
                    className="arrival-have__link arrival-have__link--other"
                    onClick={() => setAdding(true)}
                  >
                    <Icon name="plus" size={16} />
                    <span>{t("connectAi.chat.other")}</span>
                    <Icon name="chevronRight" size={16} />
                  </button>
                )}
              </>
            ) : (
              <ConnectChoices mayAddKey={mayAddKey} dims={dims} offSystem={offSystem} onPick={(next) => pick(next)} />
            )}
          </div>
        )}
      </BandDialog>
    );
  }
  return null;
}
