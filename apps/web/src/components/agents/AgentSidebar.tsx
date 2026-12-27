import type { Agent, Routine } from "@agenteschat/client";
import {
  agentStateIn,
  browserSiteUrl,
  useAgentDetail,
  useBrowserHandoffMutations,
  useDesktopPicture,
  useRoutines,
  useUsage,
} from "@agenteschat/client";
import {
  type EntryState,
  entryButton,
  entryKind,
  entryLine,
  entryState,
  surfaceOf,
} from "@agenteschat/client/lib/agent-computer";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent, seesDetails } from "@agenteschat/client/lib/audience";
import { computerName, WORKSPACE_COMPUTER_KIND } from "@agenteschat/client/lib/computer";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { formatPercent, formatUsd, relativeTime } from "@agenteschat/client/lib/format";
import { usageShown } from "@agenteschat/client/lib/plan-usage";
import { agentFaceWord, agentStatusShort, isOutOfOffice } from "@agenteschat/client/lib/presence";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { hasFired } from "@agenteschat/client/lib/routine-view";
import { siteHost } from "@agenteschat/client/lib/secret-requests";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { Button, ComputerPortrait, type ComputerShape, codeAndBold, cx, Meter, Switch } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InCallLine, useInCallLine } from "@/calls/presence";
import { AgentAvatar } from "@/components/AgentAvatar";
import { usd } from "@/components/AgentFields";
import { stepText } from "@/components/browser/BrowserCard";
import { ChannelThreadsSection, useThreadSideRead } from "@/components/ChannelSideSections";
import { useAgentComputer } from "@/components/computer/facts";
import { useOpenComputer } from "@/components/computer/open";
import { OpensAgent } from "@/components/OpensAgent";
import { useOrg } from "@/components/org-context";
import { StatusLine } from "@/components/Presence";
import { useRightHandNoComputer } from "@/components/RightHandSettings";
import { RecentFiles, SideSection as Section, SideHead, useRecentFiles } from "@/components/SideColumn";
import { SidePanel } from "@/components/SidePanel";
import { AgentCover, ComputerSky, colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";
import { useNow } from "@/hooks/useNow";
import { agentLine, useAgentPresence } from "@/hooks/usePresence";
import { useWindowActive } from "@/hooks/useWindowActive";
import { isOneColour } from "@/lib/one-colour";
import { useToast } from "@/lib/toast";
import { isDoneOnce, routineTitle, useRoutineControls, useWhen } from "@/pages/RoutinesPage";
import { useStreams } from "@/realtime/context";
import "./agent-sidebar.css";

/** While the sidebar shows, whether its screen started or stopped is asked again this often. */
const STATUS_POLL_MS = 30_000;
const ROWS = 3;

/**
 * The right side of a DM with an agent, where a channel's members sit: who it is (its face and name on its sky, as its
 * page opens), computer, open threads, routines, recent files and the month's usage, in one scroll.
 * The DM header holds the model picker, including the right hand's personal choice. Without access to details
 * (`seesDetails`), the viewer sees only who it is, the conversation's threads and files. `floating`: it floats over the chat.
 * `onClose`: its header's ×. `channelId`: the DM's conversation, whose files it lists.
 */
export function AgentSidebar({
  agent,
  channelId,
  floating = false,
  onClose,
}: { agent: Agent; channelId: string } & (
  | { floating?: false; onClose?: (() => void) | undefined }
  | { floating: true; onClose: () => void }
)) {
  const { t } = useTranslation();
  const details = seesDetails(agent);
  const files = useRecentFiles(channelId);
  const threads = useThreadSideRead(channelId, "dm");
  const body = (
    <ErrorBoundary resetKey={agent} fallback={() => null}>
      <AgentHead agent={agent} />
      <Sections agent={agent} conversationPending={files.pending || threads.pending}>
        {details && <ComputerSection agent={agent} />}
        <ChannelThreadsSection channelId={channelId} read={threads} onOpen={floating ? onClose : undefined} />
        {details && <RoutinesSection agent={agent} />}
        <RecentFiles channelId={channelId} files={files} alone={!details && !threads.threads.length} />
        {details && !isRightHand(agent) && <UsageSection agent={agent} />}
      </Sections>
    </ErrorBoundary>
  );
  if (!floating || !onClose) {
    return (
      <aside className="members-side dm-side" aria-label={t("agentSide.label")}>
        <SideHead onClose={onClose} />
        <div className="side-col__scroll">{body}</div>
      </aside>
    );
  }
  return <FloatingSide onClose={onClose}>{body}</FloatingSide>;
}

/**
 * Who the agent is, at the column's top, as its page's head says it in small: its sky, its face on the sky's foot (its
 * aura while it works, else its badge), its name and one line under it. A press on the face opens its page beside the
 * conversation.
 */
function AgentHead({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const shown = useAgentPresence(agent.id);
  const busy = useStreams((s) => agentStateIn(s, agent.id) !== "idle");
  const working = busy || shown?.presence === "working";
  const face = useRef<HTMLSpanElement>(null);
  // The right hand's one role name, as the sidebar and its DM's header say it.
  const role = isRightHand(agent) ? t("rightHand.labelCapitalized") : agent.role || `@${agent.handle}`;
  // Under the name, as in the members column: its own line (a status, a wait on its plan) cut to one, whole on hover,
  // else its role.
  const line = shown?.line ? agentStatusShort(t, shown.line, i18n.language) : null;
  const inCall = useInCallLine("agent", agent.id);
  return (
    <header className="dm-side__head">
      <div className="agp-cover dm-side__sky">
        <AgentCover color={colorOf(agent)} busy={busy} clear={() => [face.current]} />
      </div>
      <div className="dm-side__who">
        <span className="dm-side__portrait" ref={face}>
          <OpensAgent agentId={agent.id}>
            <AgentAvatar
              agentId={agent.id}
              name={agent.name}
              size="lg"
              running={working}
              presence={working ? null : (shown?.presence ?? null)}
              presenceLabel={shown ? agentFaceWord(t, shown.presence) : undefined}
              asleep={isOutOfOffice(shown?.line)}
            />
          </OpensAgent>
        </span>
        <div
          className="dm-side__ident"
          title={line ? agentLine(t, shown?.line ?? null, i18n.language)?.text : undefined}
        >
          <h3 className="dm-side__name">{agent.name}</h3>
          {inCall ? (
            <InCallLine text={inCall} className="dm-side__role" />
          ) : line ? (
            <StatusLine {...line} className="dm-side__role" />
          ) : (
            <p className="dm-side__role">{role}</p>
          )}
        </div>
      </div>
    </header>
  );
}

/**
 * Its computer, routines, files and usage: they show together, once each has what it draws (or failed to get it), so
 * none pushes the next down when its data comes (laid out but unseen until then).
 */
function Sections({
  agent,
  conversationPending,
  children,
}: {
  agent: Agent;
  conversationPending: boolean;
  children: ReactNode;
}) {
  const { org } = useOrg();
  // ComputerSection already reserves its fixed-height placeholder while its remote runner RPC runs, so the faster
  // sections (routines, files, usage) never have to stay invisible waiting for `desktop?peek=1`.
  const reads = [useRoutines(org.id), useAgentDetail(org.id, agent.id), useUsage(org.id)];
  const pending = conversationPending || (seesDetails(agent) && reads.some((q) => q.isPending));
  return (
    <div className="dm-side__secs" data-pending={pending || undefined}>
      {children}
    </div>
  );
}

function FloatingSide({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  useEscClose(onClose);
  return (
    <SidePanel className="dm-side dm-side--float" label={t("agentSide.label")} onClose={onClose}>
      <SideHead onClose={onClose} />
      <div className="side-col__scroll">{children}</div>
    </SidePanel>
  );
}

/**
 * The agent's computer: always the computer itself, the last picture of it (`useDesktopPicture`, asked only while the
 * window is in use, which wakes nothing) or, with none, the computer at rest (the agent on its sky while it is away); the
 * way in as its frame's bottom edge; under it, only what is going on (what it uses and since when, who holds it, what it
 * asks). A computer in standby reads and shows as a ready one. Who may not watch it gets none of this.
 */
function ComputerSection({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const navigate = useNavigate();
  const openComputer = useOpenComputer();
  const actions = useBrowserHandoffMutations(org.id);
  const active = useWindowActive();
  const view = useAgentComputer(agent, { poll: active ? STATUS_POLL_MS : false, runs: true });
  const f = view.facts;
  const shot = useDesktopPicture(org.id, agent.id, {
    enabled: active && view.ready && !view.forbidden,
    working: Boolean(f?.working),
  });
  const nowMs = useNow(15_000);
  const none = f && entryState(f, nowMs).kind === "noComputer";
  const noneForHand = useRightHandNoComputer(isRightHand(agent) ? (none ? "no_home" : view.desktop?.reason) : null);
  if (view.forbidden) return null;
  // The right hand's computer is the workspace's own, never chosen: where there is none, why, and the way to one.
  if (noneForHand && view.ready) {
    return (
      <Section id="computer" title={t("agentComputer.button")}>
        <ComputerCover
          kind={f ? entryKind(f.edition, view.machine) : WORKSPACE_COMPUTER_KIND}
          agent={agent}
          line={noneForHand.line}
          actions={noneForHand.action}
        />
      </Section>
    );
  }
  // Its place is kept: the sections under it are faster, and would jump down when it comes.
  if (!view.ready || !f) {
    return (
      <Section id="computer" title={t("agentComputer.button")}>
        <div className="dm-side__noscreen" />
      </Section>
    );
  }
  const now = new Date(nowMs);
  const state = entryState(f, nowMs);
  // It uses neither a screen nor a browser: nothing to show, so no section saying so (its page has the details).
  if (state.kind === "noScreen" || state.kind === "noBrowser") return null;
  const surface = surfaceOf(f);
  const last = view.steps.at(-1);
  const line = entryLine(t, state, {
    edition: f.edition,
    locale: i18n.language,
    computer: computerName(t, org.name, view.machine, isPersonal(org)),
    lastSeenAt: view.machine?.lastSeenAt ?? null,
    person: (id) => dir.memberById.get(id)?.name ?? t("channel.unknownPerson"),
    step: last ? stepText(t, last, last.screen) : null,
    emailPromised: false,
    now,
  });
  // Out of focus none is asked, and the last stays.
  const picture = state.kind === "other" ? null : shot;
  const using = state.kind === "working" ? last : undefined;
  const site = using?.screen === "browser" ? browserSiteUrl(null, view.steps) : null;
  const startedAt = view.run?.startedAt;
  const since = startedAt ? relativeTime(t, i18n.language, new Date(startedAt).toISOString(), now) : null;
  const usingLine = [site && siteHost(site), since].filter(Boolean).join(" · ");
  const button = entryButton(state);
  const standby = f.machine?.standby === true && surface === "cover";
  const shows = surface === "screen" || surface === "page" || standby;
  // Only over a screen nobody holds, asks about or paused; the dialog says why in every other state. In standby the
  // screen says only that its computer is offline.
  const screen = surface === "screen" || (standby && view.desktop?.reason === "offline");
  const takes = screen && view.desktop?.canControl && (state.kind === "working" || state.kind === "available");
  const takeControl = () =>
    actions.takeover.mutate(
      { agentId: agent.id, screen: "desktop" },
      {
        onSuccess: () => openComputer(agent.id),
        onError: (err) =>
          toast.show(
            (err as { status?: number }).status === 409 ? t("browser.card.busy") : t("browser.live.actionFailed"),
            "error",
          ),
      },
    );
  const open = () => openComputer(agent.id);
  // Under the picture, quiet: what it uses, where and since when, who holds it or what it asks. Free, nothing: the
  // picture shows the computer, its screen off or on (a picture is never live, so its time isn't said either).
  const what = using
    ? t(using.screen === "browser" ? "agentSide.usingBrowser" : "agentSide.usingScreen")
    : state.kind === "available"
      ? null
      : line;
  const sub = using ? usingLine || null : null;
  const help = (className?: string) => (
    <Button size="sm" variant="primary" className={className} onClick={open}>
      {t("agentComputer.help")}
    </Button>
  );
  // On the cover: what it asks of the viewer, the way to a computer, or to the one that can't show (what to run there).
  const acts =
    button === "help"
      ? help()
      : button === "choose"
        ? !isRightHand(agent) &&
          (managesAgent(agent) || ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id))) && (
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                void navigate({
                  to: "/org/$orgId/agents/$agentId",
                  params: { orgId: org.id, agentId: agent.id },
                  search: { tab: "settings", sec: "computer" },
                })
              }
            >
              {t("agentComputer.choose")}
            </Button>
          )
        : state.kind === "unavailable" && (
            <Button size="sm" variant="primary" icon="computer" onClick={open}>
              {t("agentComputer.open")}
            </Button>
          );
  // Nothing can show: the computer's cover in small, its state and the way out on it, in the picture's place. Offline
  // with no picture kept, the frame with the agent on its sky instead, dimmed as a kept picture would be.
  if (!picture && !shows && state.kind !== "offline") {
    return (
      <Section id="computer" title={t("agentComputer.button")}>
        <ComputerCover
          kind={entryKind(f.edition, view.machine)}
          dimmed={!RESTS_DARK.has(state.kind)}
          agent={agent}
          line={what ?? line}
          actions={acts}
        />
      </Section>
    );
  }
  const watch = (
    <Button size="sm" variant="ghost" icon="eye" className="dm-side__way" onClick={open}>
      {t("browser.card.watch")}
    </Button>
  );
  // The frame's bottom edge: what it asks of the viewer, else watching and, where the viewer may, taking control.
  const away = state.kind === "offline" || state.kind === "moving";
  const ways =
    button === "help" ? (
      help("dm-side__way")
    ) : takes ? (
      <>
        {watch}
        <Button
          size="sm"
          variant="ghost"
          icon="pointer"
          className="dm-side__way"
          loading={actions.takeover.isPending}
          onClick={takeControl}
        >
          {t("desktop.takeover")}
        </Button>
      </>
    ) : (
      watch
    );
  return (
    <Section id="computer" title={t("agentComputer.button")}>
      <div className="dm-side__frame">
        {/* A press on the picture opens it as Assistir does, the way in a keyboard and a screen reader take. */}
        <button
          type="button"
          className="dm-side__screen"
          data-away={away || undefined}
          tabIndex={-1}
          aria-hidden="true"
          onClick={open}
        >
          {away && !picture ? (
            <>
              <ComputerSky color={colorOf(agent)} still />
              <span className="dm-side__face">
                <AgentAvatar agentId={agent.id} name={agent.name} size="lg" framed={false} />
              </span>
            </>
          ) : (
            <>
              <img className="dm-side__rest" src={DESKTOP_AT_REST} alt="" decoding="async" />
              {picture && <ScreenPicture data={picture.data} />}
            </>
          )}
        </button>
        <div className={cx("dm-side__ways", button === "help" && "dm-side__ways--ask")}>{ways}</div>
      </div>
      {what && (
        <p className="dm-side__using">
          <span>{what}</span>
          {sub && <span className="dm-side__sub">{sub}</span>}
        </p>
      )}
    </Section>
  );
}

/**
 * The computer at rest, under its picture: the desktops' wallpaper and dock (apps/server/runner/desktop-look.ts) at
 * their 1280 by 900, as its screen looks once it comes on.
 */
const DESKTOP_AT_REST = "/computer/desktop-rest.png";

/**
 * The picture of its screen, over the computer at rest. One of one colour (a screen that draws nothing yet, or went
 * dark) is hidden, so the computer at rest shows; each picture that comes is looked at again.
 */
function ScreenPicture({ data }: { data: string }) {
  const [blank, setBlank] = useState(false);
  return (
    <img
      className="dm-side__shot"
      src={`data:image/jpeg;base64,${data}`}
      alt=""
      decoding="async"
      data-blank={blank || undefined}
      onLoad={(e) => {
        const img = e.currentTarget;
        const check = () => setBlank(isOneColour(img));
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(check);
        else check();
      }}
    />
  );
}

/** States where its computer can show nothing: its screen drawn dark. The rest (held, paused, moving…): dimmed. */
const RESTS_DARK = new Set<EntryState["kind"]>(["offline", "unavailable", "noScreen", "noBrowser", "noComputer"]);

/**
 * In the picture's place when none can show (its computer off, away, without screens or a browser, or none): the
 * computer dialog's cover in small. Its portrait on the agent's still sky, what it is (`line`) and the way out, one
 * block on the picture's frame: never a picture alone with loose words under it.
 */
function ComputerCover({
  agent,
  kind,
  dimmed = false,
  line,
  actions,
}: {
  agent: Agent;
  kind: ComputerShape;
  dimmed?: boolean;
  line: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="dm-side__cover">
      <ComputerSky color={colorOf(agent)} still />
      <div className="dm-side__cover-in">
        <ComputerPortrait kind={kind} state={dimmed ? "paused" : "offline"} size={96} />
        <p className="dm-side__cover-text">
          <span className="dm-side__cover-line">{line}</span>
        </p>
        {actions && <div className="dm-side__acts">{actions}</div>}
      </div>
    </div>
  );
}

function RoutinesSection({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const routines = useRoutines(org.id);
  // A one-off that already fired and finished is past: it stays in Routines, under its done ones, not here.
  const mine = (routines.data ?? []).filter((r) => r.agentId === agent.id && !isDoneOnce(r));
  if (mine.length === 0) return null;
  return (
    <Section
      id="routines"
      title={t("agentPage.overview.routines")}
      count={mine.length}
      action={
        <Link to="/org/$orgId/routines" params={{ orgId: org.id }} className="side-sec__all">
          {t("agentSide.seeAll")}
        </Link>
      }
    >
      <ul className="side-rows">
        {mine.slice(0, ROWS).map((r) => (
          <RoutineLine key={r.id} routine={r} />
        ))}
      </ul>
    </Section>
  );
}

/** Its name and when it runs; its switch is the routine's own, and read-only for who may not change it. */
function RoutineLine({ routine: r }: { routine: Routine }) {
  const { t } = useTranslation();
  const when = useWhen();
  const controls = useRoutineControls(r);
  const title = routineTitle(r);
  return (
    <li className="side-row">
      <span className="side-row__text">
        <span className="side-row__title">{title}</span>
        <span className="side-row__sub">{codeAndBold(when(r))}</span>
      </span>
      {!hasFired(r) && (
        <span className="ac-captail">
          <Switch
            checked={r.active}
            disabled={!r.canManage}
            onCheckedChange={controls.setActive}
            aria-label={t("routines.activeLabel", { name: title })}
          />
        </span>
      )}
      {controls.pauseDialog}
    </li>
  );
}

/**
 * What it spent this month, on one line, where its budget shows (`usageShown`): spent of the limit for who manages it,
 * the share for anyone else. Its model and its person are in the header above.
 */
function UsageSection({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const detail = useAgentDetail(org.id, agent.id);
  const usage = useUsage(org.id);
  const used = detail.data?.budgetUsedPercent ?? 0;
  if (!detail.data || !usageShown(agent.brain, used).budget) return null;
  const spent = usage.data?.find((u) => u.agentId === agent.id)?.costUsd;
  const limit = detail.data.monthlyBudgetUsd ?? detail.data.defaultBudgetUsd;
  const value =
    managesAgent(agent) && spent !== undefined && limit !== undefined
      ? t("agentSide.spentOf", { spent: formatUsd(i18n.language, spent), limit: usd(t, i18n.language, limit) })
      : formatPercent(i18n.language, used);
  return (
    <Section id="usage" title={t("agentSide.usage")} action={<span className="side-sec__value ac-num">{value}</span>}>
      <Meter value={used} max={100} label={t("agentSide.usage")} />
    </Section>
  );
}
