import {
  keys,
  RECENT_PREFETCH,
  useAgentGroups,
  useChannels,
  useMuteChannel,
  useRecents,
  useSetChatPrefs,
  useSidebarView,
} from "@agenteschat/client";
import { canTalk, listsAgent } from "@agenteschat/client/lib/audience";
import { agentListOf } from "@agenteschat/client/lib/chat-look";
import { waitingComputerByAgent } from "@agenteschat/client/lib/machine-outages";
import { isRightHand, rightHandOf } from "@agenteschat/client/lib/right-hand";
import { WORKING_POLL_MS } from "@agenteschat/client/lib/working";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { Stack, useIsFocused, useNavigation } from "expo-router";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { frameClock } from "@/agent/clock";
import { afterLaunch } from "@/lib/after-launch";
import { markFirstRows } from "@/lib/perf";
import { hydrateSavedChat } from "@/lib/snapshot";
import { readValueSync, STORED, writeValue } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import {
  type HeaderAction,
  LargeTitleScreen,
  LIST_AVATAR,
  ListRow,
  SkeletonList,
  SkeletonOver,
  useFirstLoad,
  useToast,
  useWide,
} from "@/ui";
import { router } from "@/ui/navigation";
import { LiveCallNotices } from "../calls/entry";
import { useRowMenus } from "../channel-sectors/menus";
import { betweenGestures, prepareRecent, prepareScreen } from "../chat/prepare-screen";
import { useRowMyHandle, useRowNamesComputers } from "../chat/row-data";
import { useRowEnv } from "../chat/row-env";
import { whenIdle } from "../chat/screen/reach";
import { SetupNotice } from "../computer/SetupWait";
import { chatHref } from "../links/logic";
import { useOpenStart } from "../me/useStart";
import { useOpenDm } from "../new/useOpenDm";
import { OutageNotices } from "../outages/OutageNotice";
import { useMachineOutages } from "../outages/queries";
import { RightHandAsk } from "../right-hand/Pin";
import { teamArrivals } from "../right-hand/team-arrivals";
import { FirstUse } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId, usePullRefresh } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { ChannelTile } from "../shared/parts";
import { useHiddenAgents, useWorkingNow } from "../shared/queries";
import { SheetHostProvider } from "../shared/SheetHost";
import { useTabHeader } from "../shared/tabHeader";
import { alongInAccessory } from "../work-along/logic";
import { useHasWorkAlong } from "../work-along/WorkAlong";
import { useSwipeToYouFrame } from "../you-sky/SwipeToYou";
import { ChatsSplit, OpenFirstChat, SplitHandoff } from "./ChatsSplit";
import { ConfirmEmailNotice } from "./ConfirmEmailNotice";
import { DeletingNotice } from "./DeletingNotice";
import { FirstAgentEmpty, Greeting, GreetingSky } from "./Greeting";
import { useHomeEntrance, useWake } from "./HomeEntrance";
import { HomeRow } from "./HomeRow";
import {
  CollapsibleSection,
  LandRow,
  type SectionAction,
  type SectionHold,
  SeeAllRow,
  useCollapsedSections,
} from "./HomeSection";
import { HomeServerError, HomeServerNotice } from "./HomeServerError";
import { HomeWidgets } from "./HomeWidgets";
import { type HidablePart, type HomePart, LAST_PART, setShown, shows } from "./home-layout";
import { holdChatsHome } from "./home-push";
import { InvitedNotice } from "./InvitedNotice";
import {
  agentStarters,
  type ConversationRow,
  closedUnread,
  favoriteKeyOf,
  favoritesFirst,
  type HomeSectorSection,
  type HomeView,
  type HomeViewChoice,
  hasUnreadMark,
  homeViewChoiceOf,
  homeViewChoices,
  homeViewOf,
  keptWhenClosed,
  type ListKind,
  listedSectors,
  pickHomeView,
  pinnedRows,
  RECENT_MAX,
  recentRows,
  rightHandPin,
  sectorSections,
  withoutQuietGeneral,
} from "./logic";
import { type PinnedItem, PinnedStrip } from "./PinnedStrip";
import { usePins } from "./pins";
import { RecentPlaceRow } from "./RecentPlaceRow";
import { firstChatOf, useChatOpener } from "./split";
import { TeamPeek } from "./TeamPeek";
import { teamPeekers } from "./team-peek";
import { UnreadHint, UnreadRows, UnreadSpot } from "./UnreadHint";
import { getHomeLayout, setHomeLayout, useHomeLayout } from "./useHomeLayout";
import { useAgentRowStates } from "./useHomeNow";
import { useConversationRows, useRowFacts } from "./useRows";
import { useWaitingItems } from "./useWaitingItems";

/** Faces of the home that move, the pinned ones at work first, then the first rows (a long list stays light). */
const LIVE_ROWS = 6;
/**
 * A section of Setores up to this long glides its rows to their new places as they reorder; a longer one (a workspace
 * with hundreds of channels) jumps, or each new message would start a native transition on every row.
 */
const MOVING_ROWS = 30;
/**
 * The team peeking past the list's end (`TeamPeek`) where the list reports a pull there: iOS bounces past its end;
 * Android's list stops at it (as in a conversation, `ChatPeek`).
 */
const PEEK = Platform.OS === "ios";
/** iOS 26 holds the work-along line in the tab bar's accessory, over the bar: the faces would rise behind it. */
const ACCESSORY = alongInAccessory(Platform.OS, Platform.Version);
/**
 * The view's menu in the bar: Material's filter mark on Android (the bulleted list read as "show as a list"), the
 * list's own glyph where iOS draws it in a pane (its bar's button is the system's symbol).
 */
const VIEW_ICON = Platform.OS === "android" ? "filter" : "list";

/**
 * How Conversas lists a team's conversations (`HomeView`), remembered on this phone: Recentes, or Seções, the person's
 * own sections as the web's sidebar has them (ADR 0260). A personal workspace has none: always Recentes.
 */
function useHomeView(personal: boolean): [HomeView, (next: HomeView) => void] {
  const [view, setView] = useState<HomeView>(() => homeViewOf(readValueSync(STORED.homeView)));
  const choose = useCallback((next: HomeView) => {
    setView(next);
    void writeValue(STORED.homeView, next === "recent" ? null : next);
  }, []);
  return [personal ? "recent" : view, choose];
}

/** Você › Personalizar Conversas, pushed from a section's hold or the view's menu. */
const openArrange = () => router.push("/me/home-layout");

/** A section's "See all", pushed: Recentes in full. */
export const openKindList = (kind: ListKind) => router.push(`/conversations/${kind}`);

/**
 * Whether the lists leave a quiet #general out (ADR 0159): in a personal workspace while its person is the only member
 * (or while the members load), as the web's sidebar. With family in it, #general shows.
 */
export function useHidesQuietGeneral(): boolean {
  const { org } = useOrg();
  const meId = useMeId();
  const { memberById } = useDirectory();
  return isPersonal(org) && ![...memberById.keys()].some((id) => id !== meId);
}

/**
 * Conversas, the home: the large title with Você and "+" (Novo) in the bar, over a light sky, and the right hand's own field under it (no greeting: the home stays
 * clean). Under the field, the workspace's own computer while it is being prepared, and a notice per computer that went
 * offline with agents waiting for it. Then Início's widgets (the way to
 * Dashboards, ADR 0135 §15), what is pinned on a strip that scrolls sideways (`PinnedStrip`), and Recentes: every
 * conversation by its latest activity with no grouping, the first ones and "See all". Each part is collapsible
 * (remembered); which parts show, in what order, and whether the right hand's field stands under the title are the
 * person's (Você › Personalizar Conversas, `useHomeLayout`), and a part's header held offers to hide it. An agent's
 * row and face say it waits on your ok, waits for its computer, or what it is doing. A row swiped left pins it (or
 * takes it off), the long press's menu has the rest. While the list loads, rows of its own
 * shape stand in (no spinner); when it lands they fade away over the rows, which come in one after the other, and from
 * then on a row that changes place travels there. Search is a tab, Threads in You › Work. Empty, it invites the first
 * agent. Nothing opens over it on its own: the offer to turn on notifications comes as a line in the right hand's
 * conversation. When the server doesn't answer it says so (`HomeServerError`), over the kept rows as a card, and tries
 * again on its own. A personal workspace (ADR 0159), while its person is alone in it, leaves a quiet #general out.
 * Pulled past its last row, the team peeks up from behind the tab bar (iOS, `TeamPeek`); archived channels are in You ›
 * Work.
 */
export function ChatsScreen() {
  // On a large screen (ADR 0212: the iPhone Duo's inner display) the list and the open conversation side by side, each
  // pane with its own bar: the tab's bar would stand over both.
  const wide = useWide();
  return (
    <>
      <Stack.Screen options={wide ? SPLIT_OPTIONS : LIST_OPTIONS} />
      <SplitHandoff wide={wide} />
      {wide ? (
        <ChatsSplit
          list={
            <SheetHostProvider>
              <Home />
            </SheetHostProvider>
          }
        />
      ) : (
        <SheetHostProvider>
          <Home />
        </SheetHostProvider>
      )}
    </>
  );
}

/** Said either way: a screen's options merge, so the bar the split hid stays hidden until it is shown again. */
const SPLIT_OPTIONS = { headerShown: false };
const LIST_OPTIONS = { headerShown: true };

/** Losing focus stops the poll and idle preparation without redrawing Home's rows. */
function HomeFocus({ onFresh, recent }: { onFresh: (keys: ReadonlySet<string>) => void; recent: string }) {
  const orgId = useOrgId();
  const qc = useQueryClient();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const opener = useChatOpener();
  useEffect(() => {
    if (focused && !opener) return holdChatsHome(navigation);
  }, [focused, opener, navigation]);
  const { t, language } = useRowEnv();
  const myHandle = useRowMyHandle();
  const names = useRowNamesComputers();
  // The recent pages are normally in the workspace snapshot or the client's launch prefetch. Parse their
  // first visible words while idle, without mounting a screen, starting requests or marking anything read.
  useEffect(() => {
    if (!focused || !recent) return;
    const ids = recent.split(" ");
    const idle = betweenGestures(frameClock, whenIdle);
    let cancelCode: (() => void) | undefined;
    let cancelHydrate: (() => void) | undefined;
    let cancel = afterLaunch(() => {
      cancelCode = prepareScreen(idle);
      // Hydrate top recent tier-2 snapshots lazily during idle turns so their markdown is also pre-parsed before tap.
      let idx = 0;
      const hydrateNext = () => {
        if (idx >= ids.length) return;
        const id = ids[idx++];
        if (id) hydrateSavedChat(orgId, id);
        if (idx < ids.length) cancelHydrate = idle(hydrateNext);
      };
      cancelHydrate = idle(hydrateNext);
      cancel = prepareRecent(qc, orgId, ids, { t, language, myHandle, names }, idle);
    });
    return () => {
      cancelCode?.();
      cancelHydrate?.();
      cancel();
    };
  }, [focused, recent, orgId, qc, t, language, myHandle, names]);
  // What the person chose to open when the app starts goes over Conversas, once (ADR 0108).
  useOpenStart(focused);
  // A team just made from Lodi's card: its conversations come in once, the next time Conversas shows.
  useEffect(() => {
    if (!focused) return;
    const keys = teamArrivals.takeFresh();
    if (keys.size > 0) onFresh(keys);
  }, [focused, onFresh]);
  // With the socket open, every run's start and end arrives as agent.status.
  const socketOpen = useRealtime().status === "open";
  useEffect(() => {
    if (!focused || socketOpen) return;
    const timer = setInterval(() => void qc.invalidateQueries({ queryKey: keys.working(orgId) }), WORKING_POLL_MS);
    return () => clearInterval(timer);
  }, [focused, socketOpen, qc, orgId]);
  return null;
}

function Home() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const hideGeneral = useHidesQuietGeneral();
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const tabHeader = useTabHeader();
  // A swipe to the right opens You through the workspace's sky (ADR 0035); the bar's mark plays the same.
  const swipeToYou = useSwipeToYouFrame();
  const dir = useDirectory();
  // A team's Conversas lists its conversations by latest activity, by the person's sections, or by sector too: the
  // choice is a glass button beside "+" that opens the system's menu (Android: the app's picker). Its icon stays
  // the same whichever view is on (one that changed with the choice read as a different button each time); the menu's
  // check says which.
  const personal = isPersonal(org);
  const [view, setView] = useHomeView(personal);
  const toast = useToast();
  // Setores lists the agents apart, as the web does with "Agentes na lista: Separados" (the person's own, on every
  // device): in Agentes and a part per sector of the workspace's, out of Mensagens diretas.
  const agentsApart = agentListOf(org?.chatPrefs) === "sections";
  const workspaceSectors = useAgentGroups(orgId).data;
  const hasSectors = (workspaceSectors?.length ?? 0) > 0;
  const { mutate: saveChatPrefs } = useSetChatPrefs(orgId);
  const saveFailed = t("settings.account.activityFailed");
  const viewTitle = t("mobile.chats.view.title");
  const recentLabel = t("mobile.chats.recent");
  const sectionsLabel = t("mobile.chats.view.sections");
  const bySectorLabel = t("mobile.chats.view.sectors");
  const arrangeLabel = t("mobile.homeLayout.title");
  const header = useMemo(() => {
    if (personal) return tabHeader;
    const choose = (choice: HomeViewChoice) => {
      const next = pickHomeView(choice, agentsApart, hasSectors);
      setView(next.view);
      if (next.agentList)
        saveChatPrefs({ agentList: next.agentList }, { onError: () => toast({ title: saveFailed, icon: "x" }) });
    };
    const choices = homeViewChoices(hasSectors);
    const current = homeViewChoiceOf(view, agentsApart, hasSectors);
    const looks = {
      recent: { label: recentLabel, icon: "clock", sf: "clock" },
      sections: { label: sectionsLabel, icon: "members", sf: "person.2" },
      bySector: { label: bySectorLabel, icon: "apps", sf: "square.grid.2x2" },
    } as const;
    const viewAction: HeaderAction = {
      icon: VIEW_ICON,
      sf: "line.3.horizontal.decrease",
      label: viewTitle,
      menuTitle: viewTitle,
      onPress: () => {
        void pickOne({
          title: viewTitle,
          value: current,
          options: choices.map((key) => ({ key, label: looks[key].label })),
        }).then((key) => {
          const picked = choices.find((choice) => choice === key);
          if (picked) choose(picked);
        });
      },
      menu: [
        ...choices.map((key) => ({
          ...looks[key],
          checked: current === key,
          section: "view",
          onPress: () => choose(key),
        })),
        // What Conversas shows and in what order, under the views (Você › Personalizar Conversas).
        { label: arrangeLabel, icon: "filter", sf: "slider.horizontal.3", section: "arrange", onPress: openArrange },
      ],
    };
    return { ...tabHeader, actions: [viewAction, ...tabHeader.actions] };
  }, [
    personal,
    tabHeader,
    view,
    agentsApart,
    hasSectors,
    saveChatPrefs,
    toast,
    saveFailed,
    viewTitle,
    recentLabel,
    sectionsLabel,
    bySectorLabel,
    arrangeLabel,
    setView,
  ]);
  // Each row kept while nothing in it changes, and what it says worked out here once for all of them: a row redraws
  // only when its own changed.
  const list = useConversationRows();
  const factsOf = useRowFacts();
  // What the person shows here and in what order (Você › Personalizar Conversas), kept on this phone.
  const layout = useHomeLayout();
  const pinsShown = shows(layout, "pinned");
  const work = useWorkingNow();
  const waiting = useWaitingItems();
  const { collapsed, toggle } = useCollapsedSections();
  // Seções' parts collapse on their own (keyed by section or sector), remembered apart from the home's.
  const sectorsFold = useCollapsedSections<string>(STORED.homeSectorsCollapsed, null);
  const ownSections = useSidebarView(orgId).sections;
  // The widgets' section is memoized: its toggle stays one function.
  const toggleWidgets = useCallback(() => toggle("widgets"), [toggle]);
  // An administrator reads every channel (ADR 0151): the ones they aren't in wait at the end of the home.
  const others = (useChannels(orgId).data ?? []).filter((c) => c.seenAsAdmin);
  // "Continuar de onde parou": the one place I was last, on any device (the web's card on Início shows three).
  const resume = useRecents(orgId).data?.[0];
  // Beside the open conversation (ADR 0212) a conversation opens in the split's pane rather than pushed.
  const opener = useChatOpener();
  const menus = useRowMenus();
  const { mutate: muteChannel } = useMuteChannel(orgId);
  const muteRow = useCallback(
    (r: ConversationRow) => {
      if (r.kind === "channel") muteChannel({ channelId: r.channelId, muted: !r.muted });
    },
    [muteChannel],
  );

  const outages = useMachineOutages();
  const offline = useMemo(() => waitingComputerByAgent(outages.outages), [outages.outages]);
  const { hidden } = useHiddenAgents();
  const pull = usePullRefresh(() => Promise.allSettled([list.refetch(), waiting.refetch(), outages.refetch()]));
  const openDm = useOpenDm();
  const startDm = useCallback((agentId: string) => void openDm({ agentId }), [openDm]);
  // The right hand (ADR 0137): its own field under the title, never a row of Recentes nor a face on the strip;
  // outside its audience, none.
  const rightHand = rightHandOf(dir.agents);
  // With its field turned off, the right hand's conversation is one of Recentes again.
  const pinned = rightHandPin(list.rows, layout.field && rightHand && canTalk(rightHand) ? rightHand : undefined);
  // The team's agents never talked to, as ones to start (a pinned one stands on the strip): only those whose DM the
  // server opens for me (`agentStarters`), never one I only edit.
  const starters = useMemo(
    () =>
      agentStarters(
        dir.agents.filter((a) => !isRightHand(a)),
        hidden,
      ),
    [dir.agents, hidden],
  );
  // What an agent's row or face says instead of its last message, for the agents never talked to as well (a pinned
  // one stands on the strip).
  const agentStateOf = useAgentRowStates(work, waiting.items, offline);
  const pins = usePins();
  // Recentes: every conversation by its latest activity, the pinned ones in their place (the strip holds the pins);
  // with the strip turned off, Favoritos lead it, each with a small pin.
  const byActivity = recentRows(withoutQuietGeneral(pinned.rows, hideGeneral));
  const recent = pinsShown ? byActivity : favoritesFirst(byActivity, pins.favorites);
  const favorite = useMemo(() => new Set(pins.favorites), [pins.favorites]);
  const pinMark = (r: ConversationRow) => !pinsShown && favorite.has(favoriteKeyOf(r) ?? "");
  // Seções: the same conversations in the person's own sections, then the channels in none, then the DMs (in Setores,
  // Agentes and each sector's before the people's).
  const sectors = useMemo(() => {
    if (view !== "sectors") return [];
    const apart = listedSectors(agentsApart, workspaceSectors);
    return sectorSections(withoutQuietGeneral(pinned.rows, hideGeneral), ownSections ?? [], apart);
  }, [view, pinned.rows, hideGeneral, ownSections, agentsApart, workspaceSectors]);
  // In the split with nothing open yet, the most recent conversation opens beside the list (the right hand's after
  // every row of Recentes: it is never one of them).
  const first = opener ? firstChatOf(pinned.pin ? [...recent, pinned.pin] : recent) : null;
  // A list that failed to load isn't an empty workspace: it says the server didn't answer. A #general left out of
  // sight still counts: the home keeps the right hand's field.
  const failed = list.failed && list.rows.length === 0;
  // Who peeks past the end: the right hand in the middle, then the agents of the latest conversations (none hidden);
  // nobody while the line of work along stands over the bar, or while the list isn't there.
  const along = useHasWorkAlong();
  const peekers =
    PEEK && !(ACCESSORY && along) && !list.loading && !failed
      ? teamPeekers(rightHand && canTalk(rightHand) ? rightHand.id : null, recent, hidden).join(" ")
      : "";
  // Agents already in the team (in Agentes, a pinned one on the strip) leave out the invitation to make the first one:
  // every one the Agents tab lists (`listsAgent`), those I only edit included, though none of them is one to start.
  const teamListed = dir.agents.some((a) => !isRightHand(a) && listsAgent(org, a));
  const empty = !list.loading && !failed && pinned.rows.length === 0 && !teamListed;
  // The first load: the rows arrive over the stand-ins (a refetch plays nothing).
  const load = useFirstLoad(list.loading);
  const hasRows = list.rows.length > 0;
  useEffect(() => {
    if (hasRows) markFirstRows();
  }, [hasRows]);

  // The first Conversas after the splash is already in place under it (the splash's ring opens on it): only the right
  // hand's face wakes, once it is in view.
  const entrance = useHomeEntrance();
  const wake = useWake(entrance.armed, entrance.play);

  const ask =
    pinned.pin && !failed && !list.loading ? (
      <RightHandAsk row={pinned.pin} onStart={startDm} faceMode={wake.mode} />
    ) : null;

  const holdLabel = t("sidebarFavorites.add");
  // A part's header, held: hide it (with the way back in the toast) or arrange them all. Recentes is never hidden.
  const holdFor = useCallback(
    (part: HidablePart | null, title: string): SectionHold => {
      const arrange: SectionAction = {
        key: "arrange",
        label: t("mobile.homeLayout.title"),
        icon: "filter",
        symbol: "slider.horizontal.3",
        onPress: openArrange,
      };
      if (!part) return { label: t("mobile.homeLayout.options", { name: title }), actions: [arrange] };
      const hide: SectionAction = {
        key: "hide",
        label: t("mobile.homeLayout.hide"),
        icon: "eyeoff",
        symbol: "eye.slash",
        onPress: () => {
          setHomeLayout(setShown(getHomeLayout(), part, false));
          toast({
            title: t("mobile.homeLayout.hidden", { name: title }),
            icon: "eyeoff",
            action: {
              label: t("mobile.activity.undo"),
              onPress: () => setHomeLayout(setShown(getHomeLayout(), part, true)),
            },
          });
        },
      };
      return { label: t("mobile.homeLayout.options", { name: title }), actions: [hide, arrange] };
    },
    [t, toast],
  );
  // Início's widgets take their header's title from the board they show: one stable function for the memoized part.
  const widgetsHold = useCallback((title: string) => holdFor("widgets", title), [holdFor]);
  // A part of Seções: the section's or the sector's name, or the channels in none, the agents in none, the direct
  // messages.
  const sectionTitle = (section: HomeSectorSection) => {
    if (section.group) return section.group.name;
    if (section.kind === "dms") return t("mobile.chats.view.dms");
    if (section.kind === "agents") return t("shell.agents");
    return t("mobile.chats.view.channels");
  };
  // The faces that move: the pinned ones at work first (the strip leads the list), then the first rows; none of a
  // closed section.
  let live = 0;
  const strip = (pinsShown ? pinnedRows(pinned.rows, starters, pins.favorites) : []).map((r): PinnedItem => {
    const facts = factsOf(r, agentStateOf(r));
    const moves = !collapsed.includes("pinned") && facts.face === "run" && live < LIVE_ROWS;
    if (moves) live++;
    return { row: r, facts, live: moves };
  });
  // Conversas' parts, each keyed, in the order the person chose (Você › Personalizar Conversas); a part turned off
  // isn't drawn at all (collapsing only folds it under its title).
  const parts: Record<HomePart, ReactNode> = {
    // "Continuar de onde parou": the one place I was last, on any device (the web's card on Início shows three).
    continue: resume ? (
      <LandRow key="continue" land={load.landing} fresh>
        <CollapsibleSection
          title={t("recents.title")}
          collapsed={collapsed.includes("continue")}
          onToggle={() => toggle("continue")}
          hold={holdFor("continue", t("recents.title"))}
        >
          <RecentPlaceRow place={resume} />
        </CollapsibleSection>
      </LandRow>
    ) : null,
    // Início's widgets, and the way to Dashboards ("See all"), not a tab (ADR 0135 §15).
    widgets: (
      <LandRow key="widgets" land={load.landing}>
        <HomeWidgets collapsed={collapsed.includes("widgets")} onToggle={toggleWidgets} hold={widgetsHold} />
      </LandRow>
    ),
    pinned: (
      <LandRow key="pinned" land={load.landing} index={1} moves>
        <PinnedStrip
          items={strip}
          collapsed={collapsed.includes("pinned")}
          onToggle={() => toggle("pinned")}
          onStart={startDm}
          onHold={menus.openRowMenu}
          holdActions={menus.rowActionsOf}
          holdLabel={t("sidebarFavorites.remove")}
          sectionHold={holdFor("pinned", t("mobile.chats.favorites"))}
        />
      </LandRow>
    ),
    recent:
      view === "sectors" ? (
        <Fragment key="recent">
          {sectors.map((section) => {
            const closed = sectorsFold.collapsed.includes(section.key);
            const rowOf = (r: ConversationRow, i: number, kept = false) => (
              <LandRow
                key={r.key}
                land={load.landing}
                fresh={fresh.has(r.key)}
                index={2 + i}
                moves={section.rows.length <= MOVING_ROWS}
              >
                <UnreadSpot id={r.key} unread={hasUnreadMark(r)}>
                  <HomeRow
                    row={r}
                    facts={factsOf(r, agentStateOf(r))}
                    divider={!kept && i > 0}
                    live={!closed && live++ < LIVE_ROWS}
                    pinLabel={menus.pinLabelOf(r)}
                    onHold={menus.openRowMenu}
                    holdLabel={holdLabel}
                    holdActions={menus.rowActionsOf}
                    onMute={muteRow}
                  />
                </UnreadSpot>
              </LandRow>
            );
            const unread = closedUnread(section.rows);
            return (
              <CollapsibleSection
                key={section.key}
                title={sectionTitle(section)}
                {...(section.group
                  ? {
                      // Closed, a section keeps what calls on me in sight, and one count for its channels.
                      kept: section.rows.filter(keptWhenClosed).map((r, i) => rowOf(r, i, true)),
                      unread: {
                        count: unread,
                        hot: section.rows.some(
                          (r) => (r.kind === "dm" && r.unread > 0) || (r.kind === "channel" && r.mentions > 0),
                        ),
                      },
                    }
                  : {})}
                collapsed={closed}
                onToggle={() => sectorsFold.toggle(section.key)}
              >
                {section.rows.map((r, i) => rowOf(r, i))}
              </CollapsibleSection>
            );
          })}
        </Fragment>
      ) : (
        <CollapsibleSection
          key="recent"
          title={t("mobile.chats.recent")}
          collapsed={collapsed.includes("recent")}
          onToggle={() => toggle("recent")}
          hold={holdFor(null, t("mobile.chats.recent"))}
        >
          {recent.length === 0 ? (
            // The team's agents are in Agentes and on the strip, never talked to yet: the first conversation.
            <FirstUse
              place="chats"
              size="panel"
              acts
              label={t("mobile.empty.chats.action")}
              icon="chat"
              onPress={() => router.push("/new-chat")}
            />
          ) : (
            recent.slice(0, RECENT_MAX).map((r, i) => (
              // Swiped left: Fixar no topo (or Tirar do topo) and a channel's Silenciar; held: the menu
              // (`HomeRow`). The row's key is on the box that travels: a conversation that goes to the top with
              // a new message moves there, and the ones it passes move down.
              <LandRow key={r.key} land={load.landing} fresh={fresh.has(r.key)} index={2 + i} moves>
                <UnreadSpot id={r.key} unread={hasUnreadMark(r)}>
                  <HomeRow
                    row={r}
                    facts={factsOf(r, agentStateOf(r))}
                    divider={i > 0}
                    live={!collapsed.includes("recent") && live++ < LIVE_ROWS}
                    pinLabel={menus.pinLabelOf(r)}
                    onHold={menus.openRowMenu}
                    holdLabel={holdLabel}
                    holdActions={menus.rowActionsOf}
                    onMute={muteRow}
                    pinned={pinMark(r)}
                  />
                </UnreadSpot>
              </LandRow>
            ))
          )}
          {recent.length > RECENT_MAX ? (
            <SeeAllRow label={t("mobile.chats.seeAll")} onPress={() => openKindList("recent")} />
          ) : null}
        </CollapsibleSection>
      ),
  };
  return (
    <UnreadRows>
      <LargeTitleScreen
        title={t("mobile.chats.title")}
        {...header}
        // The sky stands behind the bar and the large title and scrolls with them: the title is drawn with it.
        drawnTitle
        backdrop={empty || failed ? undefined : <GreetingSky />}
        below={empty || failed ? undefined : <Greeting after={ask} />}
        pull={pull}
        frame={swipeToYou}
        // Past the end, the team peeking up; over the list's edges, the way to unread rows out of view.
        pastEnd={(scroll, edges) => (
          <>
            {peekers ? <TeamPeek scroll={scroll} agents={peekers} /> : null}
            <UnreadHint scroll={scroll} edges={edges} />
          </>
        )}
      >
        <HomeFocus
          onFresh={setFresh}
          recent={
            !opener
              ? recent
                  .slice(0, RECENT_PREFETCH)
                  .filter((r) => r.kind === "dm" || r.kind === "channel")
                  .map((r) => r.channelId)
                  .join(" ")
              : ""
          }
        />
        {opener ? <OpenFirstChat channelId={first?.channelId ?? null} threadId={first?.threadId ?? null} /> : null}
        {/* Being deleted, its line comes first and alone: its work stopped, nothing else is news (ADR 0088 §7). */}
        {org?.deletion ? (
          <DeletingNotice />
        ) : (
          <>
            <ConfirmEmailNotice />
            <InvitedNotice />
            <LiveCallNotices />
            <SetupNotice />
            <OutageNotices />
          </>
        )}
        {list.stale && !failed ? <HomeServerNotice retry={list.refetch} /> : null}
        {failed ? (
          <HomeServerError retry={list.refetch} />
        ) : empty ? (
          <FirstAgentEmpty />
        ) : (
          // One box for the stand-ins and the rows that take their place: the stand-ins fade over the rows as they land.
          <View collapsable={false}>
            {load.skeleton ? (
              <SkeletonOver leaving={load.landing}>
                {/* Recentes as it will stand (closed if the person closed it, no count until it is known): a header
                  tapped meanwhile still opens or closes it. */}
                <CollapsibleSection
                  title={t("mobile.chats.recent")}
                  collapsed={collapsed.includes("recent")}
                  onToggle={() => toggle("recent")}
                >
                  <SkeletonList rows={6} roomy />
                </CollapsibleSection>
              </SkeletonOver>
            ) : null}
            {list.loading ? null : layout.order.filter((part) => shows(layout, part)).map((part) => parts[part])}
          </View>
        )}
        {others.length > 0 && shows(layout, LAST_PART) ? (
          <CollapsibleSection
            title={t(modeKey(org, "shell.otherChannels"))}
            collapsed={collapsed.includes("otherChannels")}
            onToggle={() => toggle("otherChannels")}
            hold={holdFor(LAST_PART, t(modeKey(org, "shell.otherChannels")))}
          >
            {/* In the list's own rows, as every channel of the home: the tile, the name, the chevron to open it. */}
            {others.map((o, i) => (
              <ListRow
                key={o.id}
                divider={i > 0}
                leading={<ChannelTile channelId={o.id} icon="lock" size={LIST_AVATAR} />}
                title={`#${o.name}`}
                {...(o.topic ? { sub: o.topic, subLines: 1 } : {})}
                chevron
                accessibilityRole="button"
                opens={!opener}
                onPress={() =>
                  opener ? opener.open({ channelId: o.id, threadId: null }) : router.push(chatHref(o.id))
                }
              />
            ))}
          </CollapsibleSection>
        ) : null}
      </LargeTitleScreen>
    </UnreadRows>
  );
}
