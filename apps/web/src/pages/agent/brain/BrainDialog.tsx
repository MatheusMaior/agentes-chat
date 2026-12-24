import type { AgentBrain, AgentBrainInput, BrainKind, MachineAccount, MachineAccountKind } from "@agenteschat/client";
import { useAgents, useAiChoice, useAiStatus, useApi, useSetComputerTarget, useUpdateAgent } from "@agenteschat/client";
import { CLI_OF_BRAIN } from "@agenteschat/client/lib/activity";
import { type BrainLink, brainLinkParts } from "@agenteschat/client/lib/agent-edit";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { accountInLine, limitOrderText } from "@agenteschat/client/lib/ai-accounts";
import type { AiChoiceRow, AiChoice as AiChoiceValue } from "@agenteschat/client/lib/ai-choice";
import { EVERYONE_AUDIENCE, managesAgent } from "@agenteschat/client/lib/audience";

import { type Advanced, advancedDefaults } from "@agenteschat/client/lib/brain-advanced";
import { contextSize } from "@agenteschat/client/lib/context-limits";
import { keyRefusal, saveErrorText } from "@agenteschat/client/lib/errors";
import { heldWhole, namesText } from "@agenteschat/client/lib/format";
import { brainTool, cliCommandWayOut, installableCli } from "@agenteschat/client/lib/machines";
import {
  type AiChoice,
  aiStateOf,
  PLAN_CHOICES,
  planLabel,
  planMark,
  planOfAccount,
} from "@agenteschat/client/lib/no-ai";
import { geminiPersonal, isPlanId, signInProviderOf } from "@agenteschat/client/lib/plans";
import { AUTO, isAuto, modelOnKey } from "@agenteschat/client/lib/providers";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import {
  Button,
  CloseButton,
  cx,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  type IconName,
  ProviderLogo,
  SettingNote,
} from "@agenteschat/ui";

import { useNavigate } from "@tanstack/react-router";
import { type CSSProperties, type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NO_COMPUTER } from "@/components/AgentComputer";
import { DEFAULT_KEY } from "@/components/AgentFields";
import { AddAccount, OpenPage } from "@/components/ai/AddAccountFlow";
import { type AiChoiceExtra, AiChoiceFields } from "@/components/ai/AiChoice";
import { CliFetchLine } from "@/components/ai/CliFetchLine";
import { CliMissing } from "@/components/ai/CliMissing";
import { PlanHold, usePlanHold } from "@/components/ai/plan-hold";
import { UseOnAgentsDialog } from "@/components/ai/UseOnAgents";
import { WhoThinksDialog } from "@/components/ai/WhoThinksDialog";
import { TeamScene, useDawn } from "@/components/arrival/TeamScene";
import { type ConnectAiRequest, useConnectAi } from "@/components/connect-ai-context";
import { ToolOffWayOut } from "@/components/devices/ToolOneClick";
import { useOrg } from "@/components/org-context";
import { useWidenAsk } from "@/components/ReachLines";
import { ToolsOffHereNote, useIsThisMac } from "@/components/ThisMac";
import { useDirectory } from "@/hooks/useDirectory";
import { useAdminsLock } from "@/hooks/usePersonalView";
import { modelLimitText } from "@/lib/plan-usage";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "../context";
import { BrainLine, ContextField, Fold, PickList, PinAccount, SpeedField, useGlide } from "./pieces";
import { type BrainRow, useBrainState } from "./state";
import { useRefresh, useWork } from "./work";
import "./brain-dialog.css";

/*
 * "Quem pensa" on the agent's page (ADR 0032 §5, addenda 2026-11-10 and 2026-12-21). It opens as the dialog every other
 * place opens (`WhoThinksDialog`). What that one can't hold is behind its "Mais opções", this file's own screens, in
 * the same look as Connect from a conversation (ADR 0160, addendum). The sky with the agent awake and the AI's mark at the trail's end, the title, one thing in the
 * middle and a footer that is always the same, its main button at its end. Its first screen holds the account, the model
 * and "Mais opções", one line each. Picking another account switches at once: a note under it says so with "Desfazer",
 * and offers the other agents still on the account it left ("Trocar também"). An account signed out, at its limit or
 * none at all is said there too, the footer's button being the way out. An account listed here signs in again inside
 * this dialog. An AI that isn't here yet comes from the one flow that adds them ("Adicionar IA", `AddAccountDialog`): it
 * takes this dialog's place, with this agent already checked in its "Quem usa?", and its Back leads here again. Screens
 * slide in from the side they come from, and the dialog's height glides between them.
 */

type Screen = "glance" | "more" | "computer" | "signin";

/** What this agent thought with before a switch, for "Desfazer". */
interface Before {
  brain: BrainKind;
  account: string | null;
  model: string | null;
  machineId: string;
  key: string | undefined;
  apiModel: string;
  onlyOwner: boolean;
}

/** A switch made here: to what, what each agent had, and what to say. */
interface Switched {
  row: BrainRow;
  before: Before;
  others: {
    id: string;
    name: string;
    brain: BrainKind;
    account: string | null;
    model: string | null;
    /** Given the key by "Use it for them too": it had none of its own, and has none again on "Undo". */
    keyGiven?: boolean;
  }[];
  /** What it thinks with now, in a sentence: the account ("ana@acme.com"), else the plan or the key. */
  said: string;
  line: string;
  missed: string[];
  /** "Atende outras pessoas" off after it, as the server put it. */
  onlyOwnerAfter: boolean;
  /** The others of the person's agents still on the account it left, for "Trocar também". */
  team: { id: string; name: string }[];
  /**
   * It had no AI, and the new one thinks for its owner's other agents with none yet: "Use it for them too" gives it to them,
   * as Connect gave one account to all of them.
   */
  idle: { id: string; name: string }[];
  /** The account it left, in a sentence. */
  from: string;
}

/** A sign-in on the agent's computer: of an account listed here, again (`again`) or for this agent too (`also`). */
interface Adding {
  row: BrainRow;
  again?: MachineAccount;
  also?: MachineAccount;
}

/** Where "Adicionar IA" opens from here: on its first step, or past it (a maker's sign-in, the API key). */
type AddAi = Pick<ConnectAiRequest, "start" | "provider" | "spare">;

/**
 * A link that asks for another AI (`add`, `add:<plan>`, `key`, `key:<provider>`) as "Adicionar IA" opened for that
 * agent (ADR 0061, addendum of 2026-12-21); null for a screen of "Who thinks".
 */
function addAiRequest(agentId: string, link: BrainLink): ConnectAiRequest | null {
  const { screen, ai } = brainLinkParts(link);
  const request: ConnectAiRequest = { account: true, agentIds: [agentId] };
  if (screen === "key") return { ...request, start: "key", ...(ai ? { provider: ai } : {}) };
  if (screen !== "add") return null;
  const start = PLAN_CHOICES.find((c) => c === ai);
  return { ...request, ...(start ? { start } : {}) };
}

/**
 * `at`: a screen to open on (a link's): `more`, "Mais opções"; `switch`, the account list shown. A link that asks for
 * another AI (`add`, `add:<plan>`, `key`, `key:<provider>`: `BrainLink`) opens "Adicionar IA" in this dialog's place.
 * One this person can't change opens the first screen. `onReopen`: this dialog again, where "Adicionar IA" goes Back to.
 */
export function BrainDialog({ onClose, onReopen, at }: { onClose: () => void; onReopen: () => void; at?: BrainLink }) {
  const work = useWork();
  const { agent, can } = useAgentEdit();
  const connect = useConnectAi();
  const hold = usePlanHold();
  // Past the one dialog: "Mais opções", or `pick`, a way to think only this file's screens can switch to.
  const [rest, setRest] = useState<{ pick?: string } | null>(at === "more" ? {} : null);
  // Every screen starts from what is saved: the dialog mounts once it is loaded.
  if (!work.brain.data || !work.computer.data) return null;
  const open = (request: ConnectAiRequest) => {
    onClose();
    connect?.open(request);
  };
  // Whoever may change the agent's AI adds one for it, since a plan serves the whole workspace (ADR 0059 §3, amended
  // 2026-11-12).
  const mayAdd = connect !== null && can("brain") && !hold;
  const asked = mayAdd && at ? addAiRequest(agent.id, at) : null;
  if (asked) return <AddNow onAdd={() => open(asked)} />;
  if (!rest)
    return (
      <Choice
        view={work.brain.data}
        list={at === "switch" && can("brain")}
        onClose={onClose}
        onReopen={onReopen}
        onRest={setRest}
      />
    );
  return (
    <BrainFlow
      view={work.brain.data}
      onClose={onClose}
      {...(rest.pick ? { pick: rest.pick } : {})}
      onAdd={mayAdd ? (o) => open({ account: true, agentIds: [agent.id], ...o, onBack: onReopen }) : null}
    />
  );
}

/** A link that asks for another AI: "Adicionar IA" opens at once, in this dialog's place. */
function AddNow({ onAdd }: { onAdd: () => void }) {
  const add = useEffectEvent(onAdd);
  useEffect(() => add(), []);
  return null;
}

/**
 * What the accounts don't list, from the page's own rows: its computer's own sign-ins, a plan that would move it to
 * another computer. One whose program doesn't run there isn't a way to think at all, so it isn't listed.
 */
const extraRows = (rows: readonly BrainRow[], mine: boolean, onPick: (row: BrainRow) => void): AiChoiceExtra[] =>
  rows
    .filter((r) => (r.kind === "own" || r.kind === "plan") && !r.off)
    .map((r) => ({
      key: r.id,
      group: mine || r.free ? "yours" : "others",
      name: r.title,
      ...(r.about ? { meta: r.about } : {}),
      // The maker's bare mark, as the accounts' options draw theirs: the row's own is the switch list's 30px tile, which
      // makes a one-line option taller than the others.
      mark: <ProviderLogo id={r.kind === "plan" && r.choice !== "key" ? planMark(r.choice) : r.brain} size="xs" />,
      usage: r.usage,
      onPick: () => onPick(r),
    }));

/** The one dialog, with the ways to think only this page knows. */
function Choice({
  view,
  list,
  onClose,
  onReopen,
  onRest,
}: {
  view: AgentBrain;
  list: boolean;
  onClose: () => void;
  onReopen: () => void;
  onRest: (rest: { pick?: string }) => void;
}) {
  const { agent } = useAgentEdit();
  const s = useBrainState(view, NOTHING_ADDED);
  return (
    <WhoThinksDialog
      open
      onClose={onClose}
      onReopen={onReopen}
      onMore={() => onRest({})}
      agent={agent}
      list={list}
      extra={extraRows(s.rows, view.canUsePlans, (r) => onRest({ pick: r.id }))}
    />
  );
}
const NOTHING_ADDED = { added: [], signingIn: false };

function BrainFlow({
  view,
  onClose,
  pick,
  onAdd,
}: {
  view: AgentBrain;
  onClose: () => void;
  /** The row of the one dialog to switch to as this opens, on the first screen; else it opens on "Mais opções". */
  pick?: string;
  /** "Adicionar IA" in this dialog's place; null for whoever can't add one for this agent. */
  onAdd: ((o?: AddAi) => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const directory = useDirectory(org.id);
  const api = useApi();
  const toast = useToast();
  const navigate = useNavigate();
  const refresh = useRefresh();
  const adminsOnly = useAdminsLock();
  const { agent, g, saved, can, ownerFirst } = useAgentEdit();
  const work = useWork();
  const update = useUpdateAgent(org.id, agent.id);
  const setTarget = useSetComputerTarget(org.id);
  const asks = useWidenAsk(agent);
  const hasOthers = (useAgents(org.id).data ?? []).some((a) => a.id !== agent.id);
  const status = useAiStatus(org.id).data;
  const aiState = status?.agents.find((a) => a.agentId === agent.id);
  // Accounts a sign-in here just brought, before the next fetch has them.
  const [added, setAdded] = useState<MachineAccount[]>([]);
  const [signingIn, setSigningIn] = useState(false);
  const s = useBrainState(view, { added, signingIn });

  // An account signs in again on the agent's computer, where this person adds accounts (ADR 0059 §1).
  const signs = view.canManageAccounts && !s.hold && view.computer !== null && view.accountsSupported;

  // The way through the screens: back pops one, a save lands on the first again.
  const [trail, setTrail] = useState<Screen[]>(pick ? ["glance"] : ["glance", "more"]);
  const screen: Screen = trail[trail.length - 1] ?? "glance";
  const [dir, setDir] = useState<"fwd" | "back">("fwd");
  const choice = useAiChoice(org.id, { kind: "agent", agentId: agent.id });
  const [adding, setAdding] = useState<Adding>();
  const [arrived, setArrived] = useState<MachineAccount | null>(null);
  const [more, setMore] = useState<Advanced | null>(null);
  const [fold, setFold] = useState<"effort" | "speed" | "context" | null>(null);
  const [machinePick, setMachinePick] = useState<string>();
  const [copying, setCopying] = useState(false);
  const [switched, setSwitched] = useState<Switched | null>(null);
  const [busy, setBusy] = useState(false);

  /** On to another screen: what the first one said about the last change stays behind. */
  const go = (next: Screen) => {
    setDir("fwd");
    setSwitched(null);
    setArrived(null);
    setTrail((tr) => [...tr, next]);
  };
  const back = () => {
    setDir("back");
    setTrail((tr) => (tr.length > 1 ? tr.slice(0, -1) : tr));
  };
  const home = () => {
    setDir("back");
    setTrail(["glance"]);
  };

  // Opening it is looking at the plans: their usage is looked up again (it comes back as `machine.updated`).
  useEffect(() => {
    void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
  }, [api, org.id]);

  // A new screen takes the focus where it starts (never on the first opening, which the dialog's own focus has).
  const screenRef = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new screen takes the focus
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      return;
    }
    screenRef.current?.focus({ preventScroll: true });
  }, [screen, trail.length]);
  const glide = useGlide<HTMLDivElement>(`${screen}:${trail.length}`);

  const failed = (e: unknown) => {
    toast.show(keyRefusal(t, e)?.text ?? saveErrorText(t, e), "error");
    refresh();
  };

  // ── switching ──
  /** This agent onto `row`, in the right order: its computer, then who thinks. */
  const saveRow = async (row: BrainRow): Promise<AgentBrain | null> => {
    if (row.kind === "key") {
      const result = view.brain !== "model" ? await api.agents.setBrain(org.id, agent.id, { brain: "model" }) : null;
      if (row.keyId !== undefined) {
        const key = row.keyId === DEFAULT_KEY ? null : row.keyId;
        if (key !== (saved.key ?? null)) {
          // A key kept earlier may have run out of credit: "now thinks with it" has to be true. Whoever may not try
          // keys gets no answer here, and the run says it if it fails.
          if (key)
            await api.agents.checkCredential(org.id, key).catch((e) => {
              if (keyRefusal(t, e)) throw e;
            });
          const cred = s.credentials.find((c) => c.id === key);
          // The agent's model where the key runs it, else one the key does (an endpoint's own for an endpoint key).
          await update.mutateAsync({
            credentialId: key,
            ...(cred ? modelOnKey(cred, saved.model, s.models) : {}),
          });
        }
      }
      return result;
    }
    if (row.moves) await setTarget.mutateAsync({ agentId: agent.id, machineId: row.moves.machineId });
    // Another plan has other models: it starts on its own default, and an agent on Automático stays automatic.
    const auto = view.brain === "model" ? isAuto(view.effort) : isAuto(view.effectiveModel);
    return api.agents.setBrain(org.id, agent.id, {
      brain: row.brain,
      ...(row.choice !== s.savedCard ? { model: auto ? AUTO : null } : {}),
      ...(row.kind === "account" && row.account
        ? { account: row.account.id, ...(row.act === "move" ? { moveAccount: true } : {}) }
        : row.kind === "own"
          ? { account: null }
          : {}),
    });
  };

  /**
   * This agent alone onto `row`: the note under the account says so, with "Desfazer", and offers the others of the
   * person's agents still on the account it left (when the new one thinks for all of them).
   */
  const switchTo = async (row: BrainRow) => {
    const team = s.takesTeam(row) ? s.team.map((a) => ({ id: a.id, name: a.name })) : [];
    const idle = idleFor(row);
    const from = s.currentAccount ? accountInLine(t, s.currentAccount) : (s.currentRow?.title ?? "");
    setBusy(true);
    try {
      const before: Before = {
        brain: view.brain,
        account: view.account,
        model: view.model,
        machineId: work.machineId,
        key: saved.key,
        apiModel: saved.model,
        onlyOwner: view.onlyOwner,
      };
      const result = await saveRow(row);
      refresh();
      // Moved onto a plan it answers only its owner from now on (ADR 0059 §5): said, with that owner's name to anyone
      // else. Another account of the same plan changes nobody it answers.
      const owner =
        row.brain !== "model" && row.brain !== view.brain && result?.onlyOwner === true && !view.onlyOwner
          ? view.canUsePlans
            ? t("common.you")
            : ownerFirst
          : null;
      const movedTo = row.moves ? s.nameOf(row.moves.name) : null;
      // In the sentence an unnamed account goes by its maker ("Claude"), never "Unnamed account".
      const said = row.account ? accountInLine(t, row.account) : row.title;
      const line = t(
        owner
          ? movedTo
            ? "agentPage.work.saved.brainMovedOwner"
            : "agentPage.work.saved.brainOwner"
          : movedTo
            ? "agentPage.work.saved.brainMoved"
            : "agentPage.work.saved.brain",
        { ...g, brain: said, computer: movedTo ?? "", owner: owner ?? "" },
      );
      setArrived(null);
      setSwitched({
        row,
        before,
        others: [],
        said,
        line,
        missed: [],
        onlyOwnerAfter: result?.onlyOwner ?? view.onlyOwner,
        team,
        idle,
        from,
      });
      home();
      // Off the plan it still answers only its owner: one click lets back in whoever it answered before. "Só algumas
      // pessoas ou cargos" with nobody picked has no one to let back in: no action.
      if (row.kind === "key" && view.brain !== "model" && view.onlyOwner) {
        const people = (agent.audience?.userIds?.length ?? 0) + (agent.audience?.roleIds?.length ?? 0);
        toast.show(
          t("aiAccounts.share.backOnApi", g),
          "info",
          agent.audience?.mode === "people" && people === 0
            ? undefined
            : {
                label: people ? t("aiAccounts.share.letPeople", g) : t("aiAccounts.share.letEveryone", g),
                run: () =>
                  void api.agents.setBrain(org.id, agent.id, { onlyOwner: false }).then(
                    () => refresh(),
                    (e: unknown) => toast.show(saveErrorText(t, e), "error"),
                  ),
              },
        );
      }
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  /** "Trocar também": the others left on the old account onto the new one, each by the server's own rules. */
  /**
   * Its owner's other agents with no AI yet, when this one had none (the first screen said so) and `row` thinks for
   * them too: a key, the computer's own sign-in or an account shared with all of them. Only the ones this person may
   * change, never the right hand; for a key, only the ones with no key of their own.
   */
  const idleFor = (row: BrainRow) => {
    const serves =
      row.kind === "key"
        ? row.keyId !== undefined && row.keyId !== DEFAULT_KEY
        : row.kind === "own" || (row.kind === "account" && row.account?.shared === true && row.act === "use");
    if (!empty || !serves || !agent.ownerUserId) return [];
    const roles = directory.rolesOf(me.user.id);
    return directory.agents
      .filter(
        (a) =>
          a.id !== agent.id &&
          a.ownerUserId === agent.ownerUserId &&
          !isRightHand(a) &&
          aiStateOf(status, a.id) === "no_ai" &&
          (row.kind !== "key" || !a.hasCredential) &&
          (managesAgent(a) || ownsAgentAs(a, me.user.id, roles)),
      )
      .map((a) => ({ id: a.id, name: a.name }));
  };

  /** "Switch them too" (`team`) or "Use it for them too" (`idle`): those agents onto the row this one just took. */
  const takeAlong = async (which: "team" | "idle") => {
    if (!switched || switched[which].length === 0) return;
    const { row } = switched;
    const team = switched[which];
    setBusy(true);
    try {
      // What each had, read before anything changes ("Desfazer" puts it back).
      const theirs = await Promise.all(
        team.map((a) =>
          api.agents.brain(org.id, a.id).then(
            (b) => ({ id: a.id, name: a.name, brain: b.brain, account: b.account, model: b.model }),
            () => null,
          ),
        ),
      );
      const others = [...switched.others];
      const missed: string[] = [];
      for (const [i, a] of team.entries()) {
        const was = theirs[i];
        // One the server refuses keeps what it had, said by name.
        const keyId = row.kind === "key" && row.keyId !== DEFAULT_KEY ? row.keyId : undefined;
        const onto = async () => {
          if (!keyId) {
            await api.agents.setBrain(org.id, a.id, {
              brain: row.brain,
              account: row.kind === "account" ? (row.account?.id ?? null) : null,
            });
            return;
          }
          // A key: it thinks with models, on that key, with a model the key runs.
          if (was?.brain !== "model") await api.agents.setBrain(org.id, a.id, { brain: "model" });
          const cred = s.credentials.find((c) => c.id === keyId);
          await api.agents.update(org.id, a.id, {
            credentialId: keyId,
            ...(cred ? modelOnKey(cred, directory.agentById.get(a.id)?.model, s.models) : {}),
          });
        };
        const ok =
          was &&
          (await onto().then(
            () => true,
            () => false,
          ));
        if (ok && was) others.push(keyId ? { ...was, keyGiven: true } : was);
        else missed.push(a.name);
      }
      refresh(team.map((a) => a.id));
      const names = [agent.name, ...others.map((o) => o.name)];
      setSwitched({
        ...switched,
        others,
        missed,
        [which]: [],
        line:
          names.length > 1
            ? t("connectAi.doneAll", { names: namesText(t, names, 2), label: switched.said })
            : switched.line,
      });
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  /** "Desfazer": each agent the switch changed back to what it had, this one's computer and key too. */
  const undo = async () => {
    if (!switched) return;
    const { row, before: b, others } = switched;
    setBusy(true);
    try {
      if (row.moves)
        await setTarget.mutateAsync({ agentId: agent.id, machineId: b.machineId === NO_COMPUTER ? null : b.machineId });
      // Only a key picked by name changed the key (and maybe the model): those go back.
      if (row.kind === "key" && row.keyId !== undefined)
        await update.mutateAsync({ credentialId: b.key ?? null, model: b.apiModel });
      const share = b.onlyOwner !== switched.onlyOwnerAfter ? { onlyOwner: b.onlyOwner } : {};
      // From one key to another the brain never changed: only the key and the model go back.
      if (b.brain !== "model" || row.brain !== "model")
        await api.agents.setBrain(
          org.id,
          agent.id,
          b.brain === "model"
            ? { brain: "model", ...share }
            : { brain: b.brain, account: b.account, model: b.model, ...share },
        );
      for (const o of others) {
        if (o.keyGiven) await api.agents.update(org.id, o.id, { credentialId: null }).catch(() => undefined);
        await api.agents
          .setBrain(org.id, o.id, { brain: o.brain, account: o.account, model: o.model })
          .catch(() => undefined);
      }
      refresh(others.map((o) => o.id));
      setSwitched(null);
      toast.show(t("agentPage.work.brain.v2.undone"));
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  /** A row picked to switch to: its sign-in first where it needs one, else at once. */
  const confirm = (row: BrainRow) => {
    if (row.act === "also" || row.act === "again") {
      // A sign-in happens on the agent's computer: with none there is nothing to sign in on.
      if (!row.account || !view.computer) return;
      setAdding(row.act === "also" ? { row, also: row.account } : { row, again: row.account });
      return go("signin");
    }
    void switchTo(row);
  };

  /** The rows of "Quem pensa" an account of the Conta list stands for: by any of its logins. */
  const matches = (row: AiChoiceRow) => (a: MachineAccount | undefined) =>
    !!a && (a.id === row.account?.id || (!!a.sameAs && a.sameAs === row.account?.sameAs));

  /** An account picked in the "Conta" select: the way a switch goes here (signing in, undo, the others on it). */
  const pickAccount = (row: AiChoiceRow) => {
    const match = s.rows.find((r) =>
      row.type === "plan"
        ? r.kind === "account" && matches(row)(r.account)
        : row.type === "key" &&
          r.kind === "key" &&
          (r.keyId === row.apiKey?.id ||
            (row.apiKey?.isDefault === true && (r.keyId === undefined || r.keyId === DEFAULT_KEY))),
    );
    if (match?.current) return;
    if (match) return confirm(match);
    setBusy(true);
    choice
      .save(choice.choose(row))
      .then(
        () => refresh(),
        (e: unknown) => failed(e),
      )
      .finally(() => setBusy(false));
  };

  /** One of the viewer's signed-out accounts picked in the list: its sign-in again, the one in use's too. */
  const againFrom = (row: AiChoiceRow) => {
    const hit = matches(row);
    if (s.signInAgain && s.currentRow && hit(s.currentAccount) && s.currentAccount) {
      setAdding({ row: s.currentRow, again: s.currentAccount });
      return go("signin");
    }
    const match = s.rows.find((r) => r.kind === "account" && hit(r.account));
    if (match) confirm(match);
  };

  const extra = extraRows(s.rows, view.canUsePlans, confirm);
  const pickAsked = useEffectEvent(() => {
    const row = s.rows.find((r) => r.id === pick);
    if (row) confirm(row);
  });
  useEffect(() => pickAsked(), []);
  /** "Gerenciar contas": every account in Settings (Contas de IA). */
  const manage = () => {
    onClose();
    void navigate({
      to: "/org/$orgId/settings/$section",
      params: { orgId: org.id, section: "usage" },
      search: { tab: "accounts" },
    });
  };

  // What a chosen model needs from its plan's account, with where to give it.
  const needs = s.planModels.find((m) => m.value === s.shownModel)?.needs;

  // ── how it thinks ──
  // "Só esta conta" where its account could move on, or where it is on: a right hand's own plan never moves.
  const pinShown = !view.scope && (s.moves || view.accountPinned === true);
  const moreNow: Advanced = {
    effort: s.effort,
    speed: s.speedOn ? view.speed : "standard",
    contextTokens: s.savedContext,
    onlyOwner: view.onlyOwner,
    ...(pinShown ? { accountPinned: view.accountPinned === true } : {}),
  };
  const m = more ?? moreNow;
  const openMore = () => {
    setMore(moreNow);
    setFold(null);
    go("more");
  };
  const saveMore = async () => {
    const input: AgentBrainInput = {};
    // A fixed model takes the ramp's level, on a key too; "Automático" picks its own. On a key none is the provider's
    // default, saved as `auto` ("Voltar ao padrão", which clears a level kept under "Automático" too).
    const was = s.kind !== "model" && isAuto(view.effort) ? AUTO : s.effort;
    if ((!isAuto(s.modelNow) || m.effort === null) && m.effort !== was) input.effort = m.effort ?? AUTO;
    if (s.kind !== "model") {
      if (s.speedOn && m.speed !== view.speed) input.speed = m.speed;
      if (m.onlyOwner !== view.onlyOwner) input.onlyOwner = m.onlyOwner;
      if (m.accountPinned !== undefined && m.accountPinned !== (view.accountPinned === true))
        input.accountPinned = m.accountPinned;
    }
    if (m.contextTokens !== s.savedContext) input.contextTokens = m.contextTokens;
    if (Object.keys(input).length === 0) return home();
    // Letting more people in on someone else's plan asks first: it spends their plan.
    if (input.onlyOwner === false && !(await asks.ask(EVERYONE_AUDIENCE)([]))) return;
    setBusy(true);
    try {
      const result = await api.agents.setBrain(org.id, agent.id, { brain: s.kind, ...input });
      refresh();
      if (input.onlyOwner !== undefined)
        toast.show(
          !m.onlyOwner && result.onlyOwner
            ? t("aiAccounts.share.pickPeople", g)
            : !m.onlyOwner
              ? t("aiAccounts.share.savedEveryone", g)
              : view.canUsePlans
                ? t("aiAccounts.share.savedOwner", g)
                : t("aiAccounts.share.savedOwnerOf", { ...g, owner: ownerFirst ?? "" }),
          !m.onlyOwner && result.onlyOwner ? "info" : undefined,
        );
      setMore(null);
      home();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };
  const machineValue = machinePick ?? work.machineId;
  const machineChosen = s.runsOn.find((x) => x.machineId === machineValue);
  const saveMachine = async () => {
    if (!machineChosen) return;
    setBusy(true);
    try {
      await setTarget.mutateAsync({ agentId: agent.id, machineId: machineChosen.machineId });
      refresh();
      toast.show(t("agentPage.work.saved.computer", { ...g, computer: s.nameOf(machineChosen.name) }));
      setMachinePick(undefined);
      home();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  // ── "Usar em outros agentes" (ADR 0094): what is saved, each agent taking it by its own rules ──
  const where = s.homeOf(s.savedCard);
  const copyFrom: AiChoiceValue | null =
    s.kind === "model"
      ? {
          brain: "model",
          model: saved.model,
          // The workspace's default key is the picker's placeholder, not a key id: it goes as null.
          key: saved.key === DEFAULT_KEY ? null : (saved.key ?? null),
        }
      : where
        ? {
            brain: s.kind,
            machineId: where.machineId,
            account: view.accountsSupported && view.computer ? view.account : null,
            model: view.effectiveModel === s.option?.defaultModel ? null : view.effectiveModel,
            effort: isAuto(view.effectiveModel) ? AUTO : s.effort,
          }
        : null;
  // It thinks with nothing yet (a plan with no sign-in there): nothing to take elsewhere.
  const thinksWithNothing =
    s.kind !== "model" && s.currentRow?.kind === "plan" && view.accountsSupported && view.computer !== null;
  const copyOn = copyFrom !== null && hasOthers && !thinksWithNothing;

  // ── what the screens say ──
  const toolOffHere =
    useIsThisMac(org.id, view.computer?.machineId ?? "") && view.options.some((o) => o.reason === "tool_off");
  const modelLimit = modelLimitText(t, i18n.language, s.usage, s.savedCard, s.shownModel);
  // Where its plan would think, when that says something the row in use doesn't (offline, no computer has it). With
  // no computer for it, why not and what to do (its panel's words) come before the bare "no computer has it".
  const savedSide =
    s.currentRow?.kind === "plan" || s.savedCard === "key"
      ? null
      : s.homeOf(s.savedCard)
        ? s.side(s.savedCard)
        : { icon: "block" as IconName, text: s.reason(s.savedCard) ?? s.side(s.savedCard)?.text ?? "" };
  // Its CLI off on its computer: the row in use says so, its way out goes under it (ADR 0036 §8).
  const offBrain =
    view.brain !== "model" && view.options.find((o) => o.kind === view.brain)?.reason === "tool_off"
      ? view.brain
      : null;
  const offOn = work.machines.data?.find((x) => x.id === view.computer?.machineId) ?? null;
  const offTool = offBrain && offOn && offOn.kind !== "managed" ? brainTool(offBrain) : null;
  // Its CLI not on its computer, there and failing to start, or too old: installed (or updated) from here, or looked
  // for again.
  const missingReason = view.brain !== "model" ? view.options.find((o) => o.kind === view.brain)?.reason : undefined;
  const missingCli =
    view.brain !== "model" &&
    (missingReason === "not_installed" || missingReason === "cant_start" || missingReason === "cli_outdated") &&
    offOn &&
    offOn.kind !== "managed" &&
    (installableCli(view.brain) || cliCommandWayOut(t, view.brain, offOn, missingReason, offOn.name))
      ? { kind: view.brain, reason: missingReason, machine: offOn }
      : null;
  // No AI to think with at all (nothing signed in, no key): the first screen offers to add one.
  const empty =
    !switched &&
    aiState?.state === "no_ai" &&
    (aiState.reason === "no_key" || (aiState.reason === "not_signed_in" && !s.currentAccount));
  const signedOut = !switched && s.signedOut && s.currentAccount != null && s.savedCard !== "key";
  const atLimit = !switched && s.waitsAtLimit;
  // While it can't think (at its limit, signed out, with nothing), the agent sleeps under the night, through the
  // whole flow; another account brings the day.
  const asleep = atLimit || signedOut || empty;
  const day = useDawn(!asleep);
  const acc = adding?.again ?? adding?.also;
  const signPlan = adding && adding.row.choice !== "key" ? adding.row.choice : undefined;
  const signKind: MachineAccountKind = acc?.kind ?? "claude_code";
  const signCoding = signPlan && isPlanId(signPlan) ? signPlan : undefined;
  // Whose page the sign-in is on: Gemini's is Google's.
  const brand = signKind === "antigravity" ? "Google" : t(`aiAccounts.connect.${signKind}`);
  // The sky's mark: the AI it thinks with, the one signing in, or an empty place while it has none.
  const markOf: AiChoice | "slot" | undefined =
    screen === "signin" ? signPlan : screen === "glance" && empty ? "slot" : (switched?.row.choice ?? s.savedCard);
  const title =
    screen === "more"
      ? t("agentPage.work.brain.v2.moreTitle", g)
      : screen === "computer"
        ? t("agentPage.work.computer.title", g)
        : screen === "signin"
          ? adding?.again
            ? signCoding
              ? t("aiAccounts.page.newKey")
              : t("agentPage.work.brain.add.againTitle", { brand })
            : signCoding
              ? t("agentPage.work.brain.add.titlePlan", { plan: planLabel(t, signCoding) })
              : t(`agentPage.work.brain.add.title.${signKind}`)
          : t("agentPage.work.brain.v2.title", g);

  /**
   * What its runs do at its plan's limit (ADR 0041 §6), while that plan can think for it: the accounts they go on with,
   * or that it waits, with a way out where nothing else would take its runs: its computer's own sign-in first, where
   * that can think for it, else one more account of its AI. A plan whose runs never move on says only that it waits,
   * once at its limit.
   */
  const limitNote = (): ReactNode => {
    if (empty || signedOut || s.savedCard === "key" || (s.next === null && !s.limitedNow)) return null;
    const next = s.next ?? [];
    const alone = s.limitedNow
      ? !s.goesOnWith && s.offers.length === 0
      : s.next !== null && next.length === 0 && view.accountPinned !== true;
    const ownFirst = alone && can("brain") ? s.ownFirst : undefined;
    // At its limit the new account takes its runs now; before it, one more stays as backup, next in its order.
    const add = alone && signs && !ownFirst ? onAdd : null;
    const text = s.goesOnWith
      ? t("agentPage.work.brain.limit.now", { account: accountInLine(t, s.goesOnWith) })
      : s.limitedNow
        ? [
            t("agentPage.work.brain.limit.waitsNow"),
            s.offers.length > 0 ? t("agentPage.work.brain.v2.limitHelp", g) : "",
          ]
            .filter(Boolean)
            .join(" ")
        : limitOrderText(t, next);
    const choice = s.savedCard;
    return (
      <SettingNote icon={s.goesOnWith || (!s.limitedNow && next.length > 0) ? "layers" : "clock"} live>
        {text}
        {ownFirst && (
          <>
            {" "}
            <Button variant="link" disabled={busy} onClick={() => confirm(ownFirst)}>
              {t("agentPage.work.brain.limit.ownFirst")}
            </Button>
          </>
        )}
        {add && (
          <>
            {" "}
            <Button
              variant="link"
              disabled={busy}
              onClick={() => add({ start: choice, ...(s.limitedNow ? {} : { spare: true }) })}
            >
              {t("usageCard.addAccount")}
            </Button>
          </>
        )}
      </SettingNote>
    );
  };

  /** What the account in use and the last change say, under the account. */
  const accountNotes = (): ReactNode => {
    const inUse = s.currentAccount ? accountInLine(t, s.currentAccount) : (s.currentRow?.title ?? "");
    return (
      <>
        {switched && (
          <SettingNote icon="check" live>
            {switched.line}
            {/* "e-mail" whole: the line never breaks at its hyphen. */}
            {switched.row.lends && ` ${heldWhole(t("connectAi.chat.told", { name: switched.row.ownerName ?? "" }))}`}{" "}
            <Button variant="link" disabled={busy} onClick={() => void undo()}>
              {t("agentPage.work.brain.v2.undo")}
            </Button>
          </SettingNote>
        )}
        {switched && switched.missed.length > 0 && (
          <SettingNote icon="alert" live>
            {t("agentPage.work.brain.v2.missed", {
              count: switched.missed.length,
              names: namesText(t, switched.missed, 2),
            })}
          </SettingNote>
        )}
        {switched && switched.team.length > 0 && (
          <SettingNote icon="layers" live>
            {t("agentPage.work.brain.v2.alsoUses", {
              count: switched.team.length,
              names: namesText(
                t,
                switched.team.map((a) => a.name),
                2,
              ),
              account: switched.from,
            })}{" "}
            <Button variant="link" disabled={busy} onClick={() => void takeAlong("team")}>
              {t("agentPage.work.brain.v2.alsoSwitch")}
            </Button>
          </SettingNote>
        )}
        {switched && switched.idle.length > 0 && (
          <SettingNote icon="layers" live>
            {t("agentPage.work.brain.v2.idleToo", {
              count: switched.idle.length,
              names: namesText(
                t,
                switched.idle.map((a) => a.name),
                2,
              ),
            })}{" "}
            <Button variant="link" disabled={busy} onClick={() => void takeAlong("idle")}>
              {t("agentPage.work.brain.v2.idleUse")}
            </Button>
          </SettingNote>
        )}
        {arrived && (
          <SettingNote icon="check" live>
            {t("agentPage.work.brain.add.done", { account: accountInLine(t, arrived), computer: s.computerName })}
          </SettingNote>
        )}
        {empty && <SettingNote icon="info">{t("agentPage.work.brain.v2.empty", g)}</SettingNote>}
        {signedOut && s.savedCard !== "key" && (
          <SettingNote icon="alert">
            {t("agentPage.work.brain.v2.signedOut", { ...g, account: inUse, brand: planLabel(t, s.savedCard) })}
          </SettingNote>
        )}
        {limitNote()}
        {s.kind !== "model" && !view.canUsePlans && ownerFirst && (
          <SettingNote icon="info">{t("agentPage.work.brain.accountWho", { ...g, owner: ownerFirst })}</SettingNote>
        )}
        {missingCli ? (
          <CliMissing
            machine={missingCli.machine}
            kind={missingCli.kind}
            computer={missingCli.machine.name}
            reason={missingCli.reason}
          />
        ) : (
          savedSide?.text && <SettingNote icon={savedSide.icon}>{savedSide.text}</SettingNote>
        )}
        {s.savedCard === "gemini" && geminiPersonal(s.currentAccount) && (
          <SettingNote icon="alert">{t("connectAi.plan.gemini.warning")}</SettingNote>
        )}
        {offTool && offOn ? <ToolOffWayOut machine={offOn} tool={offTool} /> : toolOffHere && <ToolsOffHereNote />}
      </>
    );
  };

  const body = (): ReactNode => {
    if (screen === "glance")
      return (
        <>
          {s.hold && <PlanHold hold={s.hold} />}
          {s.hold && s.savedCard === "key" && can("brain") && (
            <SettingNote icon="clock">{t("connectAi.key.closed")}</SettingNote>
          )}
          <AiChoiceFields
            state={choice}
            parts={["account"]}
            onAccount={pickAccount}
            extra={extra}
            {...(onAdd ? { onAdd: () => onAdd() } : {})}
            {...(signs ? { onAgain: againFrom } : {})}
            onManage={manage}
            disabled={busy || !can("brain")}
          />
          {accountNotes()}
          {offOn && view.brain !== "model" && <CliFetchLine machine={offOn} cli={CLI_OF_BRAIN[view.brain]} />}
          {!empty && <AiChoiceFields state={choice} parts={["model", "effort"]} disabled={busy || !can("brain")} />}
          {modelLimit && (
            <SettingNote icon="alert" live>
              {modelLimit}
            </SettingNote>
          )}
          {needs && s.plan && (
            <SettingNote icon="info" live>
              {t(`brain.modelHow.${needs}`)}
              <span style={{ display: "block", marginTop: 8 }}>
                <OpenPage href={s.plan.site}>
                  {t("aiAccounts.add.openKeys", { site: new URL(s.plan.site).host })}
                </OpenPage>
              </span>
            </SettingNote>
          )}
          {!empty && (
            <div className="bd-lines">
              <BrainLine
                label={t("agentPage.work.brain.v2.more")}
                value={s.speedOn ? t("aiHub.moreSpeed") : t("agentPage.work.brain.advanced.contents.model")}
                onOpen={openMore}
              />
            </div>
          )}
          {s.kind === "model" && !can("model") && <SettingNote icon="lock">{adminsOnly}</SettingNote>}
        </>
      );
    if (screen === "signin" && adding && acc && view.computer) {
      const provider = signCoding ?? signInProviderOf(acc.provider);
      const signedIn = (a: MachineAccount) => {
        setAdded((list) => [...list.filter((x) => x.id !== a.id), a]);
        // The account in use signed in again: nothing to switch, it thinks again.
        if (a.id === view.account) {
          setSwitched(null);
          setArrived(a);
          refresh();
          home();
          return;
        }
        void switchTo({
          ...adding.row,
          id: `account:${a.id}`,
          kind: "account",
          choice: planOfAccount(a),
          brain: a.kind,
          account: a,
          act: "use",
          current: false,
          moves: null,
        });
      };
      return (
        <div className="arrival-main__steps">
          {adding.again && !signCoding && (
            <SettingNote icon="info">
              {t("agentPage.work.brain.add.againNote", { ...g, account: accountInLine(t, adding.again) })}
            </SettingNote>
          )}
          <AddAccount
            key={acc.id}
            machineId={view.computer.machineId}
            kind={signKind}
            computer={s.computerName}
            again={adding.again?.id}
            fresh
            {...(provider ? { provider } : {})}
            email={acc.email}
            onAdded={signedIn}
            onUse={signedIn}
            onSigningIn={setSigningIn}
          />
        </div>
      );
    }
    if (screen === "more") {
      const shownContext =
        m.contextTokens !== null && s.contextOptions.includes(m.contextTokens) ? m.contextTokens : null;
      const line = (key: "speed" | "context", label: string, value: string, content: ReactNode) => (
        <>
          <BrainLine
            label={label}
            value={value}
            folds
            open={fold === key}
            controls={`bd-fold-${key}`}
            onOpen={() => setFold(fold === key ? null : key)}
          />
          <Fold id={`bd-fold-${key}`} open={fold === key}>
            {content}
          </Fold>
        </>
      );
      return (
        <div className="bd-lines">
          {s.speedOn &&
            line(
              "speed",
              t("agentPage.work.brain.speed"),
              t(`agentPage.work.brain.speeds.${m.speed}`),
              <SpeedField value={m.speed} onChange={(v) => setMore({ ...m, speed: v })} />,
            )}
          {line(
            "context",
            t("agentPage.work.brain.context"),
            shownContext ? contextSize(shownContext) : t("brain.auto.label"),
            <ContextField
              value={m.contextTokens}
              options={s.contextOptions}
              kind={s.kind}
              onChange={(n) => setMore({ ...m, contextTokens: n })}
            />,
          )}
          {m.accountPinned !== undefined && (
            <div className="bd-row">
              <PinAccount on={m.accountPinned} onChange={(on) => setMore({ ...m, accountPinned: on })} />
            </div>
          )}
          {s.runsOn.length > 1 && can("machine") && (
            <BrainLine
              label={t("agentPage.work.brain.v2.computer")}
              value={s.computerName}
              onOpen={() => {
                setMachinePick(undefined);
                go("computer");
              }}
            />
          )}
          {copyOn && (
            <BrainLine
              label={t("agentPage.work.brain.copy.row")}
              value={t("agentPage.work.brain.copy.rowLine")}
              opensDialog
              onOpen={() => setCopying(true)}
            />
          )}
        </div>
      );
    }
    if (screen === "computer")
      return (
        <PickList
          options={s.runsOn.map((x) => ({
            value: x.machineId,
            label: s.nameOf(x.name),
            description: x.online ? t("agentPage.work.computer.online") : t("agentPage.work.computer.offline"),
          }))}
          value={machineValue}
          onChange={setMachinePick}
          label={title}
        />
      );
    return null;
  };

  /** A row in a button or a sentence: an unnamed account by its maker ("Usar Claude"), else its title. */
  const rowSaid = (r: BrainRow) => (r.account ? accountInLine(t, r.account) : r.title);
  /** The footer, always the same: the main action at its end. */
  const footer = (o: { second?: ReactNode; main?: ReactNode }) => (
    <DialogFooter key={screen} className="bd-foot">
      {o.second}
      {o.main}
    </DialogFooter>
  );
  const cancel = (
    <Button variant="ghost" disabled={busy} onClick={back}>
      {t("common.cancel")}
    </Button>
  );
  const finish = (
    <Button variant="primary" onClick={onClose}>
      {t("agentPage.work.brain.v2.finish")}
    </Button>
  );
  const foot = (): ReactNode => {
    if (screen === "glance") {
      const signIn =
        !switched && s.signInAgain && s.currentRow && s.currentAccount && view.computer
          ? { row: s.currentRow, again: s.currentAccount }
          : null;
      // At its limit, its owner's account with the most room, one click away.
      const best = atLimit && can("brain") ? s.offers[0] : undefined;
      return footer({
        main: signIn ? (
          <Button
            variant="primary"
            onClick={() => {
              setAdding(signIn);
              go("signin");
            }}
          >
            {t(isPlanId(s.savedCard) ? "aiAccounts.page.newKey" : "agentPage.work.brain.signInAgain")}
          </Button>
        ) : empty && onAdd ? (
          <Button variant="primary" onClick={() => onAdd()}>
            {t("aiFlow.title")}
          </Button>
        ) : best ? (
          <Button variant="primary" disabled={busy} loading={busy} onClick={() => confirm(best)}>
            {t("connectAi.use", { label: rowSaid(best) })}
          </Button>
        ) : (
          finish
        ),
      });
    }
    if (screen === "signin") return footer({ main: cancel });
    if (screen === "more") {
      const now: Advanced = {
        effort: m.effort,
        speed: m.speed,
        contextTokens: m.contextTokens,
        onlyOwner: m.onlyOwner,
        ...(m.accountPinned !== undefined ? { accountPinned: m.accountPinned } : {}),
      };
      // The effort is the first screen's and whom it answers the account's: only what this screen holds goes back.
      const reset: Advanced = { ...m, ...advancedDefaults(s.kind, now), effort: m.effort, onlyOwner: m.onlyOwner };
      return footer({
        second: (
          <Button
            disabled={
              (reset.speed === m.speed &&
                reset.contextTokens === m.contextTokens &&
                reset.accountPinned === m.accountPinned) ||
              busy
            }
            onClick={() => setMore(reset)}
          >
            {t("agentPage.work.brain.advanced.defaults")}
          </Button>
        ),
        main: (
          <Button variant="primary" disabled={busy} loading={busy} onClick={() => void saveMore()}>
            {t("agentPage.work.brain.v2.finish")}
          </Button>
        ),
      });
    }
    if (screen === "computer")
      return footer({
        second: cancel,
        main: (
          <Button
            variant="primary"
            disabled={!machineChosen || machineValue === work.machineId || busy}
            loading={busy}
            onClick={() => void saveMachine()}
          >
            {t("agentPage.work.computer.useMachine", { computer: machineChosen ? s.nameOf(machineChosen.name) : "" })}
          </Button>
        ),
      });
    return null;
  };

  const hasBack = trail.length > 1;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      closeLabel={t("common.close")}
      bare
      className="arrival arrival-chat bd"
    >
      <div className="arrival-hero">
        <TeamScene
          agents={[agent]}
          lead={agent.id}
          asleep={asleep}
          day={day}
          expression={switched || arrived ? "happy" : undefined}
        >
          {markOf && (
            <>
              <span
                // A switch done lights the trail anew, one pixel after the other.
                key={switched ? "lit" : "still"}
                className="team-scene__trail"
                data-state={busy ? "walk" : asleep ? undefined : "done"}
                data-lit={switched ? true : undefined}
              >
                {[0, 1, 2, 3, 4].map((n) => (
                  <i key={n} style={{ "--n": n } as CSSProperties} />
                ))}
              </span>
              {/* Another account's mark comes in where the last one stood; while one is chosen, an empty place. */}
              <span key={markOf} className={cx("team-scene__mark", markOf === "slot" && "team-scene__mark--slot")}>
                {markOf === "slot" ? (
                  <Icon name="plus" />
                ) : markOf === "key" ? (
                  <Icon name="key" />
                ) : (
                  <ProviderLogo id={planMark(markOf)} size="tile" />
                )}
              </span>
            </>
          )}
        </TeamScene>
        <CloseButton glass className="arrival-hero__close" onClick={onClose} />
      </div>
      <div className="bd-glide" ref={glide}>
        {/* The screen takes the focus as it comes: named by its title, so a screen reader says where it is (the drawn
            title is hidden from it, and a dialog's own name isn't read again on a move inside). */}
        {/* biome-ignore lint/a11y/useSemanticElements: a screen of the dialog, not a group of form fields */}
        <div
          key={`${screen}:${trail.length}`}
          ref={screenRef}
          className="bd-screen"
          data-dir={dir}
          tabIndex={-1}
          role="group"
          aria-label={title}
        >
          {/* The dialog's name is its hidden title; this is the same sentence, drawn. */}
          <div className="arrival-lede arrival-lede--row">
            {hasBack && (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="chevronLeft"
                aria-label={t("common.back")}
                disabled={busy}
                onClick={back}
              />
            )}
            <p className="arrival-lede__title" aria-hidden="true">
              {title}
            </p>
          </div>
          <DialogBody>{body()}</DialogBody>
        </div>
        {foot()}
      </div>
      {copying && copyFrom && (
        <UseOnAgentsDialog
          initial={copyFrom}
          extra={{ contextTokens: s.shownContext, ...(s.speedOn ? { speed: view.speed } : {}) }}
          exclude={agent.id}
          autonomy={view.autonomy}
          onClose={() => {
            setCopying(false);
            refresh();
          }}
        />
      )}
      {asks.dialog}
    </Dialog>
  );
}
