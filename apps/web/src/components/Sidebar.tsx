import type {
  Agent,
  ApiClient,
  Availability,
  Channel,
  DirectMessage,
  Member,
  SidebarSection as SectionKey,
  SidebarChannelSection,
  SidebarDmShow,
  SidebarItem,
} from "@agenteschat/client";
import {
  agentStateIn,
  agentWorkingIn,
  MISSIONS_WAITING_COUNT,
  runningAgents,
  useAgentGroups,
  useAgentStatuses,
  useAllInvitations,
  useArchivedChannels,
  useAuthConfig,
  useChannels,
  useDms,
  useMachineOutages,
  useMissionList,
  useNotificationCount,
  useOverview,
  usePrefetchRecent,
  useSetChatPrefs,
  useSetSidebarView,
  useSidebarItems,
  useSidebarView,
  useTasksUnread,
  useUnreadThreads,
} from "@agenteschat/client";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { WORK_TICK_MS, workForConversation, workLine } from "@agenteschat/client/lib/agent-work";
import {
  agentListTag,
  canTalk,
  dmHoldsMessages,
  hiddenAgentIds,
  listsAllAgents,
  managesAgent,
  startsDm,
} from "@agenteschat/client/lib/audience";
import {
  agentListOf,
  CHAT_AGENT_LISTS,
  type ChatAgentList,
  type ChatListStyle,
  listStyleOf,
} from "@agenteschat/client/lib/chat-look";
import { workspaceNotes } from "@agenteschat/client/lib/deletion";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime, listTime, upperFirst } from "@agenteschat/client/lib/format";
import { previewBody } from "@agenteschat/client/lib/message-body";
import { noInternetAgents, noInternetTip, waitingAgents } from "@agenteschat/client/lib/outages";
import { can, makesAgents, managesChannel } from "@agenteschat/client/lib/permissions";
import { AVAILABILITIES, agentFaceWord, isOutOfOffice, presenceOfAvailability } from "@agenteschat/client/lib/presence";
import { type DmListed, dmList } from "@agenteschat/client/lib/recent";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { SERVER_PLACE_ICON } from "@agenteschat/client/lib/server";
import { inSidebarList, offeredTools, sidebarItemOrder, sidebarPlace } from "@agenteschat/client/lib/sidebar-items";
import {
  addSection,
  favoriteKey,
  moveChannelBy,
  moveSectionBy,
  parseFavorite,
  placeInSection,
  removeSection,
  renameSection,
  SIDEBAR_SECTION_NAME_MAX,
  sectionOfChannel,
  showAgent,
  sortAgents,
  splitPinned,
} from "@agenteschat/client/lib/sidebar-view";
import { badgeCount, looksUnread } from "@agenteschat/client/lib/unread";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Avatar,
  Button,
  CountBadge,
  CountChip,
  cx,
  Icon,
  type IconName,
  Kbd,
  Menu,
  MenuGroup,
  MenuHeading,
  MenuItem,
  MenuRadioGroup,
  MenuSeparator,
  MenuSub,
  MoreMenu,
  modKey,
  OPEN_LAYER,
  Popover,
  PresenceBadge,
  Skeleton,
  SkeletonGroup,
  useScrollEdges,
} from "@agenteschat/ui";
import { addressParts } from "@agenteschat/ui/file-name";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  type DragEvent,
  Fragment,
  type HTMLAttributes,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useCallState } from "@/calls/CallProvider";
import { GuestCalls } from "@/calls/GuestCalls";
import { InCallLine, useInCallLine } from "@/calls/presence";
import { VoiceConnectionPanel } from "@/calls/VoicePanel";
import { VoiceRoster } from "@/calls/VoiceRoster";
import { useNewAgent } from "@/components/new-agent/new-agent-context";
import { useArrived } from "@/hooks/useArrived";
import { useDirectory } from "@/hooks/useDirectory";
import { useEverTrue } from "@/hooks/useEverTrue";
import { useInboxWaiting } from "@/hooks/useInboxWaiting";
import {
  agentLine,
  availabilityOf,
  personLine,
  presenceLine,
  useAgentPresence,
  usePersonPresence,
} from "@/hooks/usePresence";
import { useServerPlace } from "@/hooks/useServerPlace";
import { useSidebarFavorites } from "@/hooks/useSidebarPins";
import { useSignOut } from "@/hooks/useSignOut";
import { useUnreadTitle } from "@/hooks/useUnreadTitle";
import { useWorkspaceGroups } from "@/hooks/useWorkspaceGroups";
import { switchAccount } from "@/lib/accounts";
import { requestAgentPanel } from "@/lib/agent-panel-ask";
import { requestChannelDetails } from "@/lib/channel-details";
import type { MenuEntry } from "@/lib/context-menu";
import { desktopHasSettingsLayer, onPhoneAsk, openThisDeviceSettings, takePhoneAsk, thisMac } from "@/lib/desktop";
import { entityMenu } from "@/lib/entity-menu";
import { keysInTurn, moveStep } from "@/lib/keys";
import { lazyDialog } from "@/lib/lazy-dialog";
import { navigateAway } from "@/lib/navigate";
import { useOpenParam } from "@/lib/open-param";
import { markOpen } from "@/lib/perf";
import { prefetchChannel, prefetchDm } from "@/lib/prefetch";
import { STORAGE_KEYS, sessionStore, storage, storedStrings } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { whenSeen } from "@/lib/unseen";
import { type AddWay, addWays, type WorkspaceGroup } from "@/lib/workspaces";
import type { SettingsSection } from "@/pages/settings-sections";
import { useStreams } from "@/realtime/context";
import { AgentAvatar } from "./AgentAvatar";
import { AgentWorkLine } from "./AgentWorkLine";
import { AgoraButton } from "./Agora";
import { ArchivedChannelsDialog } from "./ArchivedChannelsDialog";
import { AppStoreLink } from "./app-store-context";
import { MenuEntries } from "./DesktopMenus";
import { useAgentMenu, useChannelMenu, usePersonMenu } from "./entity-menus";
import { GroupFace } from "./GroupFace";
import { HelpMenu } from "./Help";
import { useInviteDialog } from "./invite/InviteDialog";
import { arrivalProps, useArrivals } from "./lodi-cursor/arrivals";
import { useRowsDrawIn } from "./lodi-cursor/runner";
import { useNow } from "./missions/MissionBits";
import { COMPACT_QUERY, useMediaQuery, useNavDrawer } from "./NavDrawer";
import { NewChannelDialog } from "./NewChannelDialog";
import { useOrg } from "./org-context";
import { StatusLine } from "./Presence";
import { MyFace, OrgMark } from "./ProfilePhoto";
import { openPalette } from "./palette";
import { SidebarGrip } from "./SidebarGrip";
import { ListLines, RowLabel, RowName } from "./SidebarLines";
import { sectionName, useSectionOrder } from "./SidebarOrder";
import { SIDEBAR_TOOLS, SidebarSetupDialog, ToolList } from "./SidebarSetup";
import { SidebarUnreadHint } from "./SidebarUnreadHint";
import { MenuSky, SidebarHorizon, WorkspaceSky } from "./Sky";
import { SetStatusDialog, useSaveStatus } from "./StatusDialog";
import { closeTabletSidebar, NEW_CHANNEL_EVENT, TABLET_QUERY, useSidebarCollapsed } from "./sidebar-state";
import { useLocalServerHere } from "./ThisMac";
// Load these styles with the sidebar. Attaching them on the first click makes WebKit restyle
// the open conversation before showing Drive or Calendar. Both pages' code stays lazy.
import "./view-options.css";
import "../pages/drive.css";
import "../pages/calendar.css";

// The account's dialogs come when one first opens: every workspace page holds the sidebar, and these bring the profile
// editor (and the avatar's from it), the look of the chat and the sign-in pages.
const ProfileDialog = lazyDialog(() => import("./AccountSettings").then((m) => m.ProfileDialog));
const EmailDialog = lazyDialog(() => import("./AccountSettings").then((m) => m.EmailDialog));
const AddPasswordDialog = lazyDialog(() => import("./AddPassword").then((m) => m.AddPasswordDialog));
const DeleteAccountDialog = lazyDialog(() => import("./DeleteAccount").then((m) => m.DeleteAccountDialog));
const OpenOnPhoneDialog = lazyDialog(() => import("./OpenOnPhone").then((m) => m.OpenOnPhoneDialog));

/** Sidebar rows loading: an icon (or avatar) and a name bar, at the real row height. */
function SidebarSkeleton({ count, avatar, label }: { count: number; avatar?: boolean; label: string }) {
  return (
    <SkeletonGroup label={label}>
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders
        <span key={i} className="sidebar__item sidebar__item--skeleton">
          <Skeleton shape={avatar ? "square" : "block"} width={avatar ? 28 : 16} height={avatar ? 28 : 16} />
          <Skeleton width={[96, 72, 112][i % 3]} />
        </span>
      ))}
    </SkeletonGroup>
  );
}

/** In place of an agent's or a person's row that failed to draw (`ErrorBoundary`): the rest of the sidebar works. */
function UnshownRow() {
  const { t } = useTranslation();
  return (
    <span className="sidebar__item sidebar__item--unshown">
      <Icon name="alert" />
      <RowLabel>{t("shell.unshown")}</RowLabel>
    </span>
  );
}
export const unshownRow = () => <UnshownRow />;

/**
 * On the icon rail every channel would be the same "#": its initials instead ("eng-backend" → "Eb",
 * "general" → "Ge"), so the rail still reads which is which.
 */
export function channelInitials(name: string) {
  const words = name
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((w) => Array.from(w));
  const letters = (words.length > 1 ? [words[0]?.[0], words[1]?.[0]] : (words[0] ?? []).slice(0, 2)).join("");
  return letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase();
}

/**
 * The workspace sidebar. A team's (ADR 0260) is a tool column at its left edge (Ir para, Início, the tools in sight,
 * the app store, Mais; Agora and the collapse at its foot) and the list beside it: Inbox, Favoritos, Canais with the
 * person's own sections, Mensagens diretas with people and agents together. A personal workspace (ADR 0159) has the
 * person on top (their menu, the bell and the collapse beside it), Go to as the list's first row and no foot; what
 * sits in sight changes, never what can be reached.
 */
/**
 * Leaf route watcher for the sidebar: closes a floating tablet drawer on navigation and scrolls an off-screen active
 * row into view on the next animation frame without re-rendering the whole sidebar or forcing synchronous layout on click.
 */
function SidebarNavWatcher({
  navRef,
  tablet,
  listVersion,
}: {
  navRef: { current: HTMLDivElement | null };
  tablet: boolean;
  listVersion: string;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page or width closes it
  useEffect(() => closeTabletSidebar(), [pathname, tablet]);
  const shownFor = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry when the lists load
  useEffect(() => {
    const run = () => {
      const nav = navRef.current;
      const active = nav?.querySelector<HTMLElement>('.sidebar__item[data-status="active"]');
      if (!nav || !active || shownFor.current === pathname) return;
      shownFor.current = pathname;
      const n = nav.getBoundingClientRect();
      const a = active.getBoundingClientRect();
      if (a.top < n.top || a.bottom > n.bottom) nav.scrollTop += a.top - n.top - (nav.clientHeight - a.height) / 2;
    };
    if (typeof requestAnimationFrame !== "function") {
      run();
      return;
    }
    const frame = requestAnimationFrame(run);
    return () => cancelAnimationFrame(frame);
  }, [pathname, listVersion, navRef]);
  return null;
}

export const Sidebar = memo(function Sidebar() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const orgId = org.id;
  const personal = isPersonal(org);
  // How people and agents are listed (the chat settings): the faces' size follows it (`data-list`).
  const listStyle: ChatListStyle = listStyleOf(org.chatPrefs);
  const dir = useDirectory(orgId);
  // No one else is a member (yet, or while the list loads): a personal workspace then lists no people and no #general.
  const alone = !dir.members.some((m) => m.userId !== me.user.id);
  const channels = useChannels(orgId);
  const overview = useOverview(orgId);
  const [creatingChannel, setCreatingChannel] = useState(false);
  // Archived channels this person may bring back: "Canais arquivados" in Canais' + while there are some.
  const archivedChannels = useArchivedChannels(orgId).data ?? [];
  const [showArchived, setShowArchived] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    const open = () => setCreatingChannel(true);
    window.addEventListener(NEW_CHANNEL_EVENT, open);
    return () => window.removeEventListener(NEW_CHANNEL_EVENT, open);
  }, []);
  // The inbox: bold while something in it is unread (live through `notification.counts`).
  const notificationCount = useNotificationCount(orgId).data;
  const unreadNotifications = notificationCount?.unread ?? 0;
  // Everything that waits on me (ADR 0218): Não lidas' count in a team's list, the inbox's in a personal one.
  const waitingOnMe = useInboxWaiting(orgId);
  // Threads: how many open missions wait for me (the server counts: a decision, a review, a suggestion…).
  const missionList = useMissionList(orgId, MISSIONS_WAITING_COUNT);
  const missionsWaiting = missionList.data?.counts.waitingYou ?? 0;
  // Tarefas: bold (a dot in the column) for a reply I haven't read in a task's conversation, red for a mention of me.
  const { unread: unreadTasks, mentions: taskMentions } = useTasksUnread(orgId);
  // …and the threads: those that wait on me (a question, an approval, a mention of me) are its red count with the
  // missions waiting for me; a thread I follow with a reply I haven't read only lights the entry (a dot on the tile).
  const threadMarks = useUnreadThreads(orgId).data;
  const unreadThreads = threadMarks?.count ?? 0;
  const threadsWaiting = (threadMarks?.waiting ?? 0) + missionsWaiting;
  // The tools, each where I put it (the rest in More); one there "when there's something" while its count is.
  const sidebarItems = useSidebarItems(orgId).data;
  const counts: Partial<Record<SidebarItem, number>> = {
    waiting: waitingOnMe,
    threads: threadsWaiting + unreadThreads,
  };
  // The mode's defaults and order (ADR 0159). Code only where it has anything for me (ADR 0215 §12). A team's column
  // holds every tool but the inbox, the first row of its list.
  const toolOrder = offeredTools(sidebarItemOrder(personal), overview.data?.code, sidebarItems).filter(
    (id) => personal || id !== "waiting",
  );
  const listed = toolOrder.filter((id) => inSidebarList(sidebarPlace(sidebarItems, id, personal), counts[id] ?? 0));
  // Routines lives inside Calendar. Keep a direct shortcut when the person pinned it.
  const inMore = toolOrder.filter((id) => id !== "routines" && !listed.includes(id));
  const viewingRoutines = useRouterState({ select: (s) => s.location.pathname.endsWith("/routines") });
  const calendarActive = viewingRoutines && !listed.includes("routines");
  const countOf = (id: SidebarItem) =>
    id === "waiting" && waitingOnMe > 0 ? (
      <CountBadge aria-label={t("notifications.summaryWaiting", { count: waitingOnMe })}>
        {badgeCount(waitingOnMe)}
      </CountBadge>
    ) : id === "threads" && threadsWaiting > 0 ? (
      <CountBadge aria-label={t("notifications.summaryWaiting", { count: threadsWaiting })}>
        {badgeCount(threadsWaiting)}
      </CountBadge>
    ) : id === "issues" && taskMentions > 0 ? (
      <UnreadCount count={taskMentions} mentions />
    ) : null;
  // The name is on the row (the rail, which hides it, says it in its tip as any cut name): only what it adds.
  const toolRow = (id: SidebarItem) => (
    <Link
      key={id}
      to={SIDEBAR_TOOLS[id].to}
      params={{ orgId }}
      className="sidebar__item"
      data-status={id === "calendar" && calendarActive ? "active" : undefined}
      aria-current={id === "calendar" && calendarActive ? "page" : undefined}
      title={id === "threads" && unreadThreads > 0 ? t("shell.unreadThreads", { count: unreadThreads }) : undefined}
      data-unread={
        (id === "waiting" && unreadNotifications > 0) ||
        (id === "threads" && unreadThreads > 0) ||
        (id === "issues" && unreadTasks > 0)
      }
    >
      <Icon name={SIDEBAR_TOOLS[id].icon} />
      <RowLabel>{t(`shell.${id}`)}</RowLabel>
      {countOf(id)}
    </Link>
  );
  // A tile of the column: its name in the tip, and on its corner how many wait, as the list counts them: red for what
  // is for me (a mention, something waiting on me), neutral for what is only unread. Said in its label.
  // Threads: red for the threads and missions waiting on me, a dot alone for followed threads with an unread reply.
  const markOf = (id: SidebarItem): { kind: "you" | "unread" | "dot"; count: number } | undefined => {
    const you = id === "issues" ? taskMentions : id === "waiting" ? waitingOnMe : id === "threads" ? threadsWaiting : 0;
    if (you > 0) return { kind: "you", count: you };
    if (id === "threads") return unreadThreads > 0 ? { kind: "dot", count: unreadThreads } : undefined;
    const unread = id === "issues" ? unreadTasks : id === "waiting" ? unreadNotifications : 0;
    return unread > 0 ? { kind: "unread", count: unread } : undefined;
  };
  const toolTile = (id: SidebarItem) => {
    const mark = markOf(id);
    const name = t(`shell.${id}`);
    const label = mark
      ? t(`sidebarColumn.${mark.kind === "dot" ? "unread" : mark.kind}Count`, { name, count: mark.count })
      : name;
    // A count's digits make the tile more than an icon, so the kit's tip no longer reads its `aria-label`: `title` says it.
    return (
      <Link
        key={id}
        to={SIDEBAR_TOOLS[id].to}
        params={{ orgId }}
        className="sidebar__tile"
        data-status={id === "calendar" && calendarActive ? "active" : undefined}
        aria-current={id === "calendar" && calendarActive ? "page" : undefined}
        aria-label={label}
        title={label}
        data-mark={mark?.kind}
      >
        <Icon name={SIDEBAR_TOOLS[id].icon} className="sidebar__tile-icon" />
        {mark &&
          (mark.kind === "dot" ? (
            <span className="sidebar__tile-dot" aria-hidden="true" />
          ) : mark.kind === "you" ? (
            <CountBadge className="sidebar__tile-count" aria-hidden="true">
              {badgeCount(mark.count)}
            </CountBadge>
          ) : (
            <CountChip className="sidebar__tile-count sidebar__tile-count--quiet" aria-hidden="true">
              {badgeCount(mark.count)}
            </CountChip>
          ))}
      </Link>
    );
  };
  // Agents waiting for an offline computer: "esperando" instead of anything "working".
  const outages = useMachineOutages(orgId);
  const waitingFor = useMemo(() => waitingAgents(outages.data), [outages.data]);
  // Agents whose computer has no internet: the same closed eyes, never "offline" (`noInternet`, beside the outages).
  const noInternet = useMemo(() => noInternetAgents(outages.data), [outages.data]);
  // The agents' presence and lines (ADR 0084): the one place that polls them; every face reads the same list. Their
  // work for me, workspace-wide (the addendum of 2026-11-13): who works and who waits, wherever it runs.
  const agentStatuses = useAgentStatuses(orgId).data;
  // The tab's title: "(3) agentes.chat", what the sidebar's numbers add up to (agents it doesn't list left out).
  const hiddenAgents = useMemo(() => hiddenAgentIds(org, dir.agents), [org, dir.agents]);
  useUnreadTitle(orgId, hiddenAgents);
  const dms = useDms(orgId);
  const dmChannels = new Set((dms.data ?? []).map((d) => d.channelId));
  // Hover, focus, or pointerdown loads the full conversation (and AgentSidebar for agent DMs) with 0ms delay.
  const qc = useQueryClient();
  const api = useApi();
  const prefetch = (channelId: string) => prefetchChannel(qc, api, orgId, channelId);
  const prefetchAgentDm = (agentId: string) => prefetchDm(qc, api, orgId, "agent", agentId);
  const prefetchPersonDm = (userId: string) => prefetchDm(qc, api, orgId, "person", userId);
  // …and the unread and latest ones once the workspace is open and in view.
  usePrefetchRecent(orgId, whenSeen, 8);
  // The right hand (ADR 0137): the first of the agents; outside its audience, none.
  const rightHand = dir.agents.find((a) => isRightHand(a) && a.canTalk !== false);
  const dmOf = new Map((dms.data ?? []).map((d) => [d.with.id, d]));
  const rightHandDm = rightHand ? dmOf.get(rightHand.id) : undefined;
  // New agent: one dialog for every way in (ADR 0164); outside the shell (a test's page), the full form.
  const newAgentDialog = useNewAgent();
  const newAgent = () =>
    newAgentDialog ? newAgentDialog.open() : void navigate({ to: "/org/$orgId/agents/new", params: { orgId } });
  const invite = useInviteDialog();
  const sections = useSidebarSections(me.user.id, orgId);
  // Favoritos (ADR 0260): their own part in a team's list; on top of their own lists in a personal workspace.
  const favorites = useSidebarFavorites();
  const { view, setView, pins } = favorites;

  // Who works now: a run this tab hears, or the agents' list (work handed off in two agents' DM too). Who waits on
  // someone or is in line, and of them who waits on me.
  const running = useStreams((st) => [...runningAgents(st)]);
  const { busy, waits, waitsOnMe } = useMemo(() => {
    const busy = new Set(running);
    const waits = new Set<string>();
    const waitsOnMe = new Set<string>();
    for (const { agentId, work } of agentStatuses ?? []) {
      if (!work || work.state === "later") continue;
      if (work.state === "working") busy.add(agentId);
      else waits.add(agentId);
      if (work.state === "you") waitsOnMe.add(agentId);
    }
    return { busy, waits, waitsOnMe };
  }, [running, agentStatuses]);
  // How many of the workspace's agents are working now: the sky at the bottom rises with it.
  const working = dir.agents.filter((a) => busy.has(a.id)).length;
  // Narrow screens: the sidebar is a drawer (id, open state, close on link / swipe).
  const drawer = useNavDrawer();
  // Desktop: the person can shrink the sidebar to its column (a personal workspace's: an icon rail), remembered.
  // Tablets start shrunk and open over the page (`float`).
  const compact = useMediaQuery(COMPACT_QUERY);
  const tablet = useMediaQuery(TABLET_QUERY);
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const rail = !compact && collapsed;
  const float = tablet && !collapsed;

  // Each row opens its DM: the agents that talk to me, and any whose DM holds something for me whoever it answers, a
  // teammate's private agent too (unlisted, so from every agent: ADR 0085 addendum of 2026-11-29). The rest stay on
  // Equipe, with the sectors (ADR 0260).
  const team = dir.agents.filter((a) => !isRightHand(a));
  const arrivedAgents = useArrived(
    team.map((a) => a.id),
    !dir.loading,
    orgId,
  );
  // One I took off my list is back in its place while something of theirs waits for me, or their DM is the open page.
  const openHiddenId = useRouterState({
    select: (s) => [...favorites.hidden].find((id) => s.location.pathname.endsWith(`/dm/agent/${id}`)),
  });
  const offMyList = (a: Agent) =>
    favorites.hidden.has(a.id) && a.id !== openHiddenId && !dmOf.get(a.id)?.unread && !waitsOnMe.has(a.id);
  const shownAgents = [...dir.agentById.values()].filter(
    (a) => !isRightHand(a) && (canTalk(a) || dmHoldsMessages(dmOf.get(a.id) ?? {})) && !offMyList(a),
  );
  const shownIds = new Set(shownAgents.map((a) => a.id));
  // Only subscribe to whether `#general` is open in a solo personal workspace so clicking any other conversation never
  // re-renders the entire sidebar.
  const soloGeneralId =
    personal && alone
      ? (channels.data ?? []).find((c) => !dmChannels.has(c.id) && c.name === "general")?.id
      : undefined;
  const generalOpen = useRouterState({
    select: (s) => Boolean(soloGeneralId && s.location.pathname.endsWith(`/c/${soloGeneralId}`)),
  });
  const quietGeneral = (c: Channel) => c.name === "general" && !looksUnread(c) && !c.mentionCount && !generalOpen;
  // The channels the sidebar lists. A personal workspace (ADR 0159) leaves out #general while no one else is in it
  // (unless it is open or something new waits there).
  const listedChannels = (channels.data ?? []).filter(
    (c) => !dmChannels.has(c.id) && !(personal && alone && quietGeneral(c)),
  );
  const isFavorite = (kind: "agent" | "channel" | "person", id: string) => !personal && favorites.isFavorite(kind, id);
  const agentRow = (a: Agent, opts: AgentRowOpts = {}) => {
    const dm = dmOf.get(a.id);
    const unread = dm?.unread ?? 0;
    return (
      <ErrorBoundary
        key={a.id}
        resetKey={a}
        fallback={() => (
          <div className="sidebar__row" data-agent-row={a.id}>
            <UnshownRow />
          </div>
        )}
      >
        <AgentRow
          agent={a}
          arrival={arrivalProps(arrivedAgents, a.id)}
          unread={unread}
          waitingFor={waitingFor.get(a.id)}
          noInternet={noInternet.get(a.id)}
          live={busy.has(a.id) || waits.has(a.id) || waitingFor.has(a.id) || noInternet.has(a.id) || unread > 0}
          waitsOnMe={waitsOnMe.has(a.id)}
          dm={dm}
          onPrefetch={() => prefetchAgentDm(a.id)}
          onOpen={() => markOpen(dm?.channelId ?? a.id)}
          drag={opts.move}
          entries={opts.entries}
          rail={rail}
        />
      </ErrorBoundary>
    );
  };
  const channelRows = useChannelSections({
    channels: listedChannels.filter((c) => !isFavorite("channel", c.id)),
    agents: shownAgents.filter((a) => !isFavorite("agent", a.id)),
    agentRow,
    unreadOf: (agentId) => dmOf.get(agentId)?.unread ?? 0,
    loading: channels.isLoading,
    // A personal workspace keeps its favorite conversations on top of its list (ADR 0159), with no sections.
    pinned: personal ? pins.channels : [],
    onPrefetch: prefetch,
  });
  const personRow = (m: Member, move?: HTMLAttributes<HTMLAnchorElement>) => {
    const dm = dmOf.get(m.userId);
    return (
      <ErrorBoundary key={m.userId} resetKey={m} fallback={unshownRow}>
        <PersonRow
          member={m}
          last={dm?.lastMessage}
          unread={dm?.unread ?? 0}
          onPrefetch={() => prefetchPersonDm(m.userId)}
          onOpen={() => markOpen(dm?.channelId ?? m.userId)}
          rowProps={move}
        />
      </ErrorBoundary>
    );
  };
  // Only the middle scrolls: the workspace card on top and the foot stay put. The active item paints its own
  // background (no sliding pill).
  const navRef = useRef<HTMLDivElement>(null);
  useRowsDrawIn(navRef);
  // The list fades out at an edge only while there is more to scroll past it (no hard cut); re-checked as list counts change.
  useScrollEdges(navRef, [channels.data?.length, dms.data?.length, shownAgents.length, dir.members.length, rail]);

  // A tablet's open sidebar folds back on a new page, a width change, Esc (before the page sees it: Esc in a channel
  // would stop an agent; an open menu closes first), a press outside it and focus leaving it (Tab past its end would
  // land on the page under it).
  const sideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!float) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(OPEN_LAYER)) return;
      e.preventDefault();
      // Focus on a row the rail hides would be lost: back to the toggle (the title bar's, in the Mac app).
      if (sideRef.current?.contains(document.activeElement)) {
        document.querySelector<HTMLElement>("[data-sidebar-toggle]")?.focus();
      }
      closeTabletSidebar();
    };
    // Not the title bar's toggle: its click closes it after the press.
    const onOutside = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Element) || sideRef.current?.contains(t) || t.closest("[data-sidebar-toggle]")) return;
      if (!document.querySelector(OPEN_LAYER)) closeTabletSidebar();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("focusin", onOutside, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("focusin", onOutside, true);
    };
  }, [float]);
  const listVersion = `${channels.data?.length ?? -1}:${dms.data?.length ?? -1}:${shownAgents.length}:${rail ? 1 : 0}`;

  // A personal workspace's order of its parts (SidebarOrder.tsx); a part with nothing to show leaves no line.
  const sectionOrder = useSectionOrder(orgId, personal);
  // What the headers' + and the sidebar's own menu (right click on its empty space) create, each as far as the role allows.
  const item = (id: string, label: string, icon: IconName, run: () => void): MenuEntry => ({
    kind: "item",
    id,
    label,
    icon,
    run,
  });
  const unreadsItem = item(
    "unreads",
    t("unreads.title"),
    "unreads",
    () => void navigate({ to: "/org/$orgId/unreads", params: { orgId } }),
  );
  const sectionMenu = (id: SectionKey) =>
    entityMenu(() => [
      { kind: "header", label: sectionName(t, id, personal) },
      ...(id === "people" ? [unreadsItem, { kind: "separator" as const }] : []),
      ...sectionOrder.entries(id),
    ]);
  const newChannelItem = can(org, "create_channels")
    ? [item("new-channel", t(modeKey(org, "shell.sidebarMenu.newChannel")), "channel", () => setCreatingChannel(true))]
    : [];
  const archivedItem =
    archivedChannels.length > 0
      ? [item("archived-channels", t("channel.archivedTitle"), "archive", () => setShowArchived(true))]
      : [];
  const createAgentItem = makesAgents(org) ? [item("create-agent", t("shell.createAgent"), "plus", newAgent)] : [];
  // Not while the workspace is being deleted: nothing new joins it.
  const invites = can(org, "invite_people") && !org.deletion && invite !== null;
  // With no channel to list, a personal workspace's group conversations show only for who may create one: the section
  // then holds a "New group conversation" row, the way to the first.
  const channelsShown = !personal || listedChannels.length > 0 || newChannelItem.length > 0;
  // A tool's link keeps the browser's menu, from the mouse and the keyboard alike.
  const spaceEvent = (e: { target: EventTarget }) => !(e.target instanceof Element && e.target.closest("a[href]"));
  const sidebarMenu = entityMenu(() => [
    { kind: "header", label: t("shell.sidebarMenu.title") },
    item("customize", t("shell.customizeSidebar"), "settings", () => setCustomizing(true)),
    { kind: "separator" },
    ...newChannelItem,
    { kind: "separator" },
    ...createAgentItem,
    ...(invites ? [item("invite", t("sidebarDms.invite"), "personAdd", () => invite?.open())] : []),
    item("team", t("shell.team"), "agent", () => void navigate({ to: "/org/$orgId/team", params: { orgId } })),
    // With nobody else in it, a personal workspace has no Mensagens diretas to open Não lidas from.
    ...(personal ? [unreadsItem, { kind: "separator" as const }, sectionOrder.restore] : []),
  ]);
  const channelsPart = channelsShown && (
    <SidebarChannels
      rows={channelRows}
      all={listedChannels}
      loading={channels.isLoading}
      sections={sections}
      onNewChannel={() => setCreatingChannel(true)}
      headProps={personal ? sectionMenu("channels") : undefined}
      addEntries={[...newChannelItem, ...archivedItem]}
    />
  );

  // The person may list the agents apart (the chat settings' `agentList`), in either mode: a part per sector after the
  // agents in none. A team's list changes it from its own ⋯ too (`listMenu`), as Aparência does.
  const agentList = agentListOf(org.chatPrefs);
  const agentsApart = agentList === "sections";
  const setChatPrefs = useSetChatPrefs(orgId);
  const toast = useToast();
  const sectors = useAgentGroups(orgId).data;
  const sectorOf = new Map((sectors ?? []).flatMap((g) => g.agentIds.map((id) => [id, g.id] as const)));
  const bySector = <T extends { id: string }>(rows: T[]) =>
    (sectors ?? [])
      .map((group) => ({ group, rows: rows.filter((l) => sectorOf.get(l.id) === group.id) }))
      .filter((p) => p.rows.length > 0);
  const unreadIn = (rows: { id: string }[]) => rows.reduce((n, l) => n + (dmOf.get(l.id)?.unread ?? 0), 0);
  const sectorPart = (group: { id: string; name: string }, rows: { id: string }[], children: ReactNode) => (
    <div key={group.id} className="sidebar__block" data-section="sector">
      <SidebarSection
        id={`sector:${group.id}`}
        label={group.name}
        sections={sections}
        className="sidebar__section--part"
        summary={unreadIn(rows) > 0 && <UnreadCount count={unreadIn(rows)} />}
      >
        {children}
      </SidebarSection>
    </div>
  );

  // ── A personal workspace's list (ADR 0159): its tools in sight, its agents and its group conversations ──
  const ownAgents = (() => {
    const { top, rest } = splitPinned(shownAgents, pins.agents, (a) => a.id);
    const sorted = sortAgents(rest, view.agentSort, me.user.id, busy);
    const loose = (a: Agent) => !agentsApart || !sectorOf.has(a.id);
    return {
      top: top.filter(loose),
      rest: sorted.filter(loose),
      sectors: agentsApart ? bySector([...top, ...sorted]) : [],
    };
  })();
  const personalBlocks: Record<SectionKey, ReactNode> = {
    // The tools in sight, the app store's row after them (with the inbox alone, right under it).
    tools: (
      <div className="sidebar__group sidebar__tools">
        {listed.length > 0 && <ToolList items={listed} row={toolRow} />}
        <AppStoreRow />
      </div>
    ),
    channels: channelsPart,
    agents: (dir.loading || rightHand || team.length > 0 || createAgentItem.length > 0) && (
      <>
        <div className="sidebar__group sidebar__agents-plain">
          {rightHand && (
            <RightHandRow
              agent={rightHand}
              last={rightHandDm?.lastMessage}
              unread={rightHandDm?.unread ?? 0}
              onPrefetch={() => prefetchAgentDm(rightHand.id)}
              onOpen={() => rightHandDm && markOpen(rightHandDm.channelId)}
            />
          )}
          {dir.loading && team.length === 0 && <SidebarSkeleton count={2} avatar label={t("common.loadingList")} />}
          {ownAgents.top.map((a) => agentRow(a))}
          {ownAgents.rest.map((a) => agentRow(a))}
          {createAgentItem.length > 0 &&
            (rail ? <CreateAgentTile onOpen={newAgent} /> : <NewAgentRow onOpen={newAgent} />)}
        </div>
        {ownAgents.sectors.map(({ group, rows }) =>
          sectorPart(
            group,
            rows,
            rows.map((a) => agentRow(a)),
          ),
        )}
      </>
    ),
    // A personal workspace lists people only once someone else is a member (a family, ADR 0159).
    people: !alone && (
      <>
        <GuestCalls />
        <SidebarSection
          id="people"
          label={t("shell.directMessages")}
          sections={sections}
          className="sidebar__section--part"
          headProps={sectionMenu("people")}
        >
          {dir.members.filter((m) => m.userId !== me.user.id).map((m) => personRow(m))}
        </SidebarSection>
      </>
    ),
  };

  // ── A team's list (ADR 0260): Inbox, Favoritos, Canais, Mensagens diretas ──
  const channelById = new Map(listedChannels.map((c) => [c.id, c]));
  /** What draws a favorite's row; null for one the sidebar doesn't show now. */
  const favoriteRow = (key: string): ((move: HTMLAttributes<HTMLAnchorElement>) => ReactNode) | null => {
    const f = favorites.parse(key);
    if (f?.kind === "agent") {
      const a = dir.agentById.get(f.id);
      return a && (startsDm(org, a) || dmHoldsMessages(dmOf.get(a.id) ?? {})) && !offMyList(a)
        ? (move) => agentRow(a, { move })
        : null;
    }
    if (f?.kind === "person") {
      const m = f.id === me.user.id ? undefined : dir.memberById.get(f.id);
      return m ? (move) => personRow(m, move) : null;
    }
    const c = f && channelById.get(f.id);
    return c ? (move) => channelRows.row(c, { favorite: move }) : null;
  };
  const favoriteDrag = useListDrag(favorites.list, favorites.place, (key, step) =>
    favorites.move(key, step, (k) => favoriteRow(k) !== null),
  );
  const favoriteRows = personal ? [] : favorites.list.flatMap((key) => favoriteRow(key)?.(favoriteDrag.row(key)) ?? []);
  // Mensagens diretas: everyone in the workspace and the agents that talk to me, together (`dmList`), less Favoritos
  // and the agents in a section of mine. Apart (`agentsApart`): Agentes, then a part per sector.
  const agentListed: (DmListed & { member?: Member; agent?: Agent })[] = [
    ...(rightHand ? [{ kind: "agent" as const, id: rightHand.id, name: rightHand.name, agent: rightHand }] : []),
    ...shownAgents
      .filter((a) => !channelRows.holdsAgent(a.id))
      .map((a) => ({ kind: "agent" as const, id: a.id, name: a.name, agent: a })),
  ].filter((l) => !isFavorite(l.kind, l.id));
  const dmPeople: (DmListed & { member?: Member; agent?: Agent })[] = [
    ...(agentsApart ? [] : agentListed),
    ...dir.members
      .filter((m) => m.userId !== me.user.id)
      .map((m) => ({ kind: "person" as const, id: m.userId, name: m.name, member: m }))
      .filter((l) => !isFavorite(l.kind, l.id)),
  ];
  const dmRows = dmList(dmPeople, dms.data ?? [], {
    show: view.dms ?? "all",
    first: rightHand?.id,
    locale: i18n.language,
  });
  const agentRows = agentsApart
    ? dmList(agentListed, dms.data ?? [], { show: view.dms ?? "all", first: rightHand?.id, locale: i18n.language })
    : [];
  const sectorParts = bySector(agentRows);
  const looseAgents = agentRows.filter((l) => !sectorOf.has(l.id));
  // Invitations not accepted yet, for who invites: the invited address with "Convite enviado" (ADR 0260 §5).
  const pendingInvites =
    useAllInvitations(orgId, invites && !personal).data?.filter((i) => i.status === "pending") ?? [];
  const dmsUnread = dmRows.reduce((n, l) => n + (dmOf.get(l.id)?.unread ?? 0), 0);
  const favoritesUnread = favorites.list.reduce((n, key) => {
    const f = favorites.parse(key);
    if (!f) return n;
    if (f.kind === "channel") return n + (channelById.get(f.id)?.mentionCount ?? 0);
    return n + (dmOf.get(f.id)?.unread ?? 0);
  }, 0);
  /** A person or an agent of Mensagens diretas: the right hand's own row, an agent's, a person's. */
  const dmRowOf = (l: (typeof dmRows)[number]) =>
    l.agent ? (
      l.agent === rightHand ? (
        <RightHandRow
          key={l.id}
          agent={l.agent}
          last={rightHandDm?.lastMessage}
          unread={rightHandDm?.unread ?? 0}
          onPrefetch={() => prefetchAgentDm(rightHand.id)}
          onOpen={() => rightHandDm && markOpen(rightHandDm.channelId)}
        />
      ) : (
        agentRow(l.agent, channelRows.ownPlace(l.agent))
      )
    ) : (
      l.member && personRow(l.member)
    );
  // Shrunk to its column, a team's sidebar keeps its conversations under the tools, as a personal one's rail does:
  // Favoritos, the channels by their initials, my sections' agents, Mensagens diretas; the counts stay on the faces.
  const railAgents = rail ? [...channelRows.sections.flatMap((s) => s.agentRows), ...agentRows.map(dmRowOf)] : [];
  const railList = !personal && rail && (
    <div className="sidebar__col-list">
      {favoriteRows.length > 0 && <hr className="sidebar__col-line" />}
      {favoriteRows}
      <hr className="sidebar__col-line" />
      {listedChannels.filter((c) => !isFavorite("channel", c.id)).map((c) => channelRows.row(c))}
      <GuestCalls />
      <hr className="sidebar__col-line" />
      {railAgents.length > 0 && (
        <>
          {railAgents}
          <hr className="sidebar__col-line" />
        </>
      )}
      {dmRows.map(dmRowOf)}
    </div>
  );
  const unshown = team.filter((a) => !shownIds.has(a.id)).length;
  const seeAllAgents = listsAllAgents(org) && unshown > 0 && (
    <Link to="/org/$orgId/team" params={{ orgId }} className="sidebar__item sidebar__see-all">
      <Icon name="agent" />
      <RowLabel>{t("sidebarAgents.more", { count: unshown })}</RowLabel>
    </Link>
  );
  const newAgentRow = createAgentItem.length > 0 && (
    <AddRow icon="plus" label={t("shell.createAgent")} onClick={newAgent} />
  );
  // Mensagens diretas' ⋯ (apart, Agentes' too): "Mostrar" filters agents and people alike; "Agentes na lista" lists the
  // agents with the people or apart, by sector, here where it shows rather than only in Aparência (ADR 0260, addendum of
  // 2026-12-17).
  const listMenu = (label: string) => (
    <MoreMenu label={label} className="sidebar__section-add">
      <MenuRadioGroup
        label={t("sidebarDms.show")}
        value={view.dms ?? "all"}
        onValueChange={(v) => setView((now) => ({ ...now, dms: v as SidebarDmShow }))}
        options={(["all", "recent"] as const).map((value) => ({
          value,
          label: t(`sidebarDms.shows.${value}`),
        }))}
      />
      <MenuSeparator />
      <MenuRadioGroup
        label={t("settings.account.chat.agents")}
        value={agentList}
        onValueChange={(v) => {
          if (v === agentList) return;
          setChatPrefs.mutate(
            { agentList: v as ChatAgentList },
            { onError: () => toast.show(t("settings.account.activityFailed"), "error") },
          );
        }}
        options={CHAT_AGENT_LISTS.map((value) => ({ value, label: t(`settings.account.chat.agents_${value}`) }))}
      />
      <MenuSeparator />
      <MenuEntries entries={[unreadsItem]} />
    </MoreMenu>
  );
  // Apart (`agentsApart`): the agents in no sector, the right hand first, then each sector's, as Mensagens diretas
  // orders them; Novo agente closes Agentes.
  const agentParts = agentsApart && (
    <>
      {(looseAgents.length > 0 || newAgentRow || seeAllAgents) && (
        <div className="sidebar__block" data-section="agents">
          <SidebarSection
            id="agents"
            label={t("shell.agents")}
            sections={sections}
            className="sidebar__section--part"
            summary={unreadIn(looseAgents) > 0 && <UnreadCount count={unreadIn(looseAgents)} />}
            action={listMenu(t("agentGroups.options", { name: t("shell.agents") }))}
            drop={channelRows.looseAgents}
          >
            {looseAgents.map(dmRowOf)}
            {newAgentRow}
            {seeAllAgents}
          </SidebarSection>
        </div>
      )}
      {sectorParts.map(({ group, rows }) => sectorPart(group, rows, rows.map(dmRowOf)))}
    </>
  );
  const teamList = (
    <>
      {/* The inbox heads the list: what waits on me, counted, then the conversations (the app store is in the column). */}
      <div className="sidebar__block" data-section="tools">
        <div className="sidebar__group sidebar__tools">{toolRow("waiting")}</div>
      </div>
      {favoriteRows.length > 0 && (
        <div className="sidebar__block" data-section="favorites">
          <SidebarSection
            id="favorites"
            label={t("sidebarFavorites.title")}
            sections={sections}
            className="sidebar__section--part"
            summary={favoritesUnread > 0 && <UnreadCount count={favoritesUnread} mentions />}
          >
            {favoriteRows}
          </SidebarSection>
        </div>
      )}
      <div className="sidebar__block" data-section="channels">
        {channelsPart}
      </div>
      {agentParts}
      <GuestCalls />
      <div className="sidebar__block" data-section="people">
        <SidebarSection
          id="people"
          label={t("shell.directMessages")}
          sections={sections}
          className="sidebar__section--part"
          summary={dmsUnread > 0 && <UnreadCount count={dmsUnread} />}
          drop={channelRows.looseAgents}
          action={
            <>
              {listMenu(t("sidebarDms.options"))}
              {/* "Nova mensagem" is Ir para, which finds anyone (people and agents). */}
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="plus"
                className="sidebar__section-add"
                aria-label={t("shell.sidebarMenu.newMessage")}
                onClick={openPalette}
              />
            </>
          }
        >
          {(dir.loading || dms.isLoading) && dmRows.length === 0 && (
            <SidebarSkeleton count={3} avatar label={t("common.loadingList")} />
          )}
          {dmRows.map(dmRowOf)}
          {pendingInvites.map((i) => (
            <InviteRow key={i.id} email={i.email} />
          ))}
          {invites && <AddRow icon="plus" label={t("sidebarDms.invite")} onClick={() => invite?.open()} />}
          {!agentsApart && newAgentRow}
          {!agentsApart && seeAllAgents}
        </SidebarSection>
      </div>
    </>
  );

  // The sidebar's toggle, in one place at every width: the column's foot in a team's, beside the bell in a personal
  // one. In a phone's drawer it closes the drawer.
  const collapseLabel = compact ? t("shell.closeNav") : collapsed ? t("shell.expandNav") : t("shell.collapseNav");
  const collapseProps = {
    variant: "ghost",
    iconOnly: true,
    icon: "sidebar",
    "data-sidebar-toggle": "",
    "aria-label": collapseLabel,
    title: collapseLabel,
    "aria-expanded": compact || !collapsed,
    onClick: compact ? () => drawer?.close({ restoreFocus: true }) : toggleCollapsed,
  } as const;
  // The workspace header's line. Each count with its own plural: one summary string followed the people's, so
  // "1 agentes".
  const summary = overview.data
    ? [
        t("settings.tileState.members", { count: overview.data.people }),
        t("sidebarAgents.count", { count: overview.data.agents }),
      ].join(" · ")
    : null;
  // The column's tiles move the focus with ↑ and ↓ (a vertical toolbar), Home and End to its ends.
  const columnKeys = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return;
    const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>(".sidebar__tile, .sidebar__col .ac-btn")].filter(
      (el) => el.offsetParent !== null || el === document.activeElement,
    );
    const at = tiles.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === "ArrowDown"
        ? at + 1
        : e.key === "ArrowUp"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? -1
              : null;
    if (to === null || at < 0) return;
    e.preventDefault();
    tiles.at(to === -1 ? tiles.length - 1 : Math.min(to, tiles.length - 1))?.focus();
  };

  const main = (
    <>
      {/* A team's list rises from its horizon, how busy its agents are. */}
      {!personal && <SidebarHorizon working={working} total={dir.agents.length} />}
      <div className="sidebar__top">
        <WorkspaceSky part="side" rail={rail && personal} />
        {personal ? (
          // A personal workspace (ADR 0159): the person on top (their account, settings and workspaces in one menu),
          // Agora, the bell and the collapse beside them. The desktop app's title bar has its own collapse
          // (desktop.css).
          <div className="sidebar__org sidebar__org--person">
            <AccountMenu personal rail={rail} />
            <AgoraButton below={compact} className="sidebar__agora" />
            <Button {...collapseProps} size="sm" className="sidebar__head-collapse" />
          </div>
        ) : (
          <div className="sidebar__org">
            <WorkspaceMenu summary={summary} compact={compact} />
          </div>
        )}
      </div>
      {/* A personal workspace's search, over the list; the rail keeps ⌘K and More's Go to. */}
      {personal && !rail && <SidebarFind />}

      {/* A right click on the space between the rows (not on a row or a header, which have their own) opens the
          sidebar's menu; a link with no menu of its own (a tool) keeps the browser's. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the right click and Shift+F10 of the sidebar's own menu */}
      <div
        className="sidebar__scroll"
        ref={navRef}
        // Reveal the lists together once preferences place favorites above channels and DMs.
        data-pending={channels.isLoading || dir.loading || dms.isLoading || favorites.isLoading || undefined}
        onKeyDown={(e) => spaceEvent(e) && sidebarMenu.onKeyDown(e)}
        onContextMenu={(e) => spaceEvent(e) && sidebarMenu.onContextMenu(e)}
      >
        {personal
          ? sectionOrder.order
              .filter((id) => personalBlocks[id])
              .map((id) => sectionOrder.block(id, personalBlocks[id], !rail))
          : teamList}
      </div>
      <SidebarUnreadHint listRef={navRef} />

      {/* A personal workspace's end (ADR 0159): one More, holding Início, Go to and every tool not in sight; on the rail,
          Help under it. */}
      {personal && (
        <div className="sidebar__end">
          <MoreTools items={inMore} row={toolRow} countOf={countOf} onCustomize={() => setCustomizing(true)} home />
          {rail && <HelpMenu />}
        </div>
      )}

      <ArchivedChannelsDialog open={showArchived} onClose={() => setShowArchived(false)} />
      <NewChannelDialog open={creatingChannel} onOpenChange={setCreatingChannel} />
      <SidebarSetupDialog open={customizing} onClose={() => setCustomizing(false)} />

      {/* A personal workspace's foot: Help and the Settings gear on a line of their own at the bottom, the call over them
          while in one, its microphone and sound in it. On the rail, More's end has Help and the person's menu Settings. */}
      {!rail && personal && (
        <div className="sidebar__gearline">
          <VoiceConnectionPanel />
          <div className="sidebar__voice-row">
            <HelpMenu inline />
            <SettingsEntry inline />
          </div>
        </div>
      )}
      {/* A team's foot under the list, only while in a call: the call, its microphone and sound in it. You and Help are
          at the tool column's foot. */}
      {!personal && !rail && <VoiceConnectionPanel />}
    </>
  );

  return (
    <nav
      className="sidebar"
      aria-label={t("shell.nav")}
      data-layout={personal ? undefined : "column"}
      data-list={listStyle}
      data-rail={rail}
      data-float={float || undefined}
      ref={sideRef}
      {...drawer?.navProps}
    >
      {personal ? (
        main
      ) : (
        <>
          {/* The tools (ADR 0260): a vertical toolbar, each tile's name in a tip on its right. */}
          <div
            className="sidebar__col"
            role="toolbar"
            aria-orientation="vertical"
            aria-label={t("sidebarColumn.label")}
            data-tip-side="right"
            onKeyDown={columnKeys}
          >
            <button
              type="button"
              className="sidebar__tile"
              aria-label={t("palette.jump")}
              aria-keyshortcuts="Control+K Meta+K"
              title={`${t("palette.jump")} (${modKey()} K)`}
              onClick={openPalette}
            >
              <Icon name="search" />
            </button>
            <hr className="sidebar__col-line" />
            <Link to="/org/$orgId/home" params={{ orgId }} className="sidebar__tile" aria-label={t("shell.home")}>
              <Icon name="home" />
            </Link>
            <ToolList items={listed} row={toolTile} />
            <AppStoreTile />
            <MoreTools items={inMore} row={toolTile} countOf={countOf} onCustomize={() => setCustomizing(true)} tile />
            {railList}
            <span className="sidebar__col-gap" />
            <AgoraButton className="sidebar__agora" align="end" />
            <Button {...collapseProps} className="sidebar__collapse" />
            {/* Under a line, the two about you and us: Help, then your face. */}
            <hr className="sidebar__col-line" />
            <HelpMenu />
            <AccountMenu />
          </div>
          <div className="sidebar__main">{main}</div>
        </>
      )}
      {!rail && !compact && !float && <SidebarGrip personal={personal} />}
      <SidebarNavWatcher navRef={navRef} tablet={tablet} listVersion={listVersion} />
    </nav>
  );
});

/**
 * The app store under the inbox of a personal workspace's list (ADR 0016 addendum of 2026-12-13): a row like a tool's, a
 * link to the page it is on with the store open over it (`AppStoreLink`).
 */
function AppStoreRow() {
  const { t } = useTranslation();
  return (
    <AppStoreLink className="sidebar__item">
      <Icon name="apps" />
      <RowLabel>{t("shell.appStore")}</RowLabel>
    </AppStoreLink>
  );
}

/**
 * The app store in a team's tool column (ADR 0016 addendum of 2026-12-13): a tile of its own right above More, after the
 * tools in sight, where no choice of tools moves it; its name in the tip, as every tile's.
 */
function AppStoreTile() {
  const { t } = useTranslation();
  return (
    <AppStoreLink className="sidebar__tile sidebar__store" aria-label={t("shell.appStore")}>
      <Icon name="apps" />
    </AppStoreLink>
  );
}

/** Create agent as one of the rail's tiles (the full sidebar creates from the Agents header's +). */
/**
 * New agent under the agents (ADR 0159, ADR 0164): a row like theirs, an empty face with a plus where a face would be,
 * so it reads as the next one.
 */
function NewAgentRow({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="sidebar__item sidebar__new-agent" onClick={onOpen}>
      <span className="sidebar__new-agent-face" aria-hidden="true">
        <Icon name="plus" size={16} />
      </span>
      <RowLabel>{t("shell.createAgent")}</RowLabel>
    </button>
  );
}

function CreateAgentTile({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <Button block variant="ghost" className="sidebar__create" onClick={onOpen}>
      <Icon name="plus" />
      <RowLabel>{t("shell.createAgent")}</RowLabel>
    </Button>
  );
}

/** The fixed parts, one of the person's own channel sections as `section:<id>` (ADR 0260), a sector's agents as `sector:<id>`. */
type SectionId = "favorites" | "channels" | "agents" | "people" | `section:${string}` | `sector:${string}`;

/**
 * Which sidebar categories are closed, remembered in this browser for each person in each workspace. One closed by
 * default (`byDefault` false) and opened by the person is kept as `+<id>`.
 */
function useSidebarSections(userId: string, orgId: string) {
  const key = `${STORAGE_KEYS.sidebarSections}.${userId}.${orgId}`;
  const [saved, setSaved] = useState(() => ({ key, closed: new Set(storedStrings(key)) }));
  // The sidebar stays mounted when the workspace changes: that one's own state.
  if (saved.key !== key) setSaved({ key, closed: new Set(storedStrings(key)) });
  const change = (edit: (closed: Set<string>) => void) =>
    setSaved((prev) => {
      const closed = new Set(prev.closed);
      edit(closed);
      storage.set(prev.key, JSON.stringify([...closed]));
      return { key: prev.key, closed };
    });
  const openIn = (closed: Set<string>, id: SectionId, byDefault: boolean) =>
    closed.has(id) ? false : closed.has(`+${id}`) || byDefault;
  const toggle = (id: SectionId, byDefault = true) =>
    change((closed) => {
      const open = openIn(closed, id, byDefault);
      closed.delete(id);
      closed.delete(`+${id}`);
      if (open) closed.add(id);
      else if (!byDefault) closed.add(`+${id}`);
    });
  /** "Fechar todas" / "Abrir todas" for the channel categories and the groups of agents. */
  const setAll = (ids: SectionId[], open: boolean) =>
    change((closed) => {
      for (const id of ids) {
        closed.delete(id);
        closed.delete(`+${id}`);
        closed.add(open ? `+${id}` : id);
      }
    });
  return { isOpen: (id: SectionId, byDefault = true) => openIn(saved.closed, id, byDefault), toggle, setAll };
}

/**
 * A part of the sidebar, or one of the person's channel sections, that opens and closes. Closed, it keeps its open
 * page's row in sight (CSS shows only the active item; a section, its unread channels too), and shows `summary` (a
 * count) on its header. On a personal workspace's icon rail the header goes away and every item shows. `drop`: it
 * takes dragged channels.
 */
function SidebarSection({
  id,
  label,
  sections,
  defaultOpen = true,
  summary,
  action,
  drop,
  className,
  headProps,
  toggleProps,
  title,
  children,
}: {
  id: SectionId;
  label: string;
  sections: ReturnType<typeof useSidebarSections>;
  /** Open until the person closes it. */
  defaultOpen?: boolean;
  summary?: ReactNode;
  action?: ReactNode;
  /** It takes a drop: a row dragged into a section, or out of one onto the part it came from. */
  drop?: HTMLAttributes<HTMLDivElement> & { "data-drop"?: string | boolean };
  className?: string;
  /** A section's header: its right click and the drop of a row. */
  headProps?: HTMLAttributes<HTMLDivElement>;
  /** On its toggle: a section's Alt+Shift+↑/↓. */
  toggleProps?: HTMLAttributes<HTMLButtonElement> & { "aria-keyshortcuts"?: string };
  /** In place of the toggle: a section's name being typed. */
  title?: ReactNode;
  children: ReactNode;
}) {
  const open = sections.isOpen(id, defaultOpen);
  const bodyId = `sidebar-section-${id.replace(":", "-")}`;
  return (
    <div className={cx("sidebar__group sidebar__section", className)} data-open={open} {...drop}>
      <div className="sidebar__section-head" {...headProps}>
        {title ?? (
          <button
            type="button"
            className="sidebar__section-toggle"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => sections.toggle(id, defaultOpen)}
            {...toggleProps}
          >
            <Icon name="chevronDown" size={14} className="sidebar__section-chevron" />
            <span className="sidebar__label">{label}</span>
          </button>
        )}
        {!open && summary}
        {action}
      </div>
      <div id={bodyId} className="sidebar__section-body">
        {children}
      </div>
    </div>
  );
}

/** A part header's +: a menu of what it creates (none of it allowed: no +). */
function SectionAdd({ label, entries }: { label: string; entries: MenuEntry[] }) {
  if (!entries.length) return null;
  return (
    <Menu
      align="end"
      label={label}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="plus"
          className="sidebar__section-add"
          aria-label={label}
          title={label}
        />
      }
    >
      <MenuEntries entries={entries} />
    </Menu>
  );
}

/** A button over a row's end on hover or focus (`.sidebar__row-acts`), in place of its count or role. */
function RowAction({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      icon={icon}
      className="sidebar__row-menu"
      aria-label={label}
      title={label}
      onClick={onClick}
    />
  );
}

/** Where a dragged row would land: the row it is over and how (`into`: it makes a section with that channel). */
type DropMark = { key: string; where: "before" | "after" | "into" } | null;
const half = (e: DragEvent) => {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientY > r.top + r.height / 2 ? "after" : "before";
};

/**
 * A list the person orders (Favoritos): a row dragged onto another goes before or after it, and Alt+Shift+↑/↓ on a
 * focused one moves it past its neighbour. `row(key)` gives each row's props.
 */
function useListDrag(
  keys: readonly string[],
  place: (key: string, before: string | null) => void,
  move: (key: string, delta: -1 | 1) => void,
) {
  const dragging = useRef<string | null>(null);
  const [mark, setMark] = useState<DropMark>(null);
  const end = () => {
    dragging.current = null;
    setMark(null);
  };
  return {
    row: (key: string) =>
      ({
        draggable: true,
        "aria-keyshortcuts": "Alt+Shift+ArrowUp Alt+Shift+ArrowDown",
        "data-drop": mark?.key === key ? mark.where : undefined,
        onKeyDown: (e: ReactKeyboardEvent) => {
          const step = moveStep(e);
          if (!step) return;
          e.preventDefault();
          move(key, step);
        },
        onDragStart: (e: DragEvent) => {
          dragging.current = key;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("application/x-agentes-favorite", key);
        },
        onDragOver: (e: DragEvent) => {
          const from = dragging.current;
          if (!from || from === key) return;
          e.preventDefault();
          e.stopPropagation();
          const where = half(e);
          if (mark?.key !== key || mark.where !== where) setMark({ key, where });
        },
        onDrop: (e: DragEvent) => {
          const from = dragging.current;
          const m = mark;
          end();
          if (!from || !m) return;
          e.preventDefault();
          e.stopPropagation();
          const i = keys.indexOf(m.key);
          place(from, m.where === "before" ? m.key : (keys[i + 1] ?? null));
        },
        onDragEnd: end,
      }) as HTMLAttributes<HTMLAnchorElement> & { "data-drop"?: string },
  };
}

/**
 * A row drawn again only when something it shows changed (`shows`, compared one by one): the list is drawn on every
 * message and every channel opened, and it may be hundreds of rows long.
 */
const KeptRow = memo(
  function KeptRow({ draw }: { shows: readonly unknown[]; draw: () => ReactNode }) {
    return draw();
  },
  (a, b) => a.shows.length === b.shows.length && a.shows.every((x, i) => Object.is(x, b.shows[i])),
);

/** What an agent's row gets where it sits: how it moves, and its menu's own items there. */
interface AgentRowOpts {
  move?: HTMLAttributes<HTMLAnchorElement>;
  entries?: () => MenuEntry[];
}

const SECTION_KEY = "section:";
/** Canais' own key among the drop marks, and the agents' parts': what is in no section. */
const LOOSE = "loose";
const LOOSE_AGENTS = "loose-agents";

/**
 * Canais (ADR 0260): the channels in none of the person's sections, in the workspace's order, then each section of
 * theirs with its channels and agents. A channel or an agent dragged onto a channel in none makes a section of both (its
 * name field open); onto a row in a section or a section's header it moves there; onto Canais' header a channel goes
 * back, onto Mensagens diretas an agent does. The keyboard's way: the row's menu (Mover para a seção) and
 * Alt+Shift+↑/↓ inside a section, on a section's header among the sections. A section knows a channel by its id and an
 * agent by its `favoriteKey`. A personal workspace (ADR 0159) has no sections: its favorite conversations sit on top
 * (`pinned`).
 */
function useChannelSections({
  channels: all,
  agents,
  agentRow,
  unreadOf,
  loading,
  pinned,
  onPrefetch,
}: {
  channels: Channel[];
  /** The agents that may sit in a section: listed for the person, in no Favoritos, never the right hand. */
  agents: Agent[];
  agentRow: (a: Agent, opts: AgentRowOpts) => ReactNode;
  /** The unread messages of an agent's DM. */
  unreadOf: (agentId: string) => number;
  loading: boolean;
  pinned: readonly string[];
  onPrefetch: (channelId: string) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const orgId = org.id;
  const navigate = useNavigate();
  const view = useSidebarView(orgId);
  const setView = useSetSidebarView(orgId);
  const personal = isPersonal(org);
  // An administrator reads every channel (ADR 0151): the ones they aren't in wait under one row, not in the list.
  const openAdminChannelId = useRouterState({
    select: (s) => all.find((c) => c.seenAsAdmin && s.location.pathname.endsWith(`/c/${c.id}`))?.id ?? null,
  });
  const channels = all.filter((c) => !c.seenAsAdmin || c.id === openAdminChannelId);
  // New since the list loaded (a team's, someone else's): their rows open their room as they land.
  const arrived = useArrived(
    channels.map((c) => c.id),
    !loading,
    orgId,
  );
  useArrivals();
  const byId = new Map(channels.map((c) => [c.id, c]));
  const agentByKey = new Map(agents.map((a) => [favoriteKey("agent", a.id), a]));
  const itemOf = (key: string) => {
    const a = agentByKey.get(key);
    if (a) return [{ agent: true, unread: unreadOf(a.id), row: () => agentRow(a, ownPlace(a)) }];
    const c = byId.get(key);
    return c ? [{ agent: false, unread: c.mentionCount ?? 0, row: () => row(c) }] : [];
  };
  const saved = personal ? [] : (view.sections ?? []);
  // A section shows the channels and agents the person still sees; one with none left shows nothing.
  const shown = saved.map((s) => ({ ...s, items: s.channelIds.flatMap(itemOf) })).filter((s) => s.items.length > 0);
  const sectioned = new Set(shown.flatMap((s) => s.channelIds));
  // The workspace's order (ADR 0080 §3), a channel still in a sector after the ones in none.
  const loose = [
    ...channels.filter((c) => !sectioned.has(c.id) && !c.groupId),
    ...channels.filter((c) => !sectioned.has(c.id) && c.groupId),
  ];
  const save = (change: (now: SidebarChannelSection[]) => SidebarChannelSection[]) =>
    setView((now) => ({ ...now, sections: change(now.sections ?? []) }));
  /** `save` for a row put in a section: a hidden agent placed by hand is wanted in sight again. */
  const put = (key: string, change: (now: SidebarChannelSection[]) => SidebarChannelSection[]) => {
    const placed = parseFavorite(key);
    setView((now) => ({ ...(placed ? showAgent(now, placed.id) : now), sections: change(now.sections ?? []) }));
  };
  const sectionOf = (key: string) => sectionOfChannel(saved, key);
  // The section whose name field is open: a new one, or one being renamed.
  const [renaming, setRenaming] = useState<string | null>(null);
  const create = (key: string, first: string[] = []) => {
    const made = addSection(saved, t("sidebarSections.newName"), [...first, key]);
    put(key, () => made.sections);
    setRenaming(made.id);
  };

  // ── Dragging ──
  const drag = useRef<string | null>(null);
  const [mark, setMark] = useState<DropMark>(null);
  const endDrag = () => {
    drag.current = null;
    setMark(null);
  };
  const over = (e: DragEvent, key: string, where: "before" | "after" | "into") => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    if (mark?.key !== key || mark.where !== where) setMark({ key, where });
  };
  const still = (e: DragEvent) => {
    e.stopPropagation();
    if (mark) setMark(null);
  };
  const overRow = (e: DragEvent, key: string) => {
    const id = drag.current;
    if (!id || personal) return;
    if (id === key) return still(e);
    // Onto a channel in none: a new section of both. Onto a row in a section: its place there.
    over(e, key, sectionOf(key) ? half(e) : "into");
  };
  const into = (e: DragEvent, zoneKey: string) => {
    const id = drag.current;
    if (!id || personal) return;
    const sectionId = zoneKey.startsWith(SECTION_KEY) ? zoneKey.slice(SECTION_KEY.length) : null;
    // Out of a section, a channel goes back to Canais and an agent to the agents' part, never one to the other's.
    const elsewhere = !sectionId && zoneKey !== (parseFavorite(id) ? LOOSE_AGENTS : LOOSE);
    if (elsewhere || sectionOf(id) === sectionId) return still(e);
    over(e, zoneKey, "into");
  };
  const drop = (e: DragEvent) => {
    const id = drag.current;
    const m = mark;
    endDrag();
    if (!id || !m) return;
    e.preventDefault();
    e.stopPropagation();
    if (m.key === LOOSE || m.key === LOOSE_AGENTS) return save((now) => placeInSection(now, id, null));
    if (m.key.startsWith(SECTION_KEY))
      return put(id, (now) => placeInSection(now, id, m.key.slice(SECTION_KEY.length)));
    const target = m.key;
    const to = sectionOf(target);
    if (!to) return create(id, [target]);
    const list = saved.find((s) => s.id === to)?.channelIds ?? [];
    const next = m.where === "before" ? target : (list[list.indexOf(target) + 1] ?? null);
    if (next === id) return;
    put(id, (now) => placeInSection(now, id, to, next));
  };
  const dropMark = (key: string) => (mark?.key === key ? mark.where : undefined);
  /** A section's header and body, Canais' or the agents' part: a row dropped there goes to its end, or out of sections. */
  const zone = (key: string) => ({
    "data-drop": dropMark(key),
    onDragOver: (e: DragEvent<HTMLDivElement>) => into(e, key),
    onDrop: (e: DragEvent<HTMLDivElement>) => drop(e),
  });

  // ── Menus: a row's right click (lib/entity-menu.ts) with its "Mover para a seção" ──
  const channelEntries = useChannelMenu();
  const sectionEntries = (key: string): MenuEntry[] => {
    if (personal) return [];
    const current = sectionOf(key);
    return [
      { kind: "separator" },
      ...(saved.length ? [{ kind: "header" as const, label: t("sidebarSections.moveTo") }] : []),
      ...saved.map(
        (s): MenuEntry => ({
          kind: "item",
          id: `section-${s.id}`,
          label: s.name,
          icon: "layers",
          disabled: s.id === current,
          run: () => put(key, (now) => placeInSection(now, key, s.id)),
        }),
      ),
      { kind: "item", id: "new-section", label: t("sidebarSections.new"), icon: "plus", run: () => create(key) },
      ...(current
        ? ([
            {
              kind: "item",
              id: "out-of-section",
              label: t("sidebarSections.takeOut"),
              icon: "undo",
              run: () => save((now) => placeInSection(now, key, null)),
            },
          ] satisfies MenuEntry[])
        : []),
    ];
  };

  const step = (key: string, delta: -1 | 1) =>
    save((now) => moveChannelBy(now, key, delta, (other) => itemOf(other).length > 0));
  // What a row's handlers do, read when they run: a row that stays as it was (`KeptRow`) still acts on today's list.
  const live = useRef({ overRow, drop, step, onPrefetch, entries: channelEntries, sectionEntries });
  live.current = { overRow, drop, step, onPrefetch, entries: channelEntries, sectionEntries };

  /** What moves a channel's or an agent's row: the drag, and Alt+Shift+↑/↓ inside its section. */
  const movesOf = (key: string): HTMLAttributes<HTMLAnchorElement> & { "data-drop"?: string } => {
    if (personal) return {};
    const inSection = sectionOf(key);
    return {
      "data-drop": dropMark(key),
      draggable: true,
      "aria-keyshortcuts": inSection ? "Alt+Shift+ArrowUp Alt+Shift+ArrowDown" : undefined,
      onKeyDown: (e: ReactKeyboardEvent) => {
        const delta = moveStep(e);
        if (!delta || !inSection) return;
        e.preventDefault();
        live.current.step(key, delta);
      },
      onDragStart: (e: DragEvent) => {
        drag.current = key;
        e.dataTransfer.effectAllowed = "move";
        // Firefox starts a drag only with some data set. Not text, or a text field it's dropped on types the id.
        e.dataTransfer.setData("application/x-agentes-channel", key);
      },
      onDragEnd: endDrag,
      // An agent in no section takes no drop of its own: its part does (`looseAgents`).
      ...(inSection || !parseFavorite(key)
        ? {
            onDragOver: (e: DragEvent) => live.current.overRow(e, key),
            onDrop: (e: DragEvent) => live.current.drop(e),
          }
        : {}),
    };
  };
  /** An agent's row where a section may take it: how it moves, and its menu's way there. */
  const ownPlace = (a: Agent): AgentRowOpts => {
    const key = favoriteKey("agent", a.id);
    return { move: movesOf(key), entries: () => sectionEntries(key) };
  };

  const row = (c: Channel, opts: { top?: boolean; favorite?: HTMLAttributes<HTMLAnchorElement> } = {}) => {
    const draw = () => drawRow(c, opts);
    // A favorite's own handlers come with it, new each time.
    if (opts.favorite) return <Fragment key={c.id}>{draw()}</Fragment>;
    const lands = arrivalProps(arrived, c.id);
    const shows = [c, opts.top, org, me.user.id, t, sectionOf(c.id), dropMark(c.id), lands];
    return <KeptRow key={c.id} shows={shows} draw={draw} />;
  };
  const drawRow = (c: Channel, opts: { top?: boolean; favorite?: HTMLAttributes<HTMLAnchorElement> }) => {
    // The usual marks: something new makes the row bold (a pill on its left edge) with no count; only what is for me
    // (a mention of me, a reply in a thread I follow: `mentionCount`) gets the red one. Muted, it rests dim whatever
    // comes, but what is for me still shows.
    const unread = looksUnread(c);
    const mentions = c.mentionCount ?? 0;
    const outer = { "data-channel-row": c.id, ...arrivalProps(arrived, c.id) };
    const plain = !managesChannel(c, me.user.id, org);
    const moves = opts.favorite ?? (opts.top ? {} : movesOf(c.id));
    const menu = entityMenu(() => live.current.entries(c, opts.favorite ? [] : live.current.sectionEntries(c.id)));
    const link = (
      <Link
        key={c.id}
        to="/org/$orgId/c/$channelId"
        params={{ orgId, channelId: c.id }}
        className={personal ? "sidebar__item sidebar__group-row" : "sidebar__item"}
        {...(plain ? outer : {})}
        data-kind="channel"
        data-unread={unread}
        data-muted={c.muted || undefined}
        {...moves}
        onMouseEnter={() => live.current.onPrefetch(c.id)}
        onPointerDown={() => live.current.onPrefetch(c.id)}
        onFocus={() => live.current.onPrefetch(c.id)}
        onClick={() => markOpen(c.id)}
        onContextMenu={menu.onContextMenu}
        onKeyDown={keysInTurn(moves.onKeyDown, menu.onKeyDown)}
      >
        {personal ? (
          <GroupFace agentIds={c.agentIds ?? []} count={c.agentCount} />
        ) : (
          <>
            <Icon
              name={c.voice ? "volume" : c.visibility === "private" ? "lock" : "channel"}
              className="sidebar__channel-icon"
            />
            <span className="sidebar__channel-abbr" aria-hidden="true">
              {channelInitials(c.name)}
            </span>
          </>
        )}
        <RowLabel whole={personal ? c.name : `#${c.name}`}>{c.name}</RowLabel>
        {mentions > 0 ? <UnreadCount count={mentions} mentions /> : opts.top && !unread && <PinnedMark />}
      </Link>
    );
    // A voice channel: who is in its call, under its row.
    const withRoster = (row: ReactNode) =>
      c.voice ? (
        <Fragment key={c.id}>
          {row}
          <VoiceRoster channelId={c.id} />
        </Fragment>
      ) : (
        row
      );
    // On hover or focus, like Discord's invite and settings: who manages the channel adds members or opens its details.
    if (plain) return withRoster(link);
    const openIt = (ask: "details" | "add") => () => {
      requestChannelDetails(c.id, ask);
      void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId, channelId: c.id } });
    };
    return withRoster(
      <div key={c.id} className="sidebar__row" data-unread={unread} data-acts={2} {...outer}>
        {link}
        <span className="sidebar__row-acts">
          <RowAction icon="personAdd" label={t("shell.sidebarMenu.addMembers")} onClick={openIt("add")} />
          <RowAction icon="cog" label={t("shell.sidebarMenu.channelSettings")} onClick={openIt("details")} />
        </span>
      </div>,
    );
  };
  /** Canais' own rows: a personal workspace's favorite conversations on top, then the rest, evenly spaced. */
  const looseRows = () => {
    const { top, rest } = splitPinned(loose, pinned, (c) => c.id);
    return [...top.map((c) => row(c, { top: true })), ...rest.map((c) => row(c))];
  };
  const stepSection = (id: string, delta: -1 | 1) =>
    save((now) => moveSectionBy(now, id, delta, (other) => shown.some((s) => s.id === other)));
  /** A section's header menu: rename, move, delete. */
  const sectionMenu = (s: SidebarChannelSection): MenuEntry[] => {
    const i = shown.findIndex((x) => x.id === s.id);
    return [
      { kind: "header", label: s.name },
      { kind: "item", id: "rename", label: t("sidebarSections.rename"), icon: "edit", run: () => setRenaming(s.id) },
      {
        kind: "item",
        id: "move-up",
        label: t("contextMenu.moveUp"),
        icon: "chevronUp",
        disabled: i <= 0,
        run: () => stepSection(s.id, -1),
      },
      {
        kind: "item",
        id: "move-down",
        label: t("contextMenu.moveDown"),
        icon: "chevronDown",
        disabled: i >= shown.length - 1,
        run: () => stepSection(s.id, 1),
      },
      { kind: "separator" },
      {
        kind: "item",
        id: "delete",
        label: t("sidebarSections.delete"),
        icon: "trash",
        danger: true,
        run: () => save((now) => removeSection(now, s.id)),
      },
    ];
  };

  return {
    channels,
    others: all.filter((c) => !channels.includes(c)),
    looseRows,
    row,
    loose: zone(LOOSE),
    /** The part the agents in no section sit in takes one dragged out of a section; undefined with no section. */
    looseAgents: shown.length > 0 ? zone(LOOSE_AGENTS) : undefined,
    holdsAgent: (agentId: string) => sectioned.has(favoriteKey("agent", agentId)),
    ownPlace,
    sections: shown.map((s) => ({
      ...s,
      rows: s.items.map((i) => i.row()),
      agentRows: s.items.flatMap((i) => (i.agent ? [i.row()] : [])),
      unread: s.items.reduce((n, i) => n + i.unread, 0),
      agentUnread: s.items.reduce((n, i) => n + (i.agent ? i.unread : 0), 0),
      head: zone(`${SECTION_KEY}${s.id}`) as HTMLAttributes<HTMLDivElement>,
      menu: () => sectionMenu(s),
      onKeyDown: (e: ReactKeyboardEvent) => {
        const step = moveStep(e);
        if (!step) return;
        e.preventDefault();
        stepSection(s.id, step);
      },
    })),
    renaming,
    rename: (id: string, name: string | null) => {
      setRenaming(null);
      if (name !== null) save((now) => renameSection(now, id, name));
    },
  };
}

/** A section's name, typed in place on its header: Enter or leaving it keeps it, Esc keeps the one it had. */
function SectionNameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input
      ref={ref}
      className="sidebar__section-name"
      defaultValue={name}
      maxLength={SIDEBAR_SECTION_NAME_MAX}
      aria-label={t("sidebarSections.nameLabel")}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(e.currentTarget.value);
        else if (e.key === "Escape") {
          e.stopPropagation();
          finish(null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

/**
 * Canais (ADR 0080, ADR 0260): the channels in none of the person's sections, then each section, closed sections
 * keeping their unread channels and the open one in sight (CSS).
 */
function SidebarChannels({
  rows,
  all,
  loading,
  sections,
  onNewChannel,
  headProps,
  addEntries,
}: {
  rows: ReturnType<typeof useChannelSections>;
  all: Channel[];
  loading: boolean;
  sections: ReturnType<typeof useSidebarSections>;
  onNewChannel: () => void;
  /** A personal workspace's "Canais" header: the part's own menu (its place in the sidebar). */
  headProps?: HTMLAttributes<HTMLDivElement>;
  /** What "Canais"' + creates. */
  addEntries: MenuEntry[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const mayCreate = can(org, "create_channels");
  const others = rows.others;
  // Closed, Canais hides my sections with it, so its count has their agents' messages too.
  const mentions =
    rows.channels.reduce((n, c) => n + (c.isMember ? (c.mentionCount ?? 0) : 0), 0) +
    rows.sections.reduce((n, s) => n + s.agentUnread, 0);
  return (
    <>
      <SidebarSection
        id="channels"
        // A personal workspace's are its group conversations (ADR 0159).
        label={t(modeKey(org, "shell.channels"))}
        sections={sections}
        className="sidebar__section--part"
        headProps={headProps}
        summary={mentions > 0 && <UnreadCount count={mentions} mentions />}
        action={<SectionAdd label={t(modeKey(org, "shell.sidebarMenu.addToChannels"))} entries={addEntries} />}
        // A channel dragged here leaves its section.
        drop={rows.sections.length > 0 ? rows.loose : undefined}
      >
        {loading && <SidebarSkeleton count={3} label={t("common.loadingList")} />}
        {rows.looseRows()}
        {/* A personal workspace with no group conversation yet (ADR 0159): a row to create the first; after it, the
            header's + does. */}
        {isPersonal(org) && mayCreate && !loading && all.length === 0 && (
          <button type="button" className="sidebar__item sidebar__new-channel" onClick={onNewChannel}>
            <Icon name="plus" className="sidebar__channel-icon" />
            <RowLabel>{t("shell.sidebarMenu.newChannelPersonal")}</RowLabel>
          </button>
        )}
        {others.length > 0 && (
          <Menu
            label={t(modeKey(org, "shell.otherChannels"))}
            trigger={
              <button type="button" className="sidebar__item" data-kind="channel">
                <Icon name="lock" />
                <RowLabel>{t(modeKey(org, "shell.otherChannels"))}</RowLabel>
                <CountChip className="sidebar__count">{others.length}</CountChip>
              </button>
            }
          >
            {others.map((c) => (
              <MenuItem
                key={c.id}
                icon="lock"
                onSelect={() =>
                  void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: c.id } })
                }
              >
                {c.name}
              </MenuItem>
            ))}
          </Menu>
        )}
      </SidebarSection>
      {rows.sections.map((s) => {
        const id = `section:${s.id}` as const;
        const closedCount = sections.isOpen(id) ? 0 : s.unread;
        return (
          <SidebarSection
            key={s.id}
            id={id}
            label={s.name}
            sections={sections}
            className="sidebar__section--category"
            headProps={{ ...s.head, ...entityMenu(s.menu) }}
            toggleProps={{ onKeyDown: s.onKeyDown, "aria-keyshortcuts": "Alt+Shift+ArrowUp Alt+Shift+ArrowDown" }}
            title={
              rows.renaming === s.id ? (
                <SectionNameField name={s.name} onDone={(name) => rows.rename(s.id, name)} />
              ) : undefined
            }
            action={closedCount > 0 && <UnreadCount count={closedCount} mentions />}
            drop={s.head}
          >
            {s.rows}
          </SidebarSection>
        );
      })}
    </>
  );
}

/**
 * More: the tools the person keeps out of the list, in a panel beside the sidebar (so nothing below moves), one line
 * each, then "Personalizar a barra lateral". The one opened from it stays in sight under it (CSS shows only the active
 * row).
 */
function MoreTools({
  items,
  row,
  countOf,
  onCustomize,
  home = false,
  tile = false,
}: {
  items: SidebarItem[];
  row: (id: SidebarItem) => ReactNode;
  countOf: (id: SidebarItem) => ReactNode;
  onCustomize: () => void;
  /** At a personal workspace's end (ADR 0159): Início and Go to open its list, and it opens upward. */
  home?: boolean;
  /** A tile of a team's tool column (ADR 0260). */
  tile?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        label={t("shell.more")}
        side="right"
        align={home ? "end" : "start"}
        className="sidebar__more-menu"
        trigger={
          tile ? (
            <button ref={trigger} type="button" className="sidebar__tile sidebar__more" aria-label={t("shell.more")}>
              <Icon name="more" />
            </button>
          ) : (
            <button ref={trigger} type="button" className="sidebar__item sidebar__more">
              <Icon name="more" />
              <RowLabel>{t("shell.more")}</RowLabel>
              <Icon name="chevronRight" size={16} className="sidebar__more-chevron" />
            </button>
          )
        }
      >
        {home && (
          <>
            <Link
              to="/org/$orgId/home"
              params={{ orgId: org.id }}
              className="ac-menu__item sidebar__more-item"
              onClick={() => setOpen(false)}
            >
              <Icon name="home" />
              <span className="ac-menu__label">{t("shell.home")}</span>
            </Link>
            <button
              type="button"
              className="ac-menu__item sidebar__more-item"
              onClick={() => {
                setOpen(false);
                openPalette();
              }}
            >
              <Icon name="search" />
              <span className="ac-menu__label">{t("palette.jump")}</span>
              <span className="sidebar__goto-keys" aria-hidden="true">
                <Kbd>{modKey()}</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>
            <div className="ac-menu__separator" aria-hidden="true" />
          </>
        )}
        {items.map((id) => (
          <Link
            key={id}
            to={SIDEBAR_TOOLS[id].to}
            params={{ orgId: org.id }}
            className="ac-menu__item sidebar__more-item"
            onClick={() => setOpen(false)}
          >
            <Icon name={SIDEBAR_TOOLS[id].icon} />
            <span className="ac-menu__label">{t(`shell.${id}`)}</span>
            {countOf(id)}
          </Link>
        ))}
        <div className="ac-menu__separator" aria-hidden="true" />
        <button
          type="button"
          className="ac-menu__item sidebar__more-item"
          onClick={() => {
            setOpen(false);
            // Closing the dialog brings focus back to More, not to this line, gone with the panel.
            trigger.current?.focus();
            onCustomize();
          }}
        >
          <Icon name="sliders" />
          <span className="ac-menu__label">{t("shell.customizeSidebar")}</span>
        </button>
      </Popover>
      <div className="sidebar__more-active">{items.map(row)}</div>
    </>
  );
}

/** A small pin at a pinned row's end, in place of its hover buttons. */
function PinnedMark() {
  const { t } = useTranslation();
  return (
    <span className="sidebar__item-meta sidebar__pinned" role="img" aria-label={t("sidebarFavorites.marked")}>
      <Icon name="pin" size={14} />
    </span>
  );
}

/**
 * An agent's row (its row is its DM). While it works its face moves and wears its aura, and nothing else on the row
 * changes (ADR 0260 §7): what it is on, for whom and how long is in the row's title, workspace-wide (its work for me,
 * ADR 0084 addendum of 2026-11-13). The person's list style (`listStyleOf`): `detailed`, the phone's home, its role as a
 * tag and the time over its last message (or what it is on, why it is out, what it waits for); `compact`, one line, its
 * role as a tag at the end. `drag`: its place among the favorites.
 * `live`: it works, waits or wrote to me. `rail`: the icon rail, which hides its lines.
 */
function AgentRow({
  agent: a,
  arrival,
  unread,
  waitingFor,
  noInternet,
  live,
  waitsOnMe,
  dm,
  onPrefetch,
  onOpen,
  drag,
  entries,
  rail = false,
}: {
  agent: Agent;
  /** Its marks while it lands in the sidebar (`arrivalProps`). */
  arrival?: ReturnType<typeof arrivalProps>;
  unread: number;
  /** The offline computer it waits for (its brain runs there). */
  waitingFor?: string;
  /** Its computer has no internet now (`noInternetAgents`). */
  noInternet?: "offline" | "reconnecting";
  live?: boolean;
  /** It waits on me: a closed section keeps its row in sight. */
  waitsOnMe?: boolean;
  /** Its own DM, for its last message and any return scheduled here. */
  dm?: DirectMessage;
  onPrefetch: () => void;
  onOpen: () => void;
  drag?: HTMLAttributes<HTMLAnchorElement>;
  /** Its menu's own items here: the sections it may move to. */
  entries?: () => MenuEntry[];
  rail?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const [state, workingIn] = useStreams((st) => [agentStateIn(st, a.id), agentWorkingIn(st, a.id)] as const);
  // Its presence from its work and its line (ADR 0084): the badge on its face, both in the row's title (no emoji in
  // the list: the line shows where the agent is opened).
  const shown = useAgentPresence(a.id);
  const work = workForConversation(shown?.work, dm?.channelId);
  // At work: a run this tab hears, or its work for me anywhere (work handed off in two agents' DM too).
  const busy = (state !== "idle" && !waitingFor && !noInternet) || work?.state === "working";
  // Background work's minutes move with the anchor's line, every half minute; its work's every minute.
  const clock = useNow(shown?.line?.kind === "work" || work !== null, work ? WORK_TICK_MS : 30_000);
  const word = shown ? agentFaceWord(t, shown.presence) : null;
  const line = agentLine(t, shown?.line ?? null, i18n.language);
  const dir = useDirectory(org.id);
  const channelList = useChannels(org.id).data;
  const here = workingIn ? channelList?.find((c) => c.id === workingIn)?.name : undefined;
  const channelName = (id: string) => channelList?.find((c) => c.id === id)?.name;
  const out = shown?.presence === "out" && line ? line.text : null;
  // Under its name: for whom or where it works, what it waits on, and for how long; a return it set comes after why it
  // is out.
  const doing =
    work?.state === "later" && out
      ? null
      : workLine(t, i18n.language, work, { agentName: (id) => dir.agentById.get(id)?.name, channelName }, clock);
  const navigate = useNavigate();
  const agentEntries = useAgentMenu();
  const rowMenu = entityMenu(() => agentEntries(a, entries?.(), undefined, true));
  // Its owner and who manages it (ADR 0085 addendum of 2026-11-17): its settings on hover, like a channel's.
  const edits = managesAgent(a) || ownsAgentAs(a, me.user.id, dir.rolesOf(me.user.id));
  // Working: its face wears its aura (what it is on is in the row's title), so the row never changes height; the aura
  // says it, so the face's "working" badge steps aside.
  const working = busy || shown?.line?.kind === "work" || shown?.presence === "working";
  const now = busy
    ? here
      ? t("sidebarAgents.workingIn", { channel: here })
      : state !== "idle"
        ? t(`sky.busy.${state}`)
        : agentFaceWord(t, "working")
    : working
      ? line?.text
      : undefined;
  // Its role (the agent's fixed label), or whose it is when it doesn't answer me (`agentListTag`); "IA" with none.
  const role = agentListTag(t, a, { person: (id) => dir.memberById.get(id)?.name, role: dir.roleName });
  const tag = role || t("sidebarDms.agentTag");
  // What it does, whole ("Working · helping Ada · #sales · 22 min"): the line under the name
  // says the status alone, shorter when short of room.
  const place = work?.forAgentId && work.channelId ? (work.channelName ?? channelName(work.channelId)) : undefined;
  const doingTitle = doing
    ? [upperFirst(doing.text, i18n.language), doing.place, place && `#${place}`, doing.time].filter(Boolean).join(" · ")
    : null;
  const waitTip = waitingFor
    ? t("outage.sidebar.tip", { name: waitingFor })
    : noInternet
      ? noInternetTip(t, noInternet)
      : null;
  const list = listStyleOf(org.chatPrefs);
  const lastLine = useLastLine(dm?.lastMessage);
  // Its tip says one line the row doesn't show: its name, its role and the detailed list's line are on it (said whole
  // in the tip when cut, `data-tip-whole`), its presence on its face's badge. The compact list and the rail show no
  // line: there its status (what it does, why it is out, what it waits for); the detailed one, while its line is its
  // last message, where it works now or its own line.
  // In a call, that is what it does: said over its work, as in the members column.
  const inCall = useInCallLine("agent", a.id);
  const status = inCall ?? doingTitle ?? out ?? waitTip;
  const tip = list === "detailed" && !rail ? (status ? null : (now ?? line?.text)) : (status ?? now ?? line?.text);
  const count = useFaceCount(unread);
  const presence = working && shown?.presence === "working" ? null : (shown?.presence ?? null);
  // A count on its face covers its presence badge: then the tip says it.
  const covered = count.badge && presence ? word : null;
  const rowTitle = [covered, tip].filter(Boolean).join(" · ") || undefined;
  const asleep = isOutOfOffice(shown?.line);
  const avatarState =
    waitingFor || noInternet
      ? "idle"
      : state === "idle"
        ? working
          ? "thinking"
          : asleep
            ? "sleeping"
            : "idle"
        : state;
  const face = (
    <AgentAvatar
      agentId={a.id}
      name={a.name}
      size="sm"
      running={working}
      presence={presence}
      presenceLabel={word ?? undefined}
      badge={count.badge}
      asleep={asleep}
      state={avatarState}
      {...(waitingFor || noInternet ? { expression: "closed" as const } : {})}
    />
  );
  return (
    <div
      className="sidebar__row"
      data-agent-row={a.id}
      data-live={live || work?.state === "later" || undefined}
      data-waits-on-me={waitsOnMe || undefined}
      data-acts={edits ? 1 : undefined}
      {...arrival}
    >
      <Link
        onContextMenu={rowMenu.onContextMenu}
        to="/org/$orgId/dm/agent/$agentId"
        params={{ orgId: org.id, agentId: a.id }}
        className={cx("sidebar__item", list === "detailed" ? "sidebar__item--lines" : "sidebar__item--line")}
        title={rowTitle && upperFirst(rowTitle, i18n.language)}
        onMouseEnter={onPrefetch}
        onPointerDown={onPrefetch}
        onFocus={onPrefetch}
        onClick={onOpen}
        data-unread={unread > 0}
        data-busy={busy}
        data-presence={shown?.presence}
        {...drag}
        onKeyDown={keysInTurn(drag?.onKeyDown, rowMenu.onKeyDown)}
      >
        {face}
        {list === "detailed" ? (
          <ListLines
            name={a.name}
            tag={tag}
            time={lastLine?.time}
            line={
              inCall ? (
                <InCallLine text={inCall} className="sidebar__preview" />
              ) : doing ? (
                <AgentWorkLine
                  line={doing}
                  className="sidebar__preview"
                  whole={(doing.place || place) && doingTitle ? doingTitle : undefined}
                />
              ) : out ? (
                <span className="sidebar__preview" data-tip-whole="">
                  {out}
                </span>
              ) : waitTip ? (
                <span className="sidebar__preview" data-tip-whole="">
                  {waitTip}
                </span>
              ) : (
                lastLineOf(lastLine)
              )
            }
          />
        ) : (
          <>
            <RowName name={a.name} tag={tag} />
            {count.end}
          </>
        )}
        {/* What it is on, for screen readers, after its name (the aura before it says it to the eye). */}
        {working && (state === "idle" && doingTitle ? doingTitle : now) && (
          <span className="ac-visually-hidden">{state === "idle" && doingTitle ? doingTitle : now}</span>
        )}
        {count.words}
      </Link>
      {edits && (
        <span className="sidebar__row-acts">
          <RowAction
            icon="cog"
            label={t("shell.sidebarMenu.agentSettings", { name: a.name })}
            onClick={() => {
              if (requestAgentPanel(a.id, "settings")) return;
              onOpen();
              void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: a.id } });
            }}
          />
        </span>
      )}
    </div>
  );
}

/**
 * The team's right hand (ADR 0137), always the first row of Agents, a plain row like any agent's: its face, its name
 * over its label as a tag ("your right hand") and its DM's unread count. It opens the person's DM with it. Never
 * sorted, pinned, dragged or hidden; a closed AGENTES still shows it.
 */
function RightHandRow({
  agent: a,
  unread,
  last,
  onPrefetch,
  onOpen,
}: {
  agent: Agent;
  unread: number;
  /** Its DM's last message, under its name in the detailed list. */
  last?: DirectMessage["lastMessage"];
  onPrefetch: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const shown = useAgentPresence(a.id);
  const label = t("rightHand.label");
  const list = listStyleOf(org.chatPrefs);
  const lastLine = useLastLine(last);
  const count = useFaceCount(unread);
  const word = shown ? agentFaceWord(t, shown.presence) : undefined;
  const inCall = useInCallLine("agent", a.id);
  // Its name and label are on the row (said whole in its tip when cut, `RowName`), its presence on its face's badge,
  // unless a count covers it: then the tip says it.
  return (
    <Link
      to="/org/$orgId/dm/agent/$agentId"
      params={{ orgId: org.id, agentId: a.id }}
      className={cx("sidebar__item", list === "detailed" ? "sidebar__item--lines" : "sidebar__item--line")}
      title={
        [count.badge && shown?.presence !== "working" ? word : null, list === "detailed" ? null : inCall]
          .filter(Boolean)
          .join(" · ") || undefined
      }
      onMouseEnter={onPrefetch}
      onPointerDown={onPrefetch}
      onFocus={onPrefetch}
      onClick={onOpen}
      data-unread={unread > 0}
      data-right-hand=""
    >
      {/* At work, in its aura (ADR 0084 §26): its "working" badge steps aside for it. */}
      <AgentAvatar
        agentId={a.id}
        name={a.name}
        size="sm"
        running={shown?.presence === "working"}
        presence={shown?.presence === "working" ? null : (shown?.presence ?? null)}
        presenceLabel={word}
        badge={count.badge}
      />
      {list === "detailed" ? (
        <ListLines
          name={a.name}
          tag={label}
          time={lastLine?.time}
          line={inCall ? <InCallLine text={inCall} className="sidebar__preview" /> : lastLineOf(lastLine)}
        />
      ) : (
        <>
          <RowName name={a.name} tag={label} />
          {count.end}
        </>
      )}
      {count.words}
    </Link>
  );
}

/** A person under "Mensagens diretas": their face with its presence badge, the name; their line in the title (ADR 0084). */
function PersonRow({
  member: m,
  unread,
  last,
  onPrefetch,
  onOpen,
  rowProps,
}: {
  member: Member;
  unread: number;
  /** Our DM's last message, under the name in the detailed list. */
  last?: DirectMessage["lastMessage"];
  onPrefetch: () => void;
  onOpen: () => void;
  /** Its place among the favorites: dragging and Alt+Shift+↑/↓. */
  rowProps?: HTMLAttributes<HTMLAnchorElement>;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const shown = usePersonPresence(m.userId);
  const word = shown ? t(`presence.${shown.presence}`) : null;
  const line = shown?.status ? personLine(shown.status) : null;
  const personEntries = usePersonMenu();
  const menu = entityMenu(() => personEntries(m));
  const list = listStyleOf(org.chatPrefs);
  const lastLine = useLastLine(last);
  const count = useFaceCount(unread);
  return (
    <Link
      onContextMenu={menu.onContextMenu}
      to="/org/$orgId/dm/person/$userId"
      params={{ orgId: org.id, userId: m.userId }}
      className={cx("sidebar__item", list === "detailed" ? "sidebar__item--lines" : "sidebar__item--line")}
      // Their own line, the one thing about them the row doesn't show; their presence is their face's badge, unless a
      // count covers it.
      title={
        [count.badge && shown ? word : null, line ? [line.emoji, line.text].filter(Boolean).join(" ") : null]
          .filter(Boolean)
          .join(" · ") || undefined
      }
      data-unread={unread > 0}
      data-presence={shown?.presence}
      onMouseEnter={onPrefetch}
      onPointerDown={onPrefetch}
      onFocus={onPrefetch}
      onClick={onOpen}
      {...rowProps}
      onKeyDown={keysInTurn(rowProps?.onKeyDown, menu.onKeyDown)}
    >
      <Avatar
        name={m.name}
        size="sm"
        imageUrl={m.image}
        presence={shown?.presence ?? null}
        presenceLabel={word ?? undefined}
        badge={count.badge}
      />
      {list === "detailed" ? (
        <ListLines name={m.name} time={lastLine?.time} line={lastLineOf(lastLine)} />
      ) : (
        <>
          <RowLabel>{m.name}</RowLabel>
          {count.end}
        </>
      )}
      {count.words}
    </Link>
  );
}

/** An invitation not accepted yet (ADR 0260 §5): the invited address, a quiet "Convite enviado", no conversation yet. */
function InviteRow({ email }: { email: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <Link
      to="/org/$orgId/settings/$section"
      params={{ orgId: org.id, section: "members" }}
      className="sidebar__item sidebar__invite"
    >
      <Avatar name={email} size="sm" />
      <RowLabel>{email}</RowLabel>
      <span className="sidebar__kind ac-tag">{t("sidebarDms.invited")}</span>
    </Link>
  );
}

/** Convidar pessoas, Novo agente: a row like the people's, an empty face with a plus where a face would be. */
/** A DM's last message as the detailed list says it: when, its words, and "You:" before mine. */
function useLastLine(last: DirectMessage["lastMessage"] | undefined) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  if (!last) return null;
  const mine = last.mine ?? (last.authorType === "person" && last.authorId === me.user.id);
  return {
    time: listTime(t, i18n.language, last.createdAt),
    text: previewBody(t, last.body, last.meta ?? null, last.mediaKind, last.threadId),
    lead: mine ? upperFirst(t("common.you"), i18n.language) : null,
  };
}

/** The last message under a name ("You: …" when it is mine). */
const lastLineOf = (last: ReturnType<typeof useLastLine>) =>
  last && (
    <span className="sidebar__preview" data-tip-whole="">
      {last.lead && <span className="sidebar__preview-lead">{`${last.lead}: `}</span>}
      {last.text}
    </span>
  );

function AddRow({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button type="button" className="sidebar__item sidebar__new-agent" onClick={onClick}>
      <span className="sidebar__new-agent-face" aria-hidden="true">
        <Icon name={icon} size={16} />
      </span>
      <RowLabel>{label}</RowLabel>
    </button>
  );
}

/**
 * A DM's unread count. In the detailed list, on its face's corner in the presence badge's place (its presence stays in
 * the row's title); the face is hidden from screen readers, so `words`, in the row, says it. The compact list's 24px
 * face is too small to hold "99+": there it ends the row (`end`).
 */
function useFaceCount(count: number) {
  const { t } = useTranslation();
  const { org } = useOrg();
  if (count <= 0) return { badge: undefined, words: null, end: null };
  if (listStyleOf(org.chatPrefs) !== "detailed")
    return { badge: undefined, words: null, end: <UnreadCount count={count} /> };
  return {
    badge: <CountBadge className="sidebar__face-count">{badgeCount(count)}</CountBadge>,
    words: <span className="ac-visually-hidden">{t("shell.unread", { count })}</span>,
    end: null,
  };
}

/**
 * The number on a row: in red what calls on me (a DM's unread messages; in a channel, mentions of me and replies in
 * threads I follow), as Discord counts; elsewhere other unread in the kit's neutral count (`quiet`).
 */
export function UnreadCount({
  count,
  mentions = false,
  quiet = false,
}: {
  count: number;
  mentions?: boolean;
  quiet?: boolean;
}) {
  const { t } = useTranslation();
  const props = {
    role: "img",
    "aria-label": t(mentions ? "shell.unreadForYou" : "shell.unread", { count }),
    children: badgeCount(count),
  };
  return quiet ? (
    <CountChip className="sidebar__unread sidebar__unread--quiet" {...props} />
  ) : (
    <CountBadge className="sidebar__unread" {...props} />
  );
}

/** Mints the person's link to the referral service and leaves for it (ADR 0192), as `useOpenBilling` does. */
function useOpenReferrals() {
  const { t } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const router = useRouter();
  return useMutation({
    mutationFn: () => api.account.referralsLink(router.state.location.pathname),
    onSuccess: ({ url }) => navigateAway(url),
    onError: () => toast.show(t("referrals.failed"), "error"),
    meta: { silent: true },
  });
}

/** The chevron belongs to the name, clear of the card's other buttons. The same spot closes the menu. */
function MenuName({ children, up = false }: { children: ReactNode; up?: boolean }) {
  return (
    <span className="sidebar__menu-name">
      {children}
      <Icon name={up ? "chevronUp" : "chevronDown"} size={16} tone="muted" />
    </span>
  );
}

function HeaderMenuName({ name, open }: { name: string; open: boolean }) {
  return (
    <MenuName up={open}>
      <span className="sidebar__org-name" data-tip-whole={open ? undefined : ""}>
        {name}
      </span>
    </MenuName>
  );
}

/**
 * The account button: in a team's workspace your face with your presence badge, a tile at the tool column's foot, its
 * menu opening on its right with you on top (your face, your name and your line or how you appear), which opens your
 * profile (your photo is in it). Then your status (how you appear, or what you're up to), your settings (Configurações ›
 * Sua conta, and in the desktop app this computer's) and signing out, one line each. Your AI accounts are in Configurações › Uso, not here. Deleting the account starts at
 * the bottom of Sua conta, not here beside Sair, where a slip would open it. It and adding a password keep their dialogs
 * here, in the address (`?account=delete`, `?account=password`) on any page: adding a password may ask for a sign-in
 * again, which comes back.
 *
 * In a personal workspace (`personal`, ADR 0159) it is the sidebar's top row (face, name and ▾, no foot) and its menu,
 * opening down over it as a team's workspace menu does over its header, also holds what the workspace menu held for one
 * person: Your account, Settings and the person's workspaces. Mounted once either way: the dialogs live here.
 */
function AccountMenu({ personal = false, rail = false }: { personal?: boolean; rail?: boolean }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const navigate = useNavigate();
  const saveStatus = useSaveStatus();
  const [profile, setProfile] = useState(false);
  const [phone, setPhone] = useState(false);
  const [account, setAccount] = useOpenParam("account");
  const [statusOpen, setStatusOpen] = useState(false);
  const mounted = {
    profile: useEverTrue(profile),
    phone: useEverTrue(phone),
    email: useEverTrue(account === "email"),
    password: useEverTrue(account === "password"),
    delete: useEverTrue(account === "delete"),
  };
  // The app's "Show QR code" for this server (Settings › Server on this {{device}}, ADR 0265).
  useEffect(() => {
    if (takePhoneAsk()) setPhone(true);
    return onPhoneAsk(() => {
      takePhoneAsk();
      setPhone(true);
    });
  }, []);
  // Forgot password › Continue on this Mac (ADR 0158): signed in now, the new password it came for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the account menu mounts
  useEffect(() => {
    if (sessionStore.get(STORAGE_KEYS.newPasswordAsk) !== "1") return;
    sessionStore.remove(STORAGE_KEYS.newPasswordAsk);
    setAccount("password");
  }, []);
  // How you appear to yourself, read as the members column reads it (hidden stays hidden), and your line.
  const shown = usePersonPresence(me.user.id);
  const picked = shown?.person.availability;
  const presence = shown?.presence ?? null;
  const presenceWord = presence ? t(`presence.${presence}`) : undefined;
  const availability = picked ?? availabilityOf(shown?.presence);
  // In a call, your row in the menu says so in place of your line, as long as it lasts.
  const inCall = useCallState((s) => s.status === "connected" || s.status === "reconnecting") && !personal;
  const line = shown?.status && !inCall ? personLine(shown.status) : null;
  // Under your name: your line, or how you appear (Disponível, Ocupado, Ausente, Oculto) when you wrote none, as the
  // members column says it (`presenceLine`, ADR 0084).
  const lineWord = inCall ? t("call.voice.status") : presence ? presenceLine(t, presence) : undefined;
  const who = [me.user.name, line?.text ?? lineWord].filter(Boolean).join(" · ");

  const { signOut } = useSignOut();
  const referrals = useAuthConfig().data?.referralsUrl;
  const openReferrals = useOpenReferrals();
  const serverHere = useLocalServerHere();
  const openSettings = (section?: SettingsSection) =>
    void (section
      ? navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } })
      : navigate({ to: "/org/$orgId/settings", params: { orgId: org.id } }));
  // A dialog opens once the menu is gone and focus is back on this row, so closing the dialog lands here too.
  const afterMenu = useRef<(() => void) | null>(null);
  const openAfter = (open: () => void, load?: () => Promise<unknown>) => () => {
    // Fetch only the chosen editor while the menu closes. The dialog's render reuses the import or retries it.
    void load?.().catch(() => undefined);
    afterMenu.current = open;
  };
  // How you appear, then what you're up to: the dialog, with your line in it when you wrote one (it shows on top).
  const statusChoices = (
    <>
      <MenuRadioGroup
        label={t("presence.appearAs")}
        value={availability}
        onValueChange={(v) => v !== availability && saveStatus({ availability: v as Availability })}
        options={AVAILABILITIES.map((a) => ({
          value: a,
          label: t(`presence.${presenceOfAvailability(a)}`),
          leading: <PresenceBadge presence={presenceOfAvailability(a)} size="lg" ring={false} />,
        }))}
      />
      <MenuSeparator />
      <MenuItem icon="message" onSelect={openAfter(() => setStatusOpen(true))}>
        {t("presence.placeholder")}
      </MenuItem>
    </>
  );

  const face = <MyFace size="sm" className="sidebar__me-face" presence={presence} presenceLabel={presenceWord} />;

  return (
    <>
      <Menu
        // A personal workspace's top row: the menu comes down over it, the sky from the menu's top, as over a team's
        // header. A team's face tile: the menu on its right, ending on the tile's foot.
        side={personal ? "bottom" : "right"}
        align={personal ? "start" : "end"}
        className="profile-menu"
        grow
        head={
          personal && (
            <span className={cx("workspace-menu__face", rail && "workspace-menu__face--rail")}>
              <MenuSky />
              {face}
              <span className="sidebar__org-text">
                <HeaderMenuName name={me.user.name} open />
              </span>
            </span>
          )
        }
        onClosed={() => {
          afterMenu.current?.();
          afterMenu.current = null;
        }}
        trigger={
          personal ? (
            // On top, as the workspace's header is in a team's: the face (how you appear on it) and the name.
            <Button
              variant="bare"
              className="sidebar__org-button sidebar__org-button--me"
              aria-label={`${t("shell.account")}: ${who}`}
              // Your line, which the row doesn't show: on the rail, whose button it is too.
              title={rail ? who : line?.text}
            >
              {face}
              <span className="sidebar__org-text">
                <HeaderMenuName name={me.user.name} open={false} />
              </span>
            </Button>
          ) : (
            // Your face alone, a tile as the column's others: your name and your line in its tip.
            <Button
              variant="bare"
              className="sidebar__tile sidebar__me-tile"
              aria-label={`${t("shell.account")}: ${who}`}
              title={who}
            >
              {face}
            </Button>
          )
        }
      >
        {!personal && (
          <>
            {/* You, as the people lists show you: your profile (Editar perfil) opens from here. */}
            <MenuItem
              mark={<MyFace size="xs" presence={presence} presenceLabel={presenceWord} />}
              description={line ? <StatusLine emoji={line.emoji} text={line.text} /> : lineWord}
              onSelect={openAfter(() => setProfile(true), ProfileDialog.load)}
            >
              {me.user.name}
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuSub icon="smile" label={t("presence.setStatus")}>
          {statusChoices}
        </MenuSub>
        {personal && (
          <MenuItem icon="edit" onSelect={openAfter(() => setProfile(true), ProfileDialog.load)}>
            {t("shell.editProfile")}
          </MenuItem>
        )}
        {personal && (
          <MenuItem icon="person" onSelect={() => openSettings("account")}>
            {t("settings.section.account")}
          </MenuItem>
        )}
        {/* In a personal workspace: every section, what a team's workspace menu opens. In a team's: Your account. */}
        <MenuItem icon="settings" onSelect={() => openSettings(personal ? undefined : "account")}>
          {t("shell.settings")}
        </MenuItem>
        {/* A team's sidebar has no gear: this computer's settings, which the desktop app opens, are here. */}
        {!personal && desktopHasSettingsLayer() && (
          <MenuItem icon="computerMac" onSelect={() => void openThisDeviceSettings().catch(() => {})}>
            {serverHere ? t("sidebarColumn.settingsServer") : t("sidebarColumn.settingsDevice")}
          </MenuItem>
        )}
        {referrals && (
          <MenuItem icon="coin" disabled={openReferrals.isPending} onSelect={() => openReferrals.mutate()}>
            {t("referrals.open")}
          </MenuItem>
        )}
        {/* What a sign-in page's code points to: one click from the name, not three pages deep (ADR 0265). */}
        <MenuItem icon="phone" onSelect={openAfter(() => setPhone(true), OpenOnPhoneDialog.load)}>
          {t("openOnPhone.title")}
        </MenuItem>
        {import.meta.env.DEV && (
          <MenuItem icon="grid" onSelect={() => void navigate({ to: "/dev/gallery" })}>
            {t("shell.gallery")}
          </MenuItem>
        )}
        {personal && (
          <>
            <MenuSeparator />
            <MenuWorkspaces />
          </>
        )}
        <MenuSeparator />
        <MenuItem icon="arrowRight" danger onSelect={() => void signOut()}>
          {t("auth.signOut")}
        </MenuItem>
      </Menu>
      <SetStatusDialog open={statusOpen} onClose={() => setStatusOpen(false)} />
      <Suspense fallback={null}>
        {mounted.profile && <ProfileDialog open={profile} onClose={() => setProfile(false)} />}
        {mounted.phone && (
          <OpenOnPhoneDialog
            open={phone}
            onClose={() => setPhone(false)}
            onAddPassword={() => {
              setPhone(false);
              setAccount("password");
            }}
          />
        )}
        {mounted.email && <EmailDialog open={account === "email"} onClose={() => setAccount(null)} />}
        {mounted.password && <AddPasswordDialog open={account === "password"} onClose={() => setAccount(null)} />}
        {mounted.delete && <DeleteAccountDialog open={account === "delete"} onClose={() => setAccount(null)} />}
      </Suspense>
    </>
  );
}

/**
 * A workspace in your lists of them (ADR 0159): a personal one of yours is you, by your photo and your name, as its
 * sidebar shows you; with more than one, your photo and each one's own name (the same name on each would tell them
 * apart by nothing). Any other (a team's, or a personal one shared with you, whose face would be someone else's) by its
 * mark and its name.
 */
function useWorkspaceLook() {
  const { me } = useOrg();
  const mine = (id: string) => {
    const o = me.organizations.find((m) => m.id === id);
    return o !== undefined && isPersonal(o) && o.role === "owner";
  };
  const several = me.organizations.filter((o) => mine(o.id)).length > 1;
  // Each a mark as small as the menu's icons (the kit's `mark`), so every name of the menu starts on one edge.
  return (o: { id: string; name: string; logo?: string | null; accent?: string | null }) =>
    mine(o.id)
      ? {
          mark: <Avatar kind="person" name={me.user.name} imageUrl={me.user.image} size="xs" />,
          name: several ? o.name : me.user.name,
        }
      : {
          // Each workspace in its own accent: the engine's `sky` is the active one's.
          mark: <OrgMark logo={o.logo} accent={o.accent ?? null} size={16} />,
          name: o.name,
        };
}

/** Switching accounts or servers can fail after the menu closes. Keep the exact destination for a retry. */
function useWorkspaceAction() {
  const { t } = useTranslation();
  const toast = useToast();
  return (action: () => Promise<unknown>) => {
    const run = () => {
      void action().catch((error) => toast.show(errorText(t, error), "error", { label: t("common.retry"), run }));
    };
    return run;
  };
}

/**
 * Your workspaces, in the workspace menu and in a personal workspace's account menu (ADR 0159): one line a workspace,
 * its mark and its name, the one you're in checked, another's unread count at its end, and under a name only what tells
 * it apart (being deleted, or the day it was made beside one of the same name). In the desktop app (ADR 0154) by
 * server, each named over its workspaces with its state (stopped, offline since, its last workspaces dimmed), and one
 * the app isn't signed in to as one line that signs in there; by account where a server has several (ADR 0183). Then
 * Add workspace. Mounted only while the menu is open: the counts load then.
 */
function MenuWorkspaces() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const look = useWorkspaceLook();
  const notes = workspaceNotes(t, i18n.language, me.organizations);
  const groups = useWorkspaceGroups({ orgs: me.organizations, currentOrgId: org.id });
  const api = useApi();
  const navigate = useNavigate();
  const attempt = useWorkspaceAction();
  // A shared personal workspace shows my name in the head, so its row is the only place that names the workspace.
  const sharedPersonal = isPersonal(org) && org.role !== "owner";
  const showList = sharedPersonal || groups.length > 1 || me.organizations.length > 1 || notes.has(org.id);
  const list = showList && (
    <>
      <MenuGroup heading={t("shell.yourWorkspaces")}>
        {groups.map((g) =>
          g.state === "signedOut" ? (
            // The app has no session there: its line signs in, and its workspaces show once it has.
            <MenuItem
              key={groupKey(g)}
              icon={serverIcon(g)}
              hint={t("shell.serverSignIn")}
              onSelect={attempt(() => thisMac.openServer(g.server).catch(() => thisMac.otherServer()))}
            >
              {placeName(t, g)}
            </MenuItem>
          ) : (
            <Fragment key={groupKey(g)}>
              {groups.length > 1 && <GroupHeading group={g} />}
              {accountAlone(g) && (
                <MenuItem
                  mark={<Avatar kind="person" name={g.account.name} size="xs" />}
                  onSelect={attempt(() => switchAccount(api, g.account.userId))}
                >
                  {g.account.name}
                </MenuItem>
              )}
              {g.rows.map((o) => {
                // This account's own read as you have them (your personal one is you); another's by its mark.
                const shown = look(g.here ? o : { ...o, id: "" });
                return (
                  <MenuItem
                    key={o.id}
                    mark={
                      // A server not answering: its last workspaces, dimmed.
                      g.state === "offline" ? <span className="sidebar__menu-dim">{shown.mark}</span> : shown.mark
                    }
                    description={(g.here && notes.get(o.id)) || undefined}
                    current={o.current}
                    hint={!o.current && o.unread > 0 ? <UnreadCount count={o.unread} quiet /> : undefined}
                    onSelect={
                      o.current
                        ? undefined
                        : attempt(() =>
                            g.here
                              ? navigate({ to: "/org/$orgId", params: { orgId: o.id } })
                              : openElsewhere(api, g, o.id),
                          )
                    }
                  >
                    {shown.name}
                  </MenuItem>
                );
              })}
            </Fragment>
          ),
        )}
      </MenuGroup>
      <MenuSeparator />
    </>
  );
  return (
    <>
      {list}
      <AddWorkspace groups={groups} />
    </>
  );
}

/** A group's key in "Your workspaces": a server has one group per account (ADR 0183). */
const groupKey = (g: WorkspaceGroup) => (g.here ? g.server : `${g.server} ${g.account?.userId ?? ""}`);

/** A server as the menu names it: the one the app runs on this computer by what it is, never by its address. */
const placeName = (t: TFunction, g: WorkspaceGroup) => (g.thisComputer ? t("shell.serverHere") : g.name);

const serverIcon = (g: WorkspaceGroup): IconName => (g.cloud ? "cloud" : g.thisComputer ? "computer" : "globe");

/**
 * A group's name over its workspaces in "Your workspaces": in the desktop app its server (ADR 0154), by its address
 * alone, with whose account it is where the server has several (ADR 0183) and its state as words in the line, never a
 * pill (ADR 0158): stopped, offline since. One line: the address gives way first, the state never. Outside the app
 * there is one server, so each group is one of the browser's accounts.
 */
function GroupHeading({ group: g }: { group: WorkspaceGroup }) {
  const { t, i18n } = useTranslation();
  if (!g.desktop)
    return (
      <MenuHeading plain title={g.account?.email ?? g.name}>
        <span className="sidebar__menu-place">
          <Address text={g.account?.email ?? g.name} />
        </span>
      </MenuHeading>
    );
  const offline =
    g.state === "offline" &&
    (g.thisComputer
      ? t("shell.serverStopped")
      : t("shell.serverOffline", {
          time: formatTime(i18n.language, new Date(g.offlineSince ?? Date.now()).toISOString()),
        }));
  const email = g.several && g.account ? g.account.email : null;
  return (
    <MenuHeading plain icon={serverIcon(g)} title={[placeName(t, g), email, offline].filter(Boolean).join(" · ")}>
      <span className="sidebar__menu-place">
        <Address text={placeName(t, g)} />
        {email && <Address text={email} lead=" · " className="sidebar__menu-note" />}
        {offline && <span className="sidebar__menu-note sidebar__menu-state">{offline}</span>}
      </span>
    </MenuHeading>
  );
}

/**
 * An address on a heading's one line: whole when it fits, else cut in its middle with its end kept
 * ("build-box.tail0…ts.net", `addressParts`). Fitted at the heading's width, again when that changes; with no layout to
 * measure (a test), or no cut that fits, the CSS ellipsis at its end.
 */
function Address({ text, lead = "", className }: { text: string; lead?: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(text);
  useLayoutEffect(() => {
    const el = ref.current;
    const { head, tail } = addressParts(text);
    setShown(text);
    if (!el || !tail || typeof ResizeObserver === "undefined") return;
    const letters = Array.from(head);
    const range = document.createRange();
    // A pixel to spare: a box that shrinks with its neighbours is a fraction of one short of its words.
    const fits = (words: string) => {
      el.textContent = lead + words;
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width <= el.getBoundingClientRect().width + 1;
    };
    const fit = () => {
      el.style.textOverflow = "clip";
      let best = fits(text) ? text : null;
      let lo = 1;
      let hi = best === null ? letters.length - 1 : 0;
      while (lo <= hi) {
        const keep = (lo + hi) >> 1;
        const words = `${letters.slice(0, keep).join("")}…${tail}`;
        if (fits(words)) {
          best = words;
          lo = keep + 1;
        } else hi = keep - 1;
      }
      // What fits is clipped, never ellipsized for the spare pixel; nothing fitting falls back to the end ellipsis.
      el.style.textOverflow = best === null ? "" : "clip";
      el.textContent = lead + (best ?? text);
      setShown(best ?? text);
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el.parentElement?.parentElement ?? el);
    return () => watch.disconnect();
  }, [text, lead]);
  return (
    <span ref={ref} className={cx("sidebar__menu-cut", className)}>
      {lead + shown}
    </span>
  );
}

/** Another account of this browser with no workspace yet: its own row is the way to it. */
const accountAlone = (g: WorkspaceGroup): g is WorkspaceGroup & { account: NonNullable<WorkspaceGroup["account"]> } =>
  g.sameServer && !g.here && g.account !== null && g.rows.length === 0;

/**
 * Opens a workspace that isn't the open account's: another account of this browser on this server (the browser moves
 * to it, ADR 0183), or another server of the desktop app (the window goes there, as the account it belongs to).
 */
function openElsewhere(api: ApiClient, g: WorkspaceGroup, orgId: string) {
  if (g.sameServer && g.account) return switchAccount(api, g.account.userId, `/org/${orgId}`);
  return thisMac.openWorkspace(g.server, orgId, g.account?.userId);
}

/**
 * Add workspace, each way saying what it does (ADR 0154, addendum of 2026-12-17): Create a workspace on the server open
 * now, named where the desktop app lists several; another server, which the app's own window signs in to (agentes.chat,
 * the team's, one on this computer); another account on this server (ADR 0183). They open in a menu beside it, under it
 * on a phone; a way alone is the line itself.
 */
function AddWorkspace({ groups }: { groups: WorkspaceGroup[] }) {
  const attempt = useWorkspaceAction();
  const { t } = useTranslation();
  const { me } = useOrg();
  const navigate = useNavigate();
  const here = groups.find((g) => g.here);
  const item = (way: AddWay) =>
    way === "create" ? (
      <MenuItem
        key={way}
        icon="plus"
        description={here?.desktop ? placeName(t, here) : undefined}
        onSelect={() => void navigate({ to: "/onboarding" })}
      >
        {t("shell.createWorkspace")}
      </MenuItem>
    ) : way === "server" ? (
      <MenuItem
        key={way}
        icon="globe"
        description={here?.cloud ? t("shell.otherServerTeam") : t("shell.otherServerAny")}
        onSelect={attempt(() => thisMac.addWorkspace())}
      >
        {t("shell.otherServer")}
      </MenuItem>
    ) : (
      <MenuItem key={way} icon="personAdd" onSelect={() => void navigate({ to: "/login", search: { add: true } })}>
        {t("shell.addAccount")}
      </MenuItem>
    );
  const [first, ...more] = addWays(me.user.canCreateWorkspace, groups);
  if (first && more.length === 0) return item(first);
  return (
    <MenuSub icon="plus" label={t("shell.addWorkspace")}>
      {[first, ...more].filter((w) => w !== undefined).map(item)}
    </MenuSub>
  );
}

/**
 * The workspace header ("Acme · Cloud") opens into the workspace's menu: the menu lies over the header with the
 * header's own look on it (Menu `head`), so the header seems to open, never shown twice. Then what the role reaches
 * (invite, members, apps, agents' access, skills, settings), Your workspaces and Add workspace. The invite dialog waits
 * for the menu to give focus back to the header, so closing it lands there.
 */
function WorkspaceMenu({ summary, compact }: { summary: string | null; compact: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const place = useServerPlace();
  const navigate = useNavigate();
  const invite = useInviteDialog();
  const afterMenu = useRef<(() => void) | null>(null);
  const label = t("shell.workspaceMenuOf", { name: org.name });
  const settings = (section?: SettingsSection) => () =>
    void (section
      ? navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } })
      : navigate({ to: "/org/$orgId/settings", params: { orgId: org.id } }));
  // The header's mark and words, on it and on the menu that opens over it.
  const face = (open: boolean) => (
    <>
      <OrgMark logo={org.logo} className="sidebar__org-mark" />
      <span className="sidebar__org-text">
        <HeaderMenuName name={org.name} open={open} />
        {/* One fact, whole: where it lives (the Cloud, this computer or one's own server), else its counts. */}
        {place ? (
          <span className="sidebar__org-line sidebar__org-where">
            <Icon name={SERVER_PLACE_ICON[place]} size={14} />
            {t(`hosting.badge.${place}`)}
          </span>
        ) : (
          summary && <span className="sidebar__org-line sidebar__org-meta">{summary}</span>
        )}
      </span>
    </>
  );
  return (
    <Menu
      className="workspace-menu"
      label={label}
      align={compact ? "end" : "start"}
      grow
      head={
        <span className="workspace-menu__face">
          <MenuSky />
          {face(true)}
        </span>
      }
      onClosed={() => {
        afterMenu.current?.();
        afterMenu.current = null;
      }}
      trigger={
        <Button variant="bare" className="sidebar__org-button" aria-label={label}>
          {face(false)}
        </Button>
      }
    >
      {can(org, "invite_people") && (
        <MenuItem
          icon="personAdd"
          onSelect={() => {
            // The workspace's invite dialog (ADR 0090), over the page this menu was opened on.
            if (invite) afterMenu.current = () => invite.open();
            else settings("members")();
          }}
        >
          {t("shell.invite")}
        </MenuItem>
      )}
      <MenuItem icon="members" onSelect={settings("members")}>
        {t("settings.section.membersPersonal")}
      </MenuItem>
      <MenuItem icon="apps" onSelect={settings("connectors")}>
        {t("settings.section.connectors")}
      </MenuItem>
      {can(org, "manage_agents") && (
        <MenuItem icon="agent" onSelect={settings("access")}>
          {t("settings.section.access")}
        </MenuItem>
      )}
      <MenuItem icon="book" onSelect={settings("skills")}>
        {t("settings.section.skills")}
      </MenuItem>
      <MenuItem icon="settings" onSelect={settings()}>
        {t("shell.workspaceSettings")}
      </MenuItem>
      <MenuSeparator />
      <MenuWorkspaces />
    </Menu>
  );
}

/**
 * Settings at the tool column's foot, under Agora, and in a personal workspace its gear at the start of Send feedback's
 * line (ADR 0260, ADR 0159, ADR 0265 §6). In the desktop app a menu, as More's: the workspace's settings, and this computer's in the
 * app's own dialog, named "This server" where the page is the server the app runs on this computer, "This Mac"
 * elsewhere. In a browser there is no computer of the app's to set, so it opens the workspace's settings straight away.
 */
function SettingsEntry({ inline = false }: { inline?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const personal = isPersonal(org);
  const serverHere = useLocalServerHere();
  const [open, setOpen] = useState(false);
  const label = t("sidebarColumn.settings");
  // A tile either way, its name in its tip: in the column under Agora, or beside Send feedback (`inline`).
  const look = {
    className: inline ? "sidebar__tile sidebar__gear" : "sidebar__tile sidebar__settings",
    "aria-label": label,
    title: label,
  };
  const face = <Icon name="cog" />;
  if (!desktopHasSettingsLayer())
    return (
      <Link to="/org/$orgId/settings" params={{ orgId: org.id }} {...look}>
        {face}
      </Link>
    );
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={label}
      side={inline ? "top" : "right"}
      align={inline ? "start" : "end"}
      className="sidebar__more-menu"
      trigger={
        <button type="button" {...look}>
          {face}
        </button>
      }
    >
      <Link
        to="/org/$orgId/settings"
        params={{ orgId: org.id }}
        className="ac-menu__item sidebar__more-item"
        onClick={() => setOpen(false)}
      >
        <Icon name="settings" />
        <span className="ac-menu__label">
          {personal ? t("shell.settings") : t("sidebarColumn.settingsWorkspace", { org: org.name })}
          <span className="ac-menu__desc">
            {personal ? t("sidebarColumn.settingsPersonalDesc") : t("sidebarColumn.settingsWorkspaceDesc")}
          </span>
        </span>
      </Link>
      <button
        type="button"
        className="ac-menu__item sidebar__more-item"
        onClick={() => {
          setOpen(false);
          void openThisDeviceSettings().catch(() => {});
        }}
      >
        <Icon name="computerMac" />
        <span className="ac-menu__label">
          {serverHere ? t("sidebarColumn.settingsServer") : t("sidebarColumn.settingsDevice")}
          <span className="ac-menu__desc">{t("sidebarColumn.settingsDeviceDesc")}</span>
        </span>
      </button>
    </Popover>
  );
}

/**
 * A personal workspace's search (ADR 0159), under the person and over the list (the inbox first): the kit's search
 * field, quiet on the sidebar, opening Go to (⌘K), which finds conversations, agents and pages and searches the
 * workspace. A button, so the typing happens in the palette's own field.
 */
function SidebarFind() {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="ac-searchfield ac-searchfield--sm sidebar__find"
      aria-keyshortcuts="Control+K Meta+K"
      onClick={openPalette}
    >
      <Icon name="search" size={16} className="ac-searchfield__icon" />
      <span className="sidebar__find-text">{t("sidebarColumn.find")}</span>
      <span className="ac-searchfield__hint sidebar__goto-keys" aria-hidden="true">
        <Kbd>{modKey()}</Kbd>
        <Kbd>K</Kbd>
      </span>
    </button>
  );
}
