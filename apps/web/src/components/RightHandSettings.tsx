import type { Agent, AgentBrain } from "@agenteschat/client";
import {
  useAgentBrain,
  useAuthConfig,
  useCredentials,
  useModels,
  usePlatformKey,
  useRightHandPlace,
  useSetRightHandPlace,
  useSetTeamWeekPrefs,
  useSettings,
  useTeamWeekPrefs,
  useUpdateAgent,
  useUpdateSettings,
  useWorkspaceUsesApi,
} from "@agenteschat/client";
import { selfHosted } from "@agenteschat/client/lib/about";
import { accountTitle } from "@agenteschat/client/lib/ai-accounts";
import { audienceOf, audiencePatch } from "@agenteschat/client/lib/audience";
import { modelRows } from "@agenteschat/client/lib/brain-picker";
import { WORKSPACE_COMPUTER_KIND } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { usdSign } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { computerShape } from "@agenteschat/client/lib/machines";
import { workspaceBudgetText } from "@agenteschat/client/lib/new-agent";
import { planLabel, planOfAccount } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { brainPlan } from "@agenteschat/client/lib/plans";
import { AUTO, apiModelName, isAuto, modelChoices } from "@agenteschat/client/lib/providers";
import {
  mineStatus,
  placeAudienceKey,
  RIGHT_HAND_POWERS,
  rightHandComputerLine,
  rightHandNoComputer,
  rightHandPlaceFacts,
  tellsNameStory,
} from "@agenteschat/client/lib/right-hand";
import {
  type LodiPrefs,
  type LodiPrefsPatch,
  type LodiSwitch,
  type TeamWeekPeriod,
  teamWeekOn,
} from "@agenteschat/client/lib/right-hand-prefs";
import {
  AffixInput,
  BrainIcon,
  BrainLogo,
  Button,
  Card,
  CardFooter,
  CardHeader,
  ComputerIcon,
  Dialog,
  DialogBody,
  DialogFooter,
  GroupHeading,
  Icon,
  ProviderLogo,
  Section,
  Select,
  type SelectOption,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";

import { Link } from "@tanstack/react-router";

import { type ReactNode, type RefObject, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudienceChoice } from "@/components/AgentAudience";
import { AgentAvatar } from "@/components/AgentAvatar";
import { LookRows, modelOptions } from "@/components/AgentFields";
import { RightHandApprovalsCard } from "@/components/ApprovalCover";
import { AiChoiceDialog } from "@/components/ai/AiChoiceDialog";
import { type ModelPickerForm, ModelPickerTrigger } from "@/components/ai/ModelPicker";
import { PlanHold, usePlanHold } from "@/components/ai/plan-hold";
import { useAgentComputer } from "@/components/computer/facts";
import { useOpenComputer } from "@/components/computer/open";
import { useConnectAi } from "@/components/connect-ai-context";
import { HelpLink } from "@/components/HelpLink";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { RightHandFacts } from "@/components/RightHandFacts";
import { TeamWeekSchedule } from "@/components/TeamWeekSchedule";
import { useDirectory } from "@/hooks/useDirectory";
import { usePersonalView } from "@/hooks/usePersonalView";
import { Trans } from "@/i18n/Trans";

import { fullLook, lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";

/**
 * The right hand's page (ADR 0137): its computer when it has one and how it works (a dialog), then its settings in
 * three groups. "Só para você": the AI the viewer's own conversation thinks with, and what it creates and adjusts for
 * them without asking. What it does by itself, each with its switch. "Para todo o workspace", only for who manages
 * agents: its name and look, the AI of people with no plan of their own, and who may use it. Its instructions are on
 * their own tab, as any agent's.
 */
export function RightHandSettingsSection({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <div className="ac-groups">
      <Card id="agp-sec-computer">
        <SettingRows>
          <RightHandComputerRow agent={agent} />
          <RightHandHowRow agent={agent} />
        </SettingRows>
      </Card>
      <section className="rh-group" aria-labelledby="rh-group-mine">
        <GroupHeading id="rh-group-mine" title={t("rightHand.settings.groupMine")} />
        <Card>
          <SettingRows>
            <RightHandMinePicker agent={agent} />
          </SettingRows>
        </Card>
        <RightHandApprovalsCard />
      </section>
      <RightHandOwn name={agent.name} />
      {can(org, "manage_agents") && (
        <section className="rh-group" aria-labelledby="rh-group-workspace">
          <GroupHeading
            id="rh-group-workspace"
            title={t("rightHand.settings.groupWorkspace")}
            note={`· ${t("rightHand.settings.groupAdmins")}`}
          />
          <RightHandForm agent={agent} />
        </section>
      )}
    </div>
  );
}

/** A plan's maker, its account's name ("Plano Claude") and whose it is, to anyone but its owner: a row's value line. */
function PlanLine({ kind, label, owner, model }: { kind: PlanKind; label?: string; owner?: string; model?: string }) {
  const { t } = useTranslation();
  return (
    <span className="rh-value ac-iconline">
      <BrainLogo kind={kind} size="xs" />
      <span>
        <b>{t("rightHand.settings.planName", { name: label ?? t(`aiAccounts.connect.${kind}`) })}</b>
        {owner && ` · ${t("rightHand.settings.planOwner", { owner })}`}
        {model && ` · ${model}`}
      </span>
    </span>
  );
}

/** The plan's selected row, with the same name and maker as the model list (Automático included). */
const usePlanModel = (view: AgentBrain | undefined) => {
  const { t } = useTranslation();
  return view && view.brain !== "model" ? modelRows(t, view, brainPlan(view)).find((r) => r.checked) : undefined;
};

type PlanKind = "claude_code" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";
const planKind = (kind: string | undefined): PlanKind | null => (kind && kind !== "model" ? (kind as PlanKind) : null);

/**
 * "Sua IA" (ADR 0137 §11): one line that opens, with what answers the viewer in their own DM with the right hand under
 * its name (the maker's mark, its name, what it is to them: Claude · seu plano), or that nothing does yet. Its dialog
 * holds the choice: their own plan (connecting one, or another) or the workspace's AI. The DM's header opens the same
 * dialog from the model. Settings shows the account and whose it is.
 */
export function RightHandMinePicker({
  agent,
  header = false,
  form,
  opener,
}: {
  agent: Agent;
  header?: boolean;
  /** Opened from a phone header's ⋯: it draws no button and hands over how it opens. */
  opener?: RefObject<(() => void) | null> | undefined;
  /** In the header: how much its button says (`ModelPickerForm`), as the header has room. */
  form?: ModelPickerForm;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const connect = useConnectAi();
  const held = usePlanHold() !== null;
  const view = useAgentBrain(org.id, agent.id, true, false, "mine").data;
  const models = useModels();
  const platform = usePlatformKey(org.id).data === true;
  const [open, setOpen] = useState(false);
  const status = mineStatus(view, me.user.id, platform, agent.brain?.maker);
  const first = (id: string) => dir.memberById.get(id)?.name.split(" ")[0] ?? "";
  const model = usePlanModel(view);
  // Keep the header button in place while the personal choice loads.
  if (!status && !header) return null;
  // Connecting is a dialog of its own: this one closes for it, and its Back opens this one again.
  const connectMine = connect
    ? () => {
        setOpen(false);
        connect.open({ account: true, agentIds: [agent.id], onBack: () => setOpen(true) });
      }
    : null;
  let face: ReactNode = null;
  let name: string;
  let what: string | null = null;
  let text = t("rightHand.settings.mine");
  if (status?.kind === "own") {
    const kind = planKind(status.brain);
    const provider = view?.accounts.find((a) => a.id === view.account)?.provider;
    // A plan like OpenCode sells several makers' models. The header names the model, the row names the account.
    const maker = header ? model?.maker : undefined;
    face = <ProviderLogo id={maker ?? provider ?? status.brain} size="xs" />;
    text = model?.label ?? t("brain.auto.label");
    name = status.label ?? (kind ? t(`aiAccounts.connect.${kind}`) : t("rightHand.settings.mine"));
    what = status.ownerId
      ? t("rightHand.settings.mineOf", { owner: first(status.ownerId) })
      : t("rightHand.settings.mineYours");
  } else if (status?.kind === "key") {
    const api = models.data?.models.find((m) => m.id === agent.model);
    const provider = status.provider ?? api?.provider;
    face = provider ? <ProviderLogo id={provider} size="xs" /> : <Icon name="key" size={14} />;
    text = apiModelName(t, agent.model, api?.label, provider);
    name = status.label ?? t("rightHand.settings.mineKeyName");
    what = t("rightHand.settings.mineKey");
  } else if (status?.kind === "plan") {
    const kind = planKind(status.brain);
    const shared = agent.brain?.kind === status.brain ? agent.brain : null;
    const provider = shared?.provider ?? null;
    face = <ProviderLogo id={provider ?? status.brain} size="xs" />;
    name = kind ? planLabel(t, planOfAccount({ kind, provider })) : t("rightHand.settings.mineKeyName");
    text = shared?.model && !isAuto(shared.model) ? shared.model : name;
    what = t("rightHand.settings.minePlan");
  } else {
    name = t("rightHand.settings.mineNobody");
  }
  const value = !header && (
    <span className={face ? "rh-value ac-iconline" : "rh-value"}>
      {face}
      <span>
        <b>{name}</b>
        {what && ` · ${what}`}
        {model && ` · ${model.label}`}
      </span>
    </span>
  );
  const g = agentGrammar(agent.name);
  if (opener) opener.current = () => setOpen(true);
  return (
    <>
      {opener ? null : header ? (
        <ModelPickerTrigger
          agent={agent}
          className="channel__brain"
          open={open}
          onOpen={() => setOpen(true)}
          mark={face ?? <BrainIcon kind="agent" size={14} />}
          text={text}
          {...(form ? { form } : {})}
        />
      ) : (
        <SettingRow id="rh-mine" title={t("rightHand.settings.mine")} status={value} onOpen={() => setOpen(true)} />
      )}
      <AiChoiceDialog
        open={open}
        onClose={() => setOpen(false)}
        agent={agent}
        target={{ kind: "lodi", agentId: agent.id, scope: "mine" }}
        title={t("rightHand.settings.mineTitle", g)}
        // At the account list's foot, "Adicionar IA", its Back opening this again. On a billing hold nothing connects
        // before the plan, whose one way in is the hold's banner (ADR 0162).
        {...(connectMine && !held ? { onAdd: connectMine } : {})}
      />
    </>
  );
}

/**
 * "Computador": the row opens the computer every agent's page opens, which for the right hand is the viewer's own
 * place and nobody else's. Like any agent's, where it works is picked here (ADR 0175, amendment of 2026-12-02): the
 * workspace's computer or one the viewer connected, for what they ask in their own conversation. Where it has none
 * for anyone (the workspace has no computer of its own, none of theirs picked) the row stays and says why.
 */
function RightHandComputerRow({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const view = useAgentComputer(agent);
  const openComputer = useOpenComputer();
  const placeQ = useRightHandPlace(org.id);
  const setPlace = useSetRightHandPlace(org.id);
  const none = useRightHandNoComputer(view.desktop?.reason);
  if (!view.ready || view.forbidden || !view.facts) return null;
  const place = rightHandPlaceFacts(placeQ.data);
  const g = agentGrammar(agent.name);
  const move = (machineId: string | null) => {
    const name = machineId ? place?.choices.find((m) => m.machineId === machineId)?.name : null;
    setPlace.mutate(machineId, {
      onSuccess: () =>
        toast.show(
          name ? t("rightHand.place.saved", { ...g, computer: name }) : t("rightHand.place.savedWorkspace", g),
        ),
      onError: (e) => toast.show(errorText(t, e), "error"),
    });
  };
  const options: SelectOption[] = [
    ...(place?.workspace
      ? [
          {
            value: place.workspace.machineId,
            label: t("rightHand.place.workspace"),
            description: t("rightHand.place.workspaceNote"),
            leading: <ComputerIcon kind={WORKSPACE_COMPUTER_KIND} size={16} />,
          },
        ]
      : []),
    ...(place?.choices ?? []).map((m) => ({
      value: m.machineId,
      label: m.name,
      description: `${m.online ? t("rightHand.place.online") : t("rightHand.place.offline")} · ${t(placeAudienceKey(m.audience), g)}`,
      leading: <ComputerIcon kind={computerShape(m)} size={16} />,
    })),
  ];
  const picker =
    place && place.choices.length > 0 ? (
      <Select
        size="sm"
        aria-label={t("rightHand.place.label", g)}
        placeholder={t("rightHand.place.label", g)}
        value={place.value ?? ""}
        options={options}
        disabled={setPlace.isPending}
        onValueChange={(v) => {
          if (v === place.value) return;
          move(v === place.workspace?.machineId ? null : v);
        }}
      />
    ) : null;
  // Its own computer offline: the cause, and the one way out beside it.
  const out =
    place?.line?.key === "rightHand.place.offlineLine" && place.workspace ? (
      <Button size="sm" disabled={setPlace.isPending} onClick={() => move(null)}>
        {t("rightHand.place.useWorkspace")}
      </Button>
    ) : null;
  const placeLine = place?.line ? t(place.line.key, { ...g, computer: place.line.computer }) : null;
  // On the workspace's computer the row says what that place is, after why it went back there when it did.
  const workspaceLine = none ? none.line : t(rightHandComputerLine(view.facts.machine));
  const status = place?.own ? (
    placeLine
  ) : placeLine ? (
    <>
      {placeLine} {workspaceLine}
    </>
  ) : (
    workspaceLine
  );
  const canOpen = !none || place?.own;
  if (!picker && !out) {
    return none ? (
      <SettingRow id="rh-computer" title={t("agentComputer.button")} status={status}>
        {none.action}
      </SettingRow>
    ) : (
      <SettingRow
        id="rh-computer"
        title={t("agentComputer.button")}
        status={status}
        onOpen={() => openComputer(agent.id)}
      />
    );
  }
  return (
    <SettingRow id="rh-computer" title={t("agentComputer.button")} status={status}>
      {picker}
      {out}
      {canOpen && (
        <Button size="sm" onClick={() => openComputer(agent.id)}>
          {t("rightHand.place.open")}
        </Button>
      )}
      {!canOpen && none?.action}
    </SettingRow>
  );
}

/**
 * Why the right hand has no computer for anyone (the workspace has none of its own), as a line and the way out: its
 * row on its page and its DM's sidebar alike. Null while it has one.
 */
export function useRightHandNoComputer(reason: string | null | undefined) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const auth = useAuthConfig();
  const connect = useConnectAi();
  const none = rightHandNoComputer(reason, selfHosted(auth.data));
  if (!none) return null;
  return {
    line:
      none === "rightHand.computerNoHomeServer" ? (
        <Trans i18nKey={none} components={{ guide: <HelpLink slug="install-on-a-server" section="computers" /> }} />
      ) : (
        t(none)
      ),
    action: none === "rightHand.computerNoHome" && can(org, "pair_computers") && (
      <Button size="sm" icon="plus" onClick={() => connect?.pairComputer()}>
        {t("rightHand.addComputer")}
      </Button>
    ),
  };
}

/**
 * "Como funciona": one row that opens what the right hand is, in words: whose permissions it acts with, what only it
 * does (`RIGHT_HAND_POWERS`) and where its name comes from.
 */
function RightHandHowRow({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingRow id="rh-powers" title={t("rightHand.profile.how")} onOpen={() => setOpen(true)} />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t("rightHand.profile.how")}
        description={tellsNameStory(agent) ? t("rightHand.profile.nameStory") : undefined}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogBody>
          <RightHandFacts ai={false} />
          <Section
            title={t("rightHand.powers.title")}
            info={{ name: t("common.about", { label: t("rightHand.powers.title") }), text: t("rightHand.powers.help") }}
          >
            <ul className="rh-powers">
              {RIGHT_HAND_POWERS.map((p) => (
                <li key={p.id} className="ac-iconline">
                  <Icon name="check" size={16} />
                  <span>{t(`rightHand.powers.${p.id}`)}</span>
                </li>
              ))}
            </ul>
          </Section>
        </DialogBody>
      </Dialog>
    </>
  );
}

function RightHandForm({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const update = useUpdateAgent(org.id, agent.id);
  const models = useModels();
  const credentials = useCredentials(org.id, can(org, "manage_credentials"));
  const platform = usePlatformKey(org.id);
  const usesApi = useWorkspaceUsesApi(org.id);
  const defaultBudget = useSettings(org.id).data?.defaultAgentBudgetUsd;
  const { solo } = usePersonalView();
  const [budget, setBudget] = useState(agent.monthlyBudgetUsd == null ? "" : String(agent.monthlyBudgetUsd));
  const [looking, setLooking] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [look, setLook] = useState(() => fullLook(lookOf(agent)));
  const g = agentGrammar(agent.name);
  const label = t("rightHand.label");
  const dir = useDirectory(org.id);
  const hold = usePlanHold();
  const connect = useConnectAi();
  // The workspace's AI (ADR 0137 §11): what every DM thinks with while its person has no plan of their own.
  const kind = planKind(agent.brain?.kind);
  const view = useAgentBrain(org.id, agent.id, true, false, "workspace").data;
  const planModel = usePlanModel(view)?.label;
  const signIn = view?.accounts.find((a) => a.id === view.account);
  const key = view?.workspaceAi?.key;
  const ownerId = signIn?.ownerId;
  const firstOf = (id: string | null | undefined) => (id ? dir.memberById.get(id)?.name.split(" ")[0] : undefined);
  const save = (patch: Parameters<typeof update.mutate>[0], onSuccess?: () => void) =>
    update.mutate(patch, { onSuccess, onError: (e) => toast.show(errorText(t, e), "error") });
  const saveBudget = () => {
    const typed = budget.trim().replace(",", ".");
    const amount = typed === "" ? null : Number(typed);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0))
      return toast.show(t("agent.budgetInvalid"), "error");
    if (amount !== (agent.monthlyBudgetUsd ?? null)) save({ monthlyBudgetUsd: amount });
  };
  const list = modelOptions(
    t,
    i18n.language,
    modelChoices(models.data?.models ?? [], credentials.data ?? [], platform.data ?? false),
  );
  const theirs = (id: string | null | undefined) => (id && id !== me.user.id ? firstOf(id) : undefined);
  // Another AI: the Connect dialog, with every provider to pick from, over this one. On a billing hold nothing connects
  // before the plan (ADR 0162).
  return (
    <>
      {hold && (
        <Card className="ai-panel">
          <PlanHold hold={hold} />
        </Card>
      )}
      <Card>
        <SettingRows>
          <SettingRow
            id="rh-name"
            title={t("rightHand.settings.name")}
            hint={t("rightHand.settings.nameHelp", { ...g, label })}
          >
            <span className="rh-set__name">
              <button
                type="button"
                className="rh-set__face-edit"
                aria-label={t("rightHand.settings.lookEdit", g)}
                title={t("rightHand.settings.lookEdit", g)}
                onClick={() => setLooking(true)}
              >
                <AgentAvatar agentId={agent.id} name={agent.name} size="md" />
              </button>
              {/* Fixed (ADR 0137, addendum of 2026-12-21): linked chats and help pages reach it by these. */}
              <span className="rh-set__fixed">
                <b>{agent.name}</b>
                <span className="muted">@{agent.handle}</span>
              </span>
            </span>
          </SettingRow>
          <SettingRow
            id="rh-ai"
            title={t("rightHand.settings.workspace")}
            status={
              kind ? (
                <PlanLine
                  kind={kind}
                  label={signIn ? accountTitle(t, signIn) : undefined}
                  owner={theirs(ownerId)}
                  model={planModel}
                />
              ) : (
                <span className="rh-value ac-iconline">
                  {key ? <ProviderLogo id={key.provider} size="xs" /> : <Icon name="key" size={14} />}
                  <span>
                    <b>{key?.label ?? t("rightHand.settings.mineKeyName")}</b>
                    {` · ${agent.model === AUTO ? t("brain.auto.label") : (list.find((o) => o.value === agent.model)?.label ?? agent.model)}`}
                  </span>
                </span>
              )
            }
            onOpen={() => setChoosing(true)}
          />
          {usesApi && (
            <SettingRow
              id="rh-budget"
              title={t("rightHand.settings.budget")}
              hint={t("rightHand.settings.budgetHelp", g)}
            >
              <span className="rh-set__budget">
                <AffixInput
                  aria-label={t("rightHand.settings.budget")}
                  prefix={usdSign(i18n.language)}
                  inputMode="decimal"
                  value={budget}
                  placeholder={workspaceBudgetText(t, i18n.language, defaultBudget)}
                  onChange={(e) => setBudget(e.target.value)}
                  onBlur={saveBudget}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
                <span className="muted">{t("rightHand.settings.perMonth")}</span>
              </span>
            </SettingRow>
          )}
        </SettingRows>
        <CardFooter icon="lock">
          {t("rightHand.settings.lock", g)}{" "}
          <Link
            to="/org/$orgId/settings/$section"
            params={{ orgId: org.id, section: "audit" }}
            search={{ agent: agent.id }}
          >
            {t("rightHand.settings.audit", g)}
          </Link>
        </CardFooter>
      </Card>
      {!solo && (
        <Card aria-labelledby="rh-audience">
          <CardHeader
            id="rh-audience"
            title={t("rightHand.settings.audience")}
            subtitle={t("rightHand.settings.audienceHelp", g)}
          />
          <AudienceChoice
            value={audienceOf(agent)}
            onChange={(next) => save({ audience: audiencePatch(next) })}
            ownerUserId={agent.ownerUserId}
            agentName={agent.name}
            agent={agent}
            idPrefix="rh-audience"
          />
        </Card>
      )}
      <AiChoiceDialog
        open={choosing}
        onClose={() => setChoosing(false)}
        agent={agent}
        target={{ kind: "lodi", agentId: agent.id, scope: "workspace" }}
        title={t("rightHand.settings.workspaceTitle", g)}
        note={t("rightHand.settings.workspaceOnly")}
        {...(connect && !hold
          ? {
              onAdd: () => connect.open({ account: true, agentIds: [agent.id], onBack: () => setChoosing(true) }),
            }
          : {})}
        // On a billing hold nothing changes before the plan (ADR 0162).
        disabled={!!hold}
      >
        {hold && <PlanHold hold={hold} />}
      </AiChoiceDialog>
      <Dialog
        open={looking}
        onOpenChange={setLooking}
        title={t("rightHand.settings.changeLook")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogBody>
          <span className="rh-set__face">
            <AgentAvatar name={agent.name} appearance={look} size="lg" />
          </span>
          <LookRows look={look} onChange={setLook} />
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setLooking(false)}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            loading={update.isPending}
            onClick={() => save({ appearance: look }, () => setLooking(false))}
          >
            {t("common.save")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/**
 * What the right hand does without being asked, each a row with its switch (ADR 0177): the daily card with its hour
 * for everyone, the weekly card with its day and hour for admins (the selects beside the name while the card is on),
 * then the switches of whatever else this server has built. The person's own come first. The workspace's, for who
 * configures it, say before their switch that they are for everyone.
 */
function RightHandOwn({ name }: { name: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const prefs = useTeamWeekPrefs(org.id).data;
  return (
    <section className="rh-group" aria-labelledby="rh-group-own">
      <GroupHeading id="rh-group-own" title={t("rightHand.settings.own.title", agentGrammar(name))} />
      {/* The group keeps its place while the person's choice loads: nothing below it jumps. */}
      <Card>{prefs ? <OwnRows name={name} prefs={prefs} /> : <LoadingLine width={320} />}</Card>
    </section>
  );
}

function OwnRows({ name, prefs }: { name: string; prefs: LodiPrefs }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const admin = can(org, "administrator");
  const configures = can(org, "configure");
  const set = useSetTeamWeekPrefs(org.id);
  const settings = useSettings(org.id).data;
  const setSettings = useUpdateSettings(org.id);
  const toast = useToast();
  const g = agentGrammar(name);
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  const save = (patch: LodiPrefsPatch) => set.mutate(patch, { onError: failed });
  const shows = (s: LodiSwitch) => prefs.switches.includes(s);
  // One of the two cards: its row's switch stops and starts it, and while it is on its day and hour stand beside its
  // name. A group by the card's name: the two rows hold the same selects, told apart by it when read aloud.
  const card = (period: TeamWeekPeriod, id: string, label: string, hint: string) => {
    const on = teamWeekOn(prefs, period, admin);
    return (
      <SettingRow
        id={id}
        title={label}
        hint={hint}
        value={
          on && (
            // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a settings row, not a fieldset
            <span className="rh-set__week" role="group" aria-label={label}>
              <TeamWeekSchedule
                period={period}
                prefs={prefs}
                admin={admin}
                locale={i18n.language}
                stop={false}
                busy={set.isPending}
                onChange={save}
              />
            </span>
          )
        }
      >
        <Switch
          aria-label={label}
          checked={on}
          disabled={set.isPending}
          onCheckedChange={(next) => save(period === "week" ? { weekOff: !next } : { dayOff: !next })}
        />
      </SettingRow>
    );
  };
  const mine = (id: "digest" | "reminders", off: "digestOff" | "remindOff") =>
    shows(id) && (
      <SettingRow
        id={`rh-own-${id}`}
        title={t(`rightHand.settings.own.${id}`)}
        hint={t(`rightHand.settings.own.${id}Help`, g)}
      >
        <Switch
          aria-label={t(`rightHand.settings.own.${id}`)}
          checked={!prefs[off]}
          disabled={set.isPending}
          onCheckedChange={(on) => save({ [off]: !on })}
        />
      </SettingRow>
    );
  const everyones = (id: "teamWatch" | "welcomePeople", words: "teamWatch" | "welcome") =>
    configures &&
    settings &&
    shows(id) && (
      <SettingRow
        id={`rh-own-${id}`}
        title={t(`rightHand.settings.own.${words}`)}
        hint={t(`rightHand.settings.own.${words}Help`, g)}
        value={t("rightHand.settings.groupWorkspace")}
      >
        <Switch
          aria-label={t(`rightHand.settings.own.${words}`)}
          checked={settings[id] !== false}
          disabled={setSettings.isPending}
          onCheckedChange={(on) => setSettings.mutate({ [id]: on }, { onError: failed })}
        />
      </SettingRow>
    );
  return (
    <SettingRows>
      {card("day", "rh-day", t("teamWeek.settings.dayLabel"), t("teamWeek.settings.dayHelp", g))}
      {admin && card("week", "rh-team-week", t("teamWeek.settings.label"), t("teamWeek.settings.help", g))}
      {mine("digest", "digestOff")}
      {mine("reminders", "remindOff")}
      {everyones("teamWatch", "teamWatch")}
      {everyones("welcomePeople", "welcome")}
    </SettingRows>
  );
}
