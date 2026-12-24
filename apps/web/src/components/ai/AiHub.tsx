import type {
  AccountAudience,
  AccountAudienceMode,
  AccountOrderGroup,
  AccountPermissions,
  AiHub,
  AiHubAccount,
  PlanAccountUsage,
  PlanUsage,
} from "@agenteschat/client";
import {
  useAccountOrder,
  useAiAccounts,
  useAiHub,
  useAiStatus,
  useApi,
  useMe,
  usePlanUsage,
  useRoles,
  useSetAccountPermissions,
  useSetKeyFallback,
  useSetPlanCredits,
} from "@agenteschat/client";
import {
  newestUsage,
  offersSignInAgain,
  orderAccounts,
  orderPlaces,
  removableLogins,
} from "@agenteschat/client/lib/ai-accounts";
import { accountFacts, accountShortName } from "@agenteschat/client/lib/ai-choice";
import {
  accountAgentIds,
  hubBlocks,
  hubHasAi,
  hubNotes,
  idleAgents,
  leadLogin,
  usesButton,
} from "@agenteschat/client/lib/ai-hub";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName, formatTokensShort, formatUsd, joinNames } from "@agenteschat/client/lib/format";
import {
  accountName,
  accountShares,
  accountWhose,
  groupUsageAccounts,
  notSharedText,
  noWindowsText,
  planMeterText,
  shareCells,
} from "@agenteschat/client/lib/plan-usage";
import { planName, planOf } from "@agenteschat/client/lib/plans";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import { type AiSource, whoName } from "@agenteschat/client/lib/who-uses";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  AvatarStack,
  agentGradient,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Dialog,
  DialogFooter,
  DialogSearchList,
  EmptyState,
  Icon,
  InfoHint,
  List,
  Locked,
  Meter,
  OptionList,
  PLAN_ALMOST,
  PlanMeter,
  ProviderLogo,
  planLine,
  Section,
  SettingNote,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { PlanHold, usePlanHold } from "@/components/ai/plan-hold";
import { useConnectAi, useMayConnectAi } from "@/components/connect-ai-context";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { PlanModels } from "@/components/PlanModels";
import { AgentShares, HandoffNudge, KindShares, RemoveGrokLogins } from "@/components/PlanUsage";
import { SettingsHeadActions } from "@/components/SettingsHead";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { splitUsage } from "@/lib/plan-usage";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import { AgentsAiDialog } from "../team/AgentsBulk";
import { useOrderMoves } from "./AccountOrder";
import { AccountMenu, AccountNotes } from "./AiAccounts";
import { useWhoList, WhoList } from "./WhoUses";
import "@/components/plan-usage.css";
import "./ai-hub.css";

/*
 * Configurações › IA e uso › Contas: one list of everything the agents think with. An account is one quiet line (its
 * maker's mark, its name, its plan and whose it is, its state) that opens it: its limits and its three permissions
 * (Gerenciar, Usar em agentes, Atender todos), with its actions behind ⋯; the button at its end says who uses it and
 * opens "Quem usa?". "Adicionar IA" adds a plan or a key and asks the same.
 */

/** The state at a line's end: on hold by its provider, signed out, only its owner's, else its window closest to the limit. */
function AccountState({ a, meter }: { a: AiHubAccount; meter: boolean }) {
  const { t, i18n } = useTranslation();
  if (a.status === "active" && a.hold)
    return (
      <span className="aa-state" data-level="limited">
        {t("aiAccounts.held.state")}
      </span>
    );
  if (a.status !== "active")
    return (
      <span className="aa-state" data-level="almost">
        {t("aiAccounts.useReason.signed_out")}
      </span>
    );
  if (!a.rights.canUse && a.rights.useReason)
    return (
      <span className="aa-state">
        {t(`aiAccounts.useReason.${a.rights.useReason}`, { owner: firstName(a.ownerName ?? "") })}
      </span>
    );
  const text = planMeterText(t, i18n.language);
  const line = a.usage ? planLine(a.usage, text) : null;
  if (!line) return null;
  const limited = line.state === "limited";
  if (!line.top || !meter)
    return line.top || limited ? (
      <span className="aa-state" data-level={line.top ? line.level : "limited"}>
        {limited ? line.alert : line.top ? `${text.short(line.top)} ${line.top.used}%` : ""}
      </span>
    ) : null;
  return (
    <span className="ac-planmeter ac-planmeter--compact plan-row__meter" data-level={line.level} title={line.title}>
      <span className="ac-planmeter__line">{limited ? line.alert : `${text.short(line.top)} ${line.top.used}%`}</span>
      <Meter value={line.top.used} max={100} label={text.window(line.top)} marks={[PLAN_ALMOST]} />
    </span>
  );
}

/** A computer's own sign-in's state at its line's end: signed out, else its window closest to the limit. */
function UsageState({ usage, signedOut }: { usage: PlanUsage | null; signedOut: boolean }) {
  const { t, i18n } = useTranslation();
  if (signedOut)
    return (
      <span className="aa-state" data-level="almost">
        {t("aiAccounts.useReason.signed_out")}
      </span>
    );
  const text = planMeterText(t, i18n.language);
  const line = usage ? planLine(usage, text) : null;
  if (!line?.top) return null;
  const limited = line.state === "limited";
  return (
    <span className="ac-planmeter ac-planmeter--compact plan-row__meter" data-level={line.level} title={line.title}>
      <span className="ac-planmeter__line">{limited ? line.alert : `${text.short(line.top)} ${line.top.used}%`}</span>
      <Meter value={line.top.used} max={100} label={text.window(line.top)} marks={[PLAN_ALMOST]} />
    </span>
  );
}

/** At most this many faces on an account's Agentes row, and on its button in the list. */
const AGENT_FACES = 4;
const USES_FACES = 3;

/**
 * "Adicionar IA" on the page's header, drawn by the section outside its tabs: on every tab of IA e uso, so moving
 * between tabs moves nothing. None while there is no AI yet: the empty state is the way in.
 */
export function AiAccountsActions() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { hub } = useAiHub(org.id);
  const connectAi = useConnectAi();
  const mayConnect = useMayConnectAi();
  const hold = usePlanHold();
  const planUsage = usePlanUsage(org.id);
  if (!hub || !connectAi || !mayConnect || hold) return null;
  // A computer's own sign-in counts too, as the accounts' list shows it.
  const own = (planUsage.data?.accounts ?? []).some((u) => u.accountId === null);
  if (hub.accounts.length === 0 && hub.keys.length === 0 && !own) return null;
  return (
    <SettingsHeadActions>
      <Button variant="primary" icon="plus" onClick={() => connectAi.open({ account: true })}>
        {t("aiFlow.title")}
      </Button>
    </SettingsHeadActions>
  );
}

/**
 * Who uses an AI, at its row's end: the faces and how many, or "Usar". It opens "Quem usa?" on it. `usable` false: it
 * can take no agent now (signed out, only its owner's), so with nobody on it there is nothing to open.
 */
export function UsesButton({
  source,
  name,
  agentIds,
  usable = true,
}: {
  source: AiSource;
  name: string;
  agentIds: readonly string[];
  usable?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const connectAi = useConnectAi();
  const button = usesButton(t, { name, count: agentIds.length, usable });
  if (!connectAi || !button) return null;
  return (
    <Button
      size="sm"
      className="ai-uses"
      aria-haspopup="dialog"
      aria-label={button.said}
      onClick={() => connectAi.open({ who: source })}
    >
      {agentIds.length > 0 && (
        <AvatarStack className="ai-uses__faces">
          {agentIds.slice(0, USES_FACES).map((id) => (
            <AgentAvatar key={id} agentId={id} name={dir.agentById.get(id)?.name ?? ""} size="xs" />
          ))}
        </AvatarStack>
      )}
      {button.label}
    </Button>
  );
}

/** The agents with no AI, and the way to give them one: an AI already here, else the first one. */
function IdleRow({ hub }: { hub: AiHub }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const connectAi = useConnectAi();
  const [picking, setPicking] = useState(false);
  const { idle, asked } = idleAgents(dir.agents, status.data, me.user.id);
  if (idle.length === 0 || !connectAi) return null;
  const names = joinNames(
    idle.map((x) => x.name),
    t,
  );
  const choose = () =>
    hubHasAi(hub) ? setPicking(true) : connectAi.open({ account: true, agentIds: idle.map((x) => x.id) });
  return (
    <AiRow
      mark={
        <span className="ac-brand ac-brand--sm ac-brand--mono" aria-hidden="true">
          <Icon name="plug" size={16} />
        </span>
      }
      title={t("aiFlow.none")}
      sub={names}
    >
      <Button size="sm" className="ai-uses" onClick={choose}>
        {t("aiFlow.choose")}
      </Button>
      {picking && (
        <AgentsAiDialog
          picked={asked}
          names={joinNames(
            asked.map((x) => x.name),
            t,
          )}
          onClose={() => setPicking(false)}
          onReopen={() => setPicking(true)}
        />
      )}
    </AiRow>
  );
}

/**
 * What needs a press on an account its agents use: signed out, the way back in (the viewer's own); at its limit, its
 * agents moved to the one of the viewer's with the most room.
 */
function HubNotes({ blocks }: { blocks: AiHubAccount[][] }) {
  const { t, i18n } = useTranslation();
  const connectAi = useConnectAi();
  const { out, full } = hubNotes(blocks);
  if (!out && !full) return null;
  const free = full?.free;
  return (
    <div className="ai-notes">
      {out && (
        <SettingNote
          icon="alert"
          action={
            connectAi && (
              <Button size="sm" onClick={() => connectAi.open({ again: out.id })}>
                {t(planOf(out.provider) ? "aiAccounts.page.newKey" : "aiAccounts.page.signInAgain")}
              </Button>
            )
          }
        >
          <b>{whoName(t, { account: out }).inline}</b> {t("aiAccounts.useReason.signed_out")}
        </SettingNote>
      )}
      {full && (
        <SettingNote
          icon="alert"
          action={
            free &&
            connectAi && (
              <Button size="sm" onClick={() => connectAi.open({ who: { account: free.id }, agentIds: full.agentIds })}>
                {t("aiFlow.pass", { count: full.agentIds.length, name: whoName(t, { account: free }).inline })}
              </Button>
            )
          }
        >
          <b>{whoName(t, { account: full.account }).inline}</b>{" "}
          {planLine(full.usage, planMeterText(t, i18n.language))?.alert}
        </SettingNote>
      )}
    </div>
  );
}

/**
 * One AI on the list: its maker's mark, its name, its plan and whose it is, its state, then who uses it. On a phone the
 * name has the whole line, its state and its button share the last one. The name opens the row's detail and answers for
 * the whole row, its state too (its label, over the press so its tip still opens), its buttons on top.
 */
export function AiRow({
  mark,
  off = false,
  title,
  sub,
  state,
  onOpen,
  children,
}: {
  /** Its maker (a logo), or a mark of its own. */
  mark: ReactNode;
  off?: boolean;
  title: string;
  /** Its facts, a dot between them (never the first thing on a line). */
  sub?: string;
  state?: ReactNode;
  /** Its detail (an account's limits, use and permissions). */
  onOpen?: () => void;
  /** Its buttons, at the row's end. */
  children?: ReactNode;
}) {
  const id = useId();
  const name = softBreaks(title, "@.");
  return (
    <div className="ac-list__row ai-row ai-row--ai">
      <span className="ai-row__mark">
        {typeof mark === "string" ? <ProviderLogo id={mark} size="sm" off={off} /> : mark}
      </span>
      <span className="ai-row__text" id={`${id}-words`}>
        <b>
          {onOpen ? (
            <button
              type="button"
              id={id}
              className="ai-row__open"
              aria-haspopup="dialog"
              aria-labelledby={`${id}-words ${id}-state`}
              onClick={onOpen}
            >
              {name}
            </button>
          ) : (
            name
          )}
        </b>
        {sub && <span className="small muted">{sub.replaceAll(" · ", "\u00a0· ")}</span>}
      </span>
      {state &&
        (onOpen ? (
          <label htmlFor={id} className="ai-row__state" id={`${id}-state`}>
            {state}
          </label>
        ) : (
          <span className="ai-row__state">{state}</span>
        ))}
      {children && <span className="ai-row__end ac-acts">{children}</span>}
    </div>
  );
}

/**
 * IA e uso › Contas: every AI the agents think with in one list, the viewer's accounts first, then the team's, the
 * computers' own sign-ins and the API keys (`keys`, drawn by Settings), each with who uses it; the agents with none;
 * then what happens at a limit. An account signed out or at its limit says so on top, with the one press that fixes it.
 */
export function AiAccountsTab({ keys, notes }: { keys?: ReactNode; notes?: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const me = useMe();
  const { hub, loading, error, refetch } = useAiHub(org.id);
  const ai = useAiAccounts(org.id);
  const look = useRightHandLook();
  const connectAi = useConnectAi();
  const mayConnect = useMayConnectAi();
  const hold = usePlanHold();
  const planUsage = usePlanUsage(org.id);
  const [open, setOpen] = useState<string | null>(null);
  const [ownOpen, setOwnOpen] = useState<string | null>(null);
  // Looking at the plans: their usage is looked up again (it comes back as `machine.updated`).
  useEffect(() => {
    void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
  }, [api, org.id]);
  if (loading)
    return (
      <Card>
        <LoadingList count={3} avatar={false} trailing />
      </Card>
    );
  if (!hub)
    return (
      <Card>
        <ErrorState error={error} onRetry={() => void refetch()} />
      </Card>
    );
  const blocks = hubBlocks(hub.accounts, me.data?.user.id ?? "");
  const grokLogins = removableLogins(ai.data?.accounts ?? [], "grok");
  const shown = blocks.find((b) => b.some((l) => l.id === open));
  // A computer's own sign-in ("Conta deste computador") is no account of the hub's: a line of its own, its use alone.
  const own = (planUsage.data?.accounts ?? []).filter((u) => u.accountId === null);
  const ownShown = own.find((u) => u.key === ownOpen);
  // No AI at all: the empty state is the way in. With one here, a key too, it is the header's button, never both.
  const nothing = blocks.length === 0 && own.length === 0 && hub.keys.length === 0;
  const row = (logins: AiHubAccount[]) => {
    const a = leadLogin(logins);
    const name = whoName(t, { account: a });
    return (
      <AiRow
        key={a.id}
        mark={a.provider ?? a.kind}
        off={a.status !== "active"}
        title={name.title}
        sub={accountFacts(t, a)}
        state={<AccountState a={{ ...a, usage: newestUsage(logins) }} meter />}
        onOpen={() => setOpen(a.id)}
      >
        <UsesButton
          source={{ account: a.id }}
          name={name.inline}
          agentIds={accountAgentIds(logins)}
          usable={a.status === "active" && !a.hold && a.rights.canUse}
        />
      </AiRow>
    );
  };
  const ownRow = (u: PlanAccountUsage) => (
    <AiRow
      key={u.key}
      mark={u.provider ?? u.kind}
      off={u.signedOut}
      title={accountName(t, u)}
      sub={[u.plan ? planName(u.plan) : null, u.mine ? null : accountWhose(t, u)].filter(Boolean).join(" · ")}
      state={<UsageState usage={u.usage} signedOut={u.signedOut} />}
      onOpen={() => setOwnOpen(u.key)}
    >
      <UsesButton
        source={{ own: { machineId: u.machineId, kind: u.kind } }}
        name={whoName(t, { own: u }).inline}
        agentIds={u.agents.filter((a) => a.now).map((a) => a.agentId)}
        usable={!u.signedOut}
      />
    </AiRow>
  );
  return (
    <section className="ac-groups" aria-label={t("aiHub.accounts")}>
      {hold && <PlanHold hold={hold} />}
      <HubNotes blocks={blocks} />
      {nothing && !hold && (
        <EmptyState
          size="panel"
          agent={look}
          title={t("aiAccounts.page.emptyTitle")}
          actions={
            connectAi &&
            mayConnect && (
              <Button variant="primary" icon="plus" onClick={() => connectAi.open({ account: true })}>
                {t("aiFlow.title")}
              </Button>
            )
          }
        >
          {t(mayConnect ? "usageViews.accounts.empty" : "aiAccounts.page.emptyViewer")}
        </EmptyState>
      )}
      {!nothing && (
        <List className="ai-rows">
          {blocks.map(row)}
          {own.map(ownRow)}
          {keys}
          <IdleRow hub={hub} />
        </List>
      )}
      {notes}
      {/* One Grok login per agent is what connecting the same account for every agent left behind: the batch removal
          takes them all at once, and only ever the viewer's own. */}
      {grokLogins.length > 1 && <RemoveGrokLogins logins={grokLogins} />}
      {blocks.length > 0 && <AtTheLimit hub={hub} />}
      {shown && <AccountDialog logins={shown} onClose={() => setOpen(null)} />}
      {ownShown && (
        <OwnSignInDialog used={ownShown} money={planUsage.data?.money ?? false} onClose={() => setOwnOpen(null)} />
      )}
    </section>
  );
}

/** "Quando uma conta chega no limite": the order its agents follow, and whether they may go on with the API key. */
function AtTheLimit({ hub }: { hub: AiHub }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const fallback = useSetKeyFallback(org.id);
  const [ordering, setOrdering] = useState(false);
  const label = t("aiHub.order.fallback");
  return (
    <Card aria-labelledby="ai-limit">
      <CardHeader id="ai-limit" title={t("aiFlow.limit.title")} />
      <SettingRows>
        {hub.order.length > 0 && (
          <SettingRow title={t("aiFlow.limit.next")} value={t("aiHub.order.title")} onOpen={() => setOrdering(true)} />
        )}
        <SettingRow
          title={label}
          hint={{ name: t("common.about", { label }), text: t("aiHub.order.fallbackHint") }}
          htmlFor="aa-fallback"
        >
          <Switch
            id="aa-fallback"
            checked={hub.keyFallback}
            disabled={!hub.canConfigure || fallback.isPending}
            onCheckedChange={(on) => fallback.mutate(on, { onError: (e) => toast.show(errorText(t, e), "error") })}
          />
        </SettingRow>
      </SettingRows>
      {ordering && <OrderDialog hub={hub} onClose={() => setOrdering(false)} />}
    </Card>
  );
}

/** An account's use in one place (the computer's own sign-in): its limits, then what used them. */
function AccountUse({
  used,
  usage,
  provider,
  money,
}: {
  /** The usage views' row of the account: its agents' parts. */
  used: PlanAccountUsage | undefined;
  /** Its newest windows, where the usage views have none. */
  usage: PlanUsage | null;
  provider: string | null;
  money: boolean;
}) {
  return (
    <>
      <AccountLimits used={used} usage={usage} provider={provider} />
      {used && <AccountUseDetail used={used} money={money} />}
    </>
  );
}

/** The computer's own sign-in ("Conta deste computador"): its use alone, since it has no permissions of its own. */
function OwnSignInDialog({ used, money, onClose }: { used: PlanAccountUsage; money: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={accountName(t, used)}
      subtitle={[used.plan ? planName(used.plan) : null, accountWhose(t, used)].filter(Boolean).join(" · ")}
      leading={<ProviderLogo id={used.provider ?? used.kind} size="sm" off={used.signedOut} />}
      closeLabel={t("common.close")}
      size="sm"
      className="aa-detail"
    >
      <div className="ac-dialog__body">
        <Section
          title={t("aiHub.detail.limits")}
          info={{ name: t("common.about", { label: t("aiHub.detail.limits") }), text: t("usageViews.estimate") }}
        >
          {used.usage ? (
            <AccountUse used={used} usage={null} provider={used.provider} money={money} />
          ) : (
            <p className="plan-empty">{noWindowsText(t, used)}</p>
          )}
        </Section>
        {used.kind === "codex" && !used.provider && (
          <SettingRows dialog>
            <CreditsRow target={{ machineId: used.machineId }} on={used.usage?.creditsOn === true} mine={used.mine} />
          </SettingRows>
        )}
      </div>
    </Dialog>
  );
}

type Permission = keyof AccountPermissions;
const MODES: readonly AccountAudienceMode[] = ["owner", "admins", "roles", "people", "everyone"];
const PERMISSIONS: readonly Permission[] = ["manage", "use", "reply"];
/** The detail's pages: its rows open each one in the same dialog, ‹ and Esc going back. */
type Page = "main" | "agents" | "usage" | Permission;

/**
 * An account opened, as a channel's settings (ADR 0059, addendum 2026-12-08): its limits, then a row each for its
 * agents, its use and its three permissions, each opening its page; its actions behind ⋯.
 */
function AccountDialog({ logins, onClose }: { logins: readonly AiHubAccount[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const roles = useRoles(org.id);
  const save = useSetAccountPermissions(org.id);
  const [page, setPage] = useState<Page>("main");
  const [picking, setPicking] = useState<{ which: Permission; mode: "roles" | "people" } | null>(null);
  const a = leadLogin(logins);
  const owner = a.mine ? null : firstName(a.ownerName ?? "");
  const roleName = (id: string) => roles.data?.roles.find((r) => r.id === id)?.name ?? "";
  const modeLabel = (which: Permission, mode: AccountAudienceMode) => {
    if (which === "reply" && mode === "owner") return t("aiHub.modes.replyOwner");
    if (mode === "owner") return owner ? t("aiHub.modes.ownerOf", { name: owner }) : t("aiHub.modes.owner");
    if (mode === "admins") return owner ? t("aiHub.modes.adminsOf", { name: owner }) : t("aiHub.modes.admins");
    return t(`aiHub.modes.${mode}`);
  };
  const namesOf = (p: AccountAudience) =>
    p.mode === "roles" && p.roleIds.length
      ? joinNames(p.roleIds.map(roleName).filter(Boolean), t)
      : p.mode === "people" && p.userIds.length
        ? joinNames(
            p.userIds.map((id) => firstName(dir.memberById.get(id)?.name ?? "")),
            t,
          )
        : null;
  const valueLabel = (which: Permission, p: AccountAudience) => namesOf(p) ?? modeLabel(which, p.mode);
  const set = (which: Permission, next: AccountAudience) =>
    save.mutate(
      { accountId: a.id, permissions: { [which]: next } },
      {
        onSuccess: () => toast.show(t("aiHub.detail.saved")),
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );
  const choose = (which: Permission, mode: AccountAudienceMode) => {
    if (mode === "roles" || mode === "people") return setPicking({ which, mode });
    if (mode === a.permissions[which].mode) return;
    set(which, { mode, userIds: [], roleIds: [] });
  };
  const claude = a.kind === "claude_code" && !a.provider;
  const may: Record<Permission, boolean> = {
    manage: a.rights.canSetManage,
    use: a.rights.canManage,
    reply: a.rights.canReplyAll,
  };
  const { title, inline } = whoName(t, { account: a });
  const more = t("aiHub.detail.more", { name: inline });
  const connectAi = useConnectAi();
  // Signed out, the account thinks for nobody: what it needs is the way back in, never its last limits.
  const signedOut = a.status !== "active";
  const mayAgain = a.mine && logins.some(offersSignInAgain);
  // Who used it, from the usage views: the same split the Usage tab showed, now here with its account.
  const ai = useAiAccounts(org.id);
  const planUsage = usePlanUsage(org.id);
  const used = groupUsageAccounts(
    (planUsage.data?.accounts ?? []).filter((u) => u.accountId !== null && logins.some((l) => l.id === u.accountId)),
    ai.data,
  )[0];
  const money = planUsage.data?.money ?? false;
  const agentIds = accountAgentIds(logins);
  const main = page === "main";
  const back = () => setPage("main");
  const pageTitle =
    page === "agents"
      ? t("aiHub.detail.agents")
      : page === "usage"
        ? t("aiHub.detail.usage")
        : main
          ? title
          : t(`aiHub.detail.${page}`);
  const hint = (which: Permission) =>
    [t(`aiHub.detail.${which}Hint`), claude && which !== "manage" ? t("aiHub.detail.claudeTerms") : ""]
      .filter(Boolean)
      .join(" ");
  const usage = a.usage || used?.usage;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={pageTitle}
      subtitle={main ? accountFacts(t, a, true) : title}
      description={page === "manage" || page === "use" || page === "reply" ? hint(page) : undefined}
      // A page opened from a row: its title, the account under it, the way back before them; Esc goes back too.
      leading={
        main ? (
          <ProviderLogo id={a.provider ?? a.kind} size="sm" off={signedOut} />
        ) : (
          <Button variant="ghost" size="sm" iconOnly icon="chevronLeft" aria-label={t("common.back")} onClick={back} />
        )
      }
      onEscapeKeyDown={(e) => {
        if (main) return;
        e.preventDefault();
        back();
      }}
      actions={main ? <AccountMenu logins={logins} canManage={a.rights.canManage} label={more} /> : undefined}
      closeLabel={t("common.close")}
      size="sm"
      className="aa-detail"
    >
      {page === "agents" ? (
        <AccountAgentsPage account={a} used={used} onDone={back} />
      ) : (
        <Locked when={save.isPending}>
          <div className="ac-dialog__body">
            {main && (
              <>
                <AccountNotes
                  logins={logins}
                  title={title}
                  {...(mayAgain && connectAi
                    ? {
                        signIn: (
                          <Button size="sm" variant="primary" onClick={() => connectAi.open({ again: a.id })}>
                            {t("aiAccounts.page.signInAgain")}
                          </Button>
                        ),
                      }
                    : {})}
                />
                {!signedOut &&
                  (usage ? (
                    <AccountLimits used={used} usage={a.usage} provider={a.provider} />
                  ) : (
                    <p className="plan-empty">{notSharedText(t, a) ?? t("aiHub.detail.noLimits")}</p>
                  ))}
                {/* The rows under the limits, from edge to edge of the dialog, the last on its bottom edge. */}
                <SettingRows dialog>
                  <SettingRow
                    title={t("aiHub.detail.agents")}
                    value={
                      agentIds.length > 0 ? (
                        <>
                          <AvatarStack>
                            {agentIds.slice(0, AGENT_FACES).map((id) => (
                              <AgentAvatar key={id} agentId={id} name={dir.agentById.get(id)?.name ?? ""} size="xs" />
                            ))}
                          </AvatarStack>
                          {agentIds.length}
                        </>
                      ) : (
                        t("aiHub.detail.agentsNone")
                      )
                    }
                    onOpen={() => setPage("agents")}
                  />
                  {used && used.monthTokens > 0 && (
                    <SettingRow
                      title={t("aiHub.detail.usage")}
                      value={t("usageViews.monthTokens", {
                        tokens: formatTokensShort(t, i18n.language, used.monthTokens),
                      })}
                      onOpen={() => setPage("usage")}
                    />
                  )}
                  {PERMISSIONS.map((which) => (
                    <SettingRow
                      key={which}
                      title={t(`aiHub.detail.${which}`)}
                      value={valueLabel(which, a.permissions[which])}
                      {...(may[which] ? { onOpen: () => setPage(which) } : {})}
                    />
                  ))}
                  {a.kind === "codex" && !a.provider && (
                    <CreditsRow target={{ accountId: a.id }} on={a.creditsOn === true} mine={a.mine} />
                  )}
                </SettingRows>
              </>
            )}
            {page === "usage" && used && <AccountUseDetail used={used} money={money} />}
            {(page === "manage" || page === "use" || page === "reply") && (
              <OptionList<AccountAudienceMode>
                aria-label={t(`aiHub.detail.${page}`)}
                value={a.permissions[page].mode}
                disabled={!may[page] || save.isPending}
                onValueChange={(mode) => choose(page, mode)}
                options={MODES.map((m) => {
                  const names = m === a.permissions[page].mode ? namesOf(a.permissions[page]) : null;
                  return {
                    value: m,
                    title: modeLabel(page, m),
                    ...(names ? { description: names } : {}),
                    ...(names && (m === "roles" || m === "people")
                      ? {
                          children: (
                            <Button size="sm" onClick={() => setPicking({ which: page, mode: m })}>
                              {t("aiHub.detail.pickAgain")}
                            </Button>
                          ),
                        }
                      : {}),
                  };
                })}
              />
            )}
          </div>
        </Locked>
      )}
      {picking && (
        <PickDialog
          mode={picking.mode}
          ownerId={a.ownerId}
          start={a.permissions[picking.which].mode === picking.mode ? a.permissions[picking.which] : null}
          title={t(`aiHub.detail.${picking.which}`)}
          onClose={() => setPicking(null)}
          onSave={(ids) => {
            set(picking.which, {
              mode: picking.mode,
              userIds: picking.mode === "people" ? ids : [],
              roleIds: picking.mode === "roles" ? ids : [],
            });
            setPicking(null);
          }}
        />
      )}
    </Dialog>
  );
}

/**
 * "Usar créditos do ChatGPT" (ADR 0118, addendum 2026-12-09): past its Codex limit a ChatGPT plan's agents go on into
 * its credits, which Automatic Reload may charge to a card, so it is off until the person who connected it turns it on.
 */
function CreditsRow({
  target,
  on,
  mine,
}: {
  target: { accountId: string } | { machineId: string };
  on: boolean;
  mine: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const save = useSetPlanCredits(org.id);
  // What it saved shows at once: the own sign-in's comes back only with the usage views' refetch.
  const [saved, setSaved] = useState(on);
  useEffect(() => setSaved(on), [on]);
  const label = t("aiHub.credits.label");
  const hint = mine
    ? t("aiHub.credits.hint")
    : t("common.joinSentences", { a: t("aiHub.credits.hint"), b: t("aiHub.credits.ownerOnly") });
  return (
    <SettingRow title={label} hint={{ name: t("common.about", { label }), text: hint }}>
      <Switch
        checked={save.isPending ? save.variables.on : saved}
        disabled={!mine || save.isPending}
        onCheckedChange={(next) =>
          save.mutate(
            { target, on: next },
            { onSuccess: (r) => setSaved(r.on), onError: (e) => toast.show(errorText(t, e), "error") },
          )
        }
      />
    </SettingRow>
  );
}

/** The detail's top: its windows, split in each agent's color, its models at a limit of their own, near the limit why. */
function AccountLimits({
  used,
  usage,
  provider,
}: {
  used: PlanAccountUsage | undefined;
  usage: PlanUsage | null;
  provider: string | null;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const text = planMeterText(t, i18n.language);
  const shown = used?.usage ?? usage;
  const line = shown ? planLine(shown, text) : null;
  const listed = Boolean(used && accountShares(used).shown.length > 0);
  return (
    <div className="aa-limits">
      {used?.usage && listed ? (
        <PlanMeter usage={splitUsage(used.usage, (id) => agentGradient(colorOf(dir.agentById.get(id))))} text={text} />
      ) : (
        shown && <PlanMeter usage={shown} text={text} />
      )}
      <PlanModels usage={shown} provider={provider} />
      {used && line && line.state !== "ok" && <HandoffNudge account={used} />}
    </div>
  );
}

/** "Uso": its agents and its kinds of use, biggest first, then the month's tokens. */
function AccountUseDetail({ used, money }: { used: PlanAccountUsage; money: boolean }) {
  const { t, i18n } = useTranslation();
  const text = planMeterText(t, i18n.language);
  const shares = accountShares(used);
  const window = shares.window ? text.short(shares.window) : null;
  return (
    <>
      {shares.shown.length > 0 && <AgentShares shares={shares} window={window} />}
      <KindShares account={used} window={window} />
      {used.monthTokens > 0 && (
        <div className="plan-details__facts">
          {t("usageViews.monthTokens", { tokens: formatTokensShort(t, i18n.language, used.monthTokens) })}
          {money && typeof used.equivalentUsd === "number"
            ? ` · ${t("usageViews.equivalent", { amount: formatUsd(i18n.language, used.equivalentUsd) })}`
            : null}
        </div>
      )}
    </>
  );
}

/**
 * "Agentes": who uses the account (`WhoList`), the ones that do with their part of its week. Nothing changes until
 * Salvar; Desfazer in the toast puts them all back.
 */
function AccountAgentsPage({
  account: a,
  used,
  onDone,
}: {
  account: AiHubAccount;
  used: PlanAccountUsage | undefined;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const text = planMeterText(t, i18n.language);
  const who = useWhoList({ account: a.id });
  const shares = used ? accountShares(used) : null;
  const shareOf = new Map([...(shares?.shown ?? []), ...(shares?.rest ?? [])].map((r) => [r.agentId, r]));
  const window = shares?.window ?? null;
  // "35% da semana · 40,1 mi tokens": its part of the window the meter splits, and its month.
  const shareLine = (id: string) => {
    const r = shareOf.get(id);
    if (!r) return undefined;
    const cells = shareCells(t, i18n.language, window ? text.short(window) : null, r);
    const part =
      cells.share && window
        ? window.kind === "seven_day"
          ? t("aiHub.detail.shareWeek", { share: cells.share })
          : t("aiHub.detail.shareOf", { share: cells.share, window: text.short(window) })
        : null;
    // With neither, the list's own "Já usa" says it.
    return part || r.tokens > 0 ? [part, cells.tokens].filter(Boolean).join(" · ") : undefined;
  };
  return (
    <>
      <div className="ac-dialog__body">
        <WhoList who={who} uses={shareLine} />
      </div>
      <DialogFooter bar>
        <Button disabled={who.saving} onClick={onDone}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={who.loading || who.count === 0 || who.saving}
          loading={who.saving}
          onClick={() => void who.finish().then((ok) => ok && onDone())}
        >
          {who.action}
        </Button>
      </DialogFooter>
    </>
  );
}

/** "Cargos" or "Pessoas": who besides the account's owner, with a check each. */
function PickDialog({
  mode,
  ownerId,
  start,
  title,
  onClose,
  onSave,
}: {
  mode: "roles" | "people";
  ownerId: string | null;
  start: AccountAudience | null;
  title: string;
  onClose: () => void;
  onSave: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const roles = useRoles(org.id);
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    new Set(mode === "roles" ? (start?.roleIds ?? []) : (start?.userIds ?? [])),
  );
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const all =
    mode === "roles"
      ? sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r))).map((r) => ({ id: r.id, name: r.name }))
      : dir.members.filter((m) => m.userId !== ownerId).map((m) => ({ id: m.userId, name: m.name }));
  const shown = all.filter((x) => !query || x.name.toLowerCase().includes(query));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={t(mode === "roles" ? "aiHub.detail.pickRoles" : "aiHub.detail.pickPeople")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogSearchList
        query={q}
        onQueryChange={setQ}
        search={all.length > 8}
        searchLabel={t(mode === "roles" ? "aiHub.detail.searchRoles" : "aiHub.detail.searchPeople")}
        searchPlaceholder={t(mode === "roles" ? "aiHub.detail.searchRoles" : "aiHub.detail.searchPeople")}
        listLabel={title}
        isEmpty={shown.length === 0}
        emptyText={t("aiHub.detail.nobody")}
      >
        {shown.map((x) => {
          const id = `aa-pick-${x.id}`;
          return (
            <label key={x.id} htmlFor={id} className="scope-row">
              <Checkbox id={id} checked={picked.has(x.id)} onCheckedChange={(on) => toggle(x.id, on)} />
              <span className="scope-row__text">
                <span>{x.name}</span>
              </span>
            </label>
          );
        })}
      </DialogSearchList>
      <DialogFooter bar>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={picked.size === 0} onClick={() => onSave([...picked])}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * "Ordem de uso": one box per maker and computer, its accounts numbered first to last (whoever may move one drags it
 * by its place, or presses the place for Mover para cima / para baixo), a signed-out one skipped at the end; then the
 * switch that goes on with the API key once every plan is at its limit.
 */
function OrderDialog({ hub, onClose }: { hub: AiHub; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  // The order's own view: a move updates it at once.
  const groups = useAccountOrder(org.id).data?.groups ?? hub.order;
  const several = new Set(groups.map((g) => g.machineId)).size > 1 || groups.length > 1;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("aiHub.order.title")}
      description={t("aiHub.order.sub")}
      closeLabel={t("common.close")}
      className="aa-order"
    >
      <div className="ac-dialog__body">
        {groups.map((g) => (
          <OrderGroup key={`${g.machineId}:${g.kind}`} group={g} computer={several} />
        ))}
      </div>
    </Dialog>
  );
}

/** One maker's accounts on one computer, in their order: the placed first, the skipped after. */
function OrderGroup({ group, computer }: { group: AccountOrderGroup; computer: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { place, drop } = useOrderMoves(org.id, group);
  const blocks = orderAccounts(group.accounts);
  const places = orderPlaces(group.accounts);
  // A row goes by its first login, which the grip names; moving it moves the whole account.
  const rows = [...blocks.filter((_, i) => places[i] !== null), ...blocks.filter((_, i) => places[i] === null)].map(
    (b) => b[0] as (typeof b)[number],
  );
  // Alone in its order, an account has nothing to move past: its number, no grip. With nothing placed (every account
  // skipped), no place at all: no empty column before the names.
  const alone = places.filter((n) => n !== null).length < 2;
  const unplaced = places.every((n) => n === null);
  const maker = t(`aiAccounts.connect.${group.kind}`);
  const name = computer
    ? t("aiHub.order.group", {
        maker,
        computer: computerNameOf(t, org.name, group.computer, isPersonal(org)),
      })
    : maker;
  const text = planMeterText(t, i18n.language);
  return (
    <div className="plan-order">
      <div className="plan-order__head">
        <div className="plan-order__title ac-iconline">
          <ProviderLogo id={group.kind} size="xs" />
          <span className="ac-hintline">
            <span>{name}</span>
            <InfoHint name={t("common.about", { label: name })}>{t("usageViews.order.hint")}</InfoHint>
          </span>
        </div>
      </div>
      {rows.map((a) => {
        const title = accountShortName(t, a);
        const skipped = places[blocks.findIndex((b) => b.includes(a))] === null;
        const line = a.usage ? planLine(a.usage, text) : null;
        const limited = line?.state === "limited";
        const state =
          a.status !== "active"
            ? { level: "almost", text: t("aiHub.order.signedOut") }
            : skipped
              ? { level: "", text: t("aiHub.order.skipped") }
              : limited
                ? { level: "limited", text: line?.alert ?? "" }
                : line?.top
                  ? { level: line.level, text: `${text.short(line.top)} ${line.top.used}%` }
                  : null;
        const sub = [
          a.plan ? planName(a.plan) : null,
          a.ownerName ? t("aiHub.of", { name: firstName(a.ownerName) }) : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <div key={a.id} className="plan-row plan-row--placed" data-skipped={skipped || undefined} {...drop(a.id)}>
            {unplaced ? null : alone ? (
              <span className="plan-row__place" aria-hidden={skipped || undefined}>
                {skipped ? "" : 1}
              </span>
            ) : (
              place(a.id, title)
            )}
            <div className="plan-row__head">
              <span className="plan-acct__name">
                <span className="plan-row__title" title={title}>
                  {title}
                </span>
                {sub && (
                  <span className="plan-row__facts" title={sub}>
                    <span className="plan-row__owner">{sub}</span>
                  </span>
                )}
              </span>
              {state && (
                <span className="aa-state" data-level={state.level}>
                  {state.text}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
