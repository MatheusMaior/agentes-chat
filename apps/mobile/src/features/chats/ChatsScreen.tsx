import { keys, RECENT_PREFETCH, useChannels, useRecents, useSidebarView } from "@agenteschat/client";
import { canTalk, listsAgent } from "@agenteschat/client/lib/audience";
import { waitingComputerByAgent } from "@agenteschat/client/lib/machine-outages";
import { isRightHand, rightHandOf } from "@agenteschat/client/lib/right-hand";
import { WORKING_POLL_MS } from "@agenteschat/client/lib/working";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { Stack, useIsFocused, useNavigation } from "expo-router";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackHandler, Platform } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { frameClock } from "@/agent/clock";
import { afterLaunch } from "@/lib/after-launch";
import { markFirstRows } from "@/lib/perf";
import { hydrateSavedChat } from "@/lib/snapshot";
import { STORED } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import {
  type ArtPlace,
  LargeTitleScreen,
  ListRow,
  type PullPlace,
  ROOMY_ROW,
  SkeletonList,
  SkeletonOver,
  StepsAside,
  TakesOver,
  useFirstLoad,
  useOwnFoot,
  useReducedMotion,
  useToast,
  useWide,
} from "@/ui";
import { router } from "@/ui/navigation";
import { useFieldGlass } from "@/ui/useFieldSurface";
import { LiveCallNotices } from "../calls/entry";
import { useRowMenus } from "../channel-sectors/menus";
import { betweenGestures, prepareRecent, prepareScreen } from "../chat/prepare-screen";
import { useRowMyHandle, useRowNamesComputers } from "../chat/row-data";
import { useRowEnv } from "../chat/row-env";
import { whenIdle } from "../chat/screen/reach";
import { SetupNotice } from "../computer/SetupWait";
import { foldClock, useTellsDrawn } from "../launch/fold";
import { LOGO_LOOK, pageAt } from "../launch/logic";
import { chatHref } from "../links/logic";
import { useOpenStart } from "../me/useStart";
import { useMenuFrame } from "../menu/PullToMenu";
import { WorkspaceTitle } from "../menu/WorkspaceTitle";
import { useOpenDm } from "../new/useOpenDm";
import { OutageNotices } from "../outages/OutageNotice";
import { useMachineOutages } from "../outages/queries";
import { RightHandAsk } from "../right-hand/Pin";
import { teamArrivals } from "../right-hand/team-arrivals";
import { FirstUse } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId, usePullRefresh } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ChannelTile } from "../shared/parts";
import { useHiddenAgents, useWorkingNow } from "../shared/queries";
import { SheetHostProvider } from "../shared/SheetHost";
import { useTabHeader } from "../shared/tabHeader";
import { useUnanswered } from "../shared/unanswered";
import { alongInAccessory } from "../work-along/logic";
import { useHasWorkAlong } from "../work-along/WorkAlong";
import { ChatsSplit, OpenFirstChat, SplitHandoff } from "./ChatsSplit";
import { ConfirmEmailNotice } from "./ConfirmEmailNotice";
import { DeletingNotice } from "./DeletingNotice";
import { filterCounts, filterRows, type ListFilter } from "./filter";
import { FirstAgentEmpty, Greeting } from "./Greeting";
import { HomeRow } from "./HomeRow";
import {
  CollapsibleSection,
  LandRow,
  LIST_MOVE,
  type SectionAction,
  type SectionHold,
  SeeAllRow,
  useCollapsedSections,
} from "./HomeSection";
import { HomeServerError, HomeServerNotice } from "./HomeServerError";
import { HomeSky, HomeSkyBar } from "./HomeSky";
import { HomeWidgets } from "./HomeWidgets";
import { type HidablePart, type HomePart, LAST_PART, setShown, shows } from "./home-layout";
import { holdChatsHome } from "./home-push";
import { InvitedNotice } from "./InvitedNotice";
import { ListFilters, NoneLeft } from "./ListFilters";
import {
  agentStarters,
  type ConversationRow,
  closedUnread,
  favoriteKeyOf,
  favoritesFirst,
  type HomeSectorSection,
  hasUnreadMark,
  keptWhenClosed,
  LIST_MAX,
  pinnedRows,
  recentRows,
  rightHandPin,
  sectorSections,
  withoutQuietGeneral,
} from "./logic";
import { type PinnedItem, PinnedStrip } from "./PinnedStrip";
import { PullAgent } from "./PullAgent";
import { usePins } from "./pins";
import { RecentPlaceRow } from "./RecentPlaceRow";
import { firstChatOf, useChatOpener } from "./split";
import { TeamPeek } from "./TeamPeek";
import { teamPeekers } from "./team-peek";
import { UnreadHint, UnreadRows, WORDS } from "./UnreadHint";
import { getHomeLayout, setHomeLayout, useHomeLayout } from "./useHomeLayout";
import { useRowStates } from "./useHomeNow";
import { openArrange, useHomeViews } from "./useHomeViews";
import { useListView } from "./useListView";
import { useReadAll } from "./useReadAll";
import { useConversationRows, useRowReader } from "./useRows";
import { useWaitingItems } from "./useWaitingItems";

/** Faces of the home that move, the pinned ones at work first, then the first rows (a long list stays light). */
const LIVE_ROWS = 6;
/**
 * A list, or a section of Setores, up to this long glides its rows to their new places as they reorder; a longer one (a
 * workspace with hundreds of channels) jumps, or each new message would start a native transition on every row.
 */
const MOVING_ROWS = 30;
/**
 * The team peeking past the list's end (`TeamPeek`) where the list reports a pull there: iOS bounces past its end;
 * Android's list stops at it (as in a conversation, `ChatPeek`).
 */
const PEEK = Platform.OS === "ios";
/** A wide window's tab bar holds the work line in its accessory (iOS 26), over the bar: the faces would rise behind it. */
const ACCESSORY = alongInAccessory(Platform.OS, Platform.Version);
/** No favorite of the person's own choosing. */
const NO_FAVORITES: readonly string[] = [];
/** The bar's title: the workspace you are in, which the list's scroll folds (one function, so the bar stays as it is). */
const workspaceTitle = (y: SharedValue<number>) => <WorkspaceTitle y={y} />;
/** The sky behind the bar, and what of it the bar stands on once the list goes under it. */
const sky = (at: ArtPlace) => <HomeSky at={at} />;
const skyBar = (at: ArtPlace) => <HomeSkyBar at={at} />;

/** The list's "See all", pushed: every conversation of the ones it shows. */
const openWhole = (show: ListFilter) =>
  router.push(show === "all" ? "/conversations/recent" : `/conversations/recent?show=${show}`);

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
 * Conversas, the home: the workspace's name and you in the bar, over a light sky, and the right hand's own field under
 * it (no greeting: the home stays clean). Under the field, the workspace's own computer while it is being
 * prepared, and a notice per computer that went offline with agents waiting for it. Then Início's widgets (the way to
 * Dashboards, ADR 0135 §15), a strip that scrolls sideways and says by itself what it is, and the conversations: under
 * three words that choose which of them show (`ListFilters`: all, unread, waiting on me), every one by its latest
 * activity with no grouping, the favorites the person chose leading, or by the person's sections or sectors (the menu
 * at the words' end). The list opens with a screen of rows and grows as its end comes near. Which parts show, in what
 * order, whether the favorites stand on a strip of faces instead, and whether the right hand's field stands under the
 * title are the person's (Você › Personalizar Conversas, `useHomeLayout`). An agent's row and face say it waits on
 * your ok, waits for its computer, or what it is doing. A row swiped left pins it (or takes it off), the long press's
 * menu has the rest. While the list loads, rows of its own shape stand in (no spinner); when it lands they fade away
 * over the rows, which come in one after the other, and from then on a row that changes place travels there. Unread
 * ones out of sight have a pill at that edge of the list (`UnreadHint`). The search and "New" are the bar's at the foot
 * (`features/tabs`), Threads in the menu. Empty, it invites the first agent. Nothing opens over it on its own: the offer
 * to turn on notifications comes as a line in the right hand's conversation. When the server doesn't answer it says so
 * (`HomeServerError`), over the kept rows as a card, and tries again on its own. A personal workspace (ADR 0159), while
 * its person is alone in it, leaves a quiet #general out. Pulled past its last row, the team peeks up from behind the
 * bar at the foot (iOS, `TeamPeek`); archived channels are in You › Work.
 */
export function ChatsScreen() {
  // On a large screen (ADR 0212: the iPhone Duo's inner display) the list and the open conversation side by side, each
  // pane with its own bar: the tab's bar would stand over both.
  const wide = useWide();
  const home = (
    <SheetHostProvider>
      <UnreadRows>
        <Home />
      </UnreadRows>
    </SheetHostProvider>
  );
  return (
    <>
      <Stack.Screen options={wide ? SPLIT_OPTIONS : LIST_OPTIONS} />
      <SplitHandoff wide={wide} />
      {wide ? <ChatsSplit list={home} /> : home}
    </>
  );
}

/** Said either way: a screen's options merge, so the bar the split hid stays hidden until it is shown again. */
const SPLIT_OPTIONS = { headerShown: false };
const LIST_OPTIONS = { headerShown: true };

/** Losing focus stops the poll and idle preparation without redrawing Home's rows. */
function HomeFocus({
  onFresh,
  recent,
  filtered,
  onWhole,
}: {
  onFresh: (keys: ReadonlySet<string>) => void;
  recent: string;
  /** The list shows only some of the conversations. */
  filtered: boolean;
  /** Shows them all again. */
  onWhole: () => void;
}) {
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
  // Android's back takes the whole list back before it leaves the app, as messaging apps there do.
  useEffect(() => {
    if (!focused || !filtered) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onWhole();
      return true;
    });
    return () => sub.remove();
  }, [focused, filtered, onWhole]);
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
  const header = useTabHeader();
  // A pull to the right uncovers the menu under the home (ADR 0035); the workspace's name in the bar opens it too.
  const pullToMenu = useMenuFrame();
  const dir = useDirectory();
  const toast = useToast();
  // A team's conversations by latest activity, by the person's sections, or by sector: the menu at the end of the words
  // over the list.
  const views = useHomeViews();
  // Which conversations show, by the words over them, and how many rows of them so far.
  const { filter, listed, held, choose, more } = useListView(orgId);
  const showAll = useCallback(() => choose("all"), [choose]);
  // Each row kept while nothing in it changes, and what it says worked out here once for all of them: a row redraws
  // only when its own changed.
  const list = useConversationRows();
  const { factsOf, waitsOf } = useRowReader();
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

  const outages = useMachineOutages();
  const offline = useMemo(() => waitingComputerByAgent(outages.outages), [outages.outages]);
  const { hidden } = useHiddenAgents();
  const pull = usePullRefresh(async () => {
    const rest = Promise.allSettled([waiting.refetch(), outages.refetch()]);
    const came = await list.refetch();
    // Without the lists it is over: the rest would only hold the page down for what isn't coming either.
    if (came) await rest;
    return came;
  });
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
  // What a row or a face says instead of its last message, for the agents never talked to as well (a pinned one stands
  // on the strip).
  const stateOf = useRowStates({ rows: list.rows, work, waiting: waiting.items, offline });
  const pins = usePins();
  // The favorites the person chose. Day one's (the agents they made, ADR 0260) are rows of the list already.
  const favorites = pins.chosen ? pins.favorites : NO_FAVORITES;
  // The list by the person's sections, or by sector: only whole, a few of the conversations need no grouping.
  const grouped = views.view === "sectors";
  // Every conversation by its latest activity, Favoritos leading it, each with a small pin; with their strip turned on,
  // they are in their place among the others (the strip holds the pins).
  const byActivity = recentRows(withoutQuietGeneral(pinned.rows, hideGeneral));
  const recent = pinsShown ? byActivity : favoritesFirst(byActivity, favorites, starters);
  const favorite = useMemo(() => new Set(favorites), [favorites]);
  const pinMark = (r: ConversationRow) => !pinsShown && !grouped && favorite.has(favoriteKeyOf(r) ?? "");
  // What the words over the list look for is looked for in every conversation, the ones the whole list leaves out too:
  // the right hand's, whose place is its own field, and a quiet #general.
  const every = recentRows(list.rows);
  const waits = (r: ConversationRow) => waitsOf(r, stateOf(r));
  const counts = filterCounts(every, waits);
  // Some of the conversations, standing in the whole list's place while a word chose them.
  const some = listed === "all" || recent.length === 0 ? null : { of: listed, rows: filterRows(every, listed, waits) };
  // Reading all of it at once, and the ways to see it.
  const readAll = useReadAll(every);
  const listMenu = useMemo(() => [...readAll, ...views.menu], [readAll, views.menu]);
  // Seções: Favoritos, then the same conversations in the person's own sections, the channels in none and the DMs (in
  // Setores, Agentes and each sector's before the people's).
  const sectors = useMemo(() => {
    if (!grouped) return [];
    const lead = pinsShown ? [] : pinnedRows(pinned.rows, starters, favorites);
    return sectorSections(withoutQuietGeneral(pinned.rows, hideGeneral), ownSections ?? [], views.sectors, lead);
  }, [grouped, views.sectors, pinned.rows, hideGeneral, ownSections, pinsShown, starters, favorites]);
  // In the split with nothing open yet, the most recent conversation opens beside the list (the right hand's after
  // every row of Recentes: it is never one of them).
  const first = opener ? firstChatOf(pinned.pin ? [...recent, pinned.pin] : recent) : null;
  // A list that failed to load isn't an empty workspace: it says the server didn't answer, through every new try until
  // it does. A #general left out of sight still counts: the home keeps the right hand's field.
  const failed = useUnanswered(list.reads, orgId) && list.rows.length === 0;
  // The kept rows weren't loaded again: their tries are over, or the person pulled for them and nothing came.
  const old = (list.stale || pull.missedAt > list.loadedAt) && !failed;
  // Who peeks past the end: the right hand in the middle, then the agents of the latest conversations (none hidden);
  // nobody while the work line stands over a wide window's bar, or while the list isn't there.
  const along = useHasWorkAlong();
  const atFoot = useOwnFoot();
  const peekers =
    PEEK && !(ACCESSORY && along && !atFoot) && !list.loading && !failed
      ? teamPeekers(rightHand && canTalk(rightHand) ? rightHand.id : null, recent, hidden).join(" ")
      : "";
  // Agents already in the team (in Agentes, a pinned one on the strip) leave out the invitation to make the first one:
  // every one the Agents tab lists (`listsAgent`), those I only edit included, though none of them is one to start.
  const teamListed = dir.agents.some((a) => !isRightHand(a) && listsAgent(org, a));
  const empty = !list.loading && !failed && pinned.rows.length === 0 && !teamListed;
  // The first load: the rows arrive over the stand-ins (a refetch plays nothing).
  const load = useFirstLoad(list.loading);
  const reduced = useReducedMotion();
  const glass = useFieldGlass();
  const hasRows = list.rows.length > 0;
  useEffect(() => {
    if (hasRows) markFirstRows();
  }, [hasRows]);

  // The app opens on it (`LaunchSplash`): the opening's sky folds into this one, and the page comes up after it.
  useTellsDrawn();
  const comesUp = useAnimatedStyle(() => ({ transform: [{ translateY: pageAt(foldClock.value) }] }));

  const ask = pinned.pin && !failed && !list.loading ? <RightHandAsk row={pinned.pin} onStart={startDm} /> : null;
  const bare = empty || failed;
  // Pulled down, the right hand comes up for the news; before there is one, the app's own.
  const puller = useMemo(() => (rightHand ? agentLook(rightHand) : LOGO_LOOK), [rightHand]);
  const came = pull.came && !old && !failed;

  const holdLabel = t("sidebarFavorites.add");
  // A part's header, held: hide it (with the way back in the toast) or arrange them all.
  const holdFor = useCallback(
    (part: HidablePart, title: string): SectionHold => {
      const arrange: SectionAction = {
        key: "arrange",
        label: t("mobile.homeLayout.title"),
        icon: "filter",
        symbol: "slider.horizontal.3",
        onPress: openArrange,
      };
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
  // A part of Seções: the section's or the sector's name, or the favorites, the channels in none, the agents in none,
  // the direct messages.
  const sectionTitle = (section: HomeSectorSection) => {
    if (section.group) return section.group.name;
    if (section.kind === "favorites") return t("mobile.chats.favorites");
    if (section.kind === "dms") return t("mobile.chats.view.dms");
    if (section.kind === "agents") return t("shell.agents");
    return t("mobile.chats.view.channels");
  };
  // The faces that move: the pinned ones at work first (the strip leads the list), then the first rows; none of a
  // closed section.
  let live = 0;
  const strip = (pinsShown ? pinnedRows(pinned.rows, starters, favorites) : []).map((r): PinnedItem => {
    const facts = factsOf(r, stateOf(r));
    const moves = !collapsed.includes("pinned") && facts.face === "run" && live < LIVE_ROWS;
    if (moves) live++;
    return { row: r, facts, live: moves };
  });
  // The rows of one list, its first faces moving; `aside`, the whole one while some of its conversations stand in its
  // place: the hint for the unread ones passes over it. Swiped left: a row's keys; held: the menu (`HomeRow`). The
  // row's key is on the box that travels: a conversation that goes to the top with a new message moves there, and the
  // ones it passes move down.
  const rowsOf = (aside: boolean) => {
    let faces = live;
    return (r: ConversationRow, index: number, { closed = false, moves = true } = {}) => (
      <LandRow
        key={r.key}
        land={load.landing}
        fresh={fresh.has(r.key)}
        index={2 + index}
        moves={moves}
        unread={!aside && hasUnreadMark(r) ? r.key : null}
      >
        <HomeRow
          row={r}
          facts={factsOf(r, stateOf(r))}
          live={!closed && faces++ < LIVE_ROWS}
          favorite={menus.favoriteOf(r)}
          mark={menus.markOf(r)}
          onHold={menus.openRowMenu}
          holdLabel={holdLabel}
          holdActions={menus.rowActionsOf}
          pinned={pinMark(r)}
          {...(r.channelId ? {} : { onStart: startDm })}
        />
      </LandRow>
    );
  };
  const rowOf = rowsOf(some !== null);
  // One part of Seções, under its name.
  const sectorOf = (section: HomeSectorSection) => {
    const closed = sectorsFold.collapsed.includes(section.key);
    const place = { closed, moves: section.rows.length <= MOVING_ROWS };
    return (
      <CollapsibleSection
        key={section.key}
        title={sectionTitle(section)}
        roomy
        {...(section.group
          ? {
              // Closed, a section keeps what calls on me in sight, and one count for its channels.
              kept: section.rows.filter(keptWhenClosed).map((r, i) => rowOf(r, i, place)),
              unread: {
                count: closedUnread(section.rows),
                hot: section.rows.some(
                  (r) => (r.kind === "dm" && r.unread > 0) || (r.kind === "channel" && r.mentions > 0),
                ),
              },
            }
          : {})}
        collapsed={closed}
        onToggle={() => sectorsFold.toggle(section.key)}
      >
        {section.rows.map((r, i) => rowOf(r, i, place))}
      </CollapsibleSection>
    );
  };
  // The rows a list holds so far. A long one jumps where a short one glides its rows to their new places.
  const inList = (of: ListFilter, rows: readonly ConversationRow[], one: typeof rowOf) => {
    const here = rows.slice(0, held[of]);
    return here.map((r, i) => one(r, i, { moves: here.length <= MOVING_ROWS }));
  };
  // It holds all it will: only then does anything come after it, or its end would never be near.
  const holdsAll = (of: ListFilter, rows: readonly ConversationRow[]) => held[of] >= Math.min(rows.length, LIST_MAX);
  const seeAll = (of: ListFilter, rows: readonly ConversationRow[]) =>
    rows.length > LIST_MAX && holdsAll(of, rows) ? (
      <SeeAllRow label={t("mobile.chats.seeAll")} onPress={() => openWhole(of)} />
    ) : null;
  // Conversas' parts, each keyed, in the order the person chose (Você › Personalizar Conversas); a part turned off
  // isn't drawn at all (collapsing only folds it under its title).
  const parts: Record<HomePart, ReactNode> = {
    // "Continuar de onde parou": the one place I was last, on any device (the web's card on Início shows three).
    continue: resume ? (
      <LandRow key="continue" land={load.landing} fresh>
        <CollapsibleSection
          title={t("recents.title")}
          roomy
          collapsed={collapsed.includes("continue")}
          onToggle={() => toggle("continue")}
          hold={holdFor("continue", t("recents.title"))}
        >
          <RecentPlaceRow place={resume} roomy />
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
    recent: (
      <Fragment key="recent">
        {recent.length > 0 ? (
          // Glass is never brought in by an opacity (`Glass`): there it is just in its place.
          <LandRow land={load.landing && !glass} index={1} moves unread={WORDS}>
            <ListFilters value={filter} onChange={choose} counts={counts} menu={listMenu} />
          </LandRow>
        ) : null}
        {/* Another choice of conversations is another list: it comes in whole, fading, rather than rows crossing each
            other on their way to new places. */}
        <StepsAside aside={some !== null}>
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
          ) : grouped ? (
            sectors.map(sectorOf)
          ) : (
            inList("all", recent, rowOf)
          )}
          {grouped ? null : seeAll("all", recent)}
        </StepsAside>
        {some ? (
          <TakesOver key={some.of}>
            {some.rows.length > 0 ? inList(some.of, some.rows, rowsOf(false)) : <NoneLeft filter={some.of} />}
            {seeAll(some.of, some.rows)}
          </TakesOver>
        ) : null}
      </Fragment>
    ),
  };
  return (
    <LargeTitleScreen
      title={t("mobile.chats.title")}
      {...header}
      barTitle={workspaceTitle}
      // The sky stands behind the bar and scrolls with the list: the title is drawn with it.
      drawnTitle
      // An empty home has a sky of its own, in the card that invites the first agent.
      backdrop={empty ? undefined : sky}
      barGround={skyBar}
      below={bare ? undefined : <Greeting after={ask} room={layout.field && list.loading} />}
      moves={comesUp}
      pull={pull}
      pullArt={(at: PullPlace) => <PullAgent at={at} look={puller} came={came} />}
      frame={pullToMenu}
      of={orgId}
      shows={filter}
      grows={{ of: `${orgId} ${listed}`, more }}
      // Past the end, the team peeking up; over the list's edges, the way to unread rows out of sight.
      pastEnd={(scroll, sight) => (
        <>
          {peekers ? <TeamPeek scroll={scroll} agents={peekers} /> : null}
          <UnreadHint scroll={scroll} sight={sight} parts={layout} off={listed === "unread" || bare} />
        </>
      )}
    >
      <HomeFocus
        onFresh={setFresh}
        filtered={filter !== "all"}
        onWhole={showAll}
        recent={
          !opener
            ? recent
                .slice(0, RECENT_PREFETCH)
                .filter((r) => r.channelId && (r.kind === "dm" || r.kind === "channel"))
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
      {old ? <HomeServerNotice retry={list.refetch} /> : null}
      {/* One box for the stand-ins and the rows that take their place: the stand-ins fade over the rows as they land.
          A notice that comes or goes over it moves it there, instead of a jump as tall as the notice. */}
      <Animated.View collapsable={false} layout={reduced ? undefined : LIST_MOVE}>
        {failed ? (
          <HomeServerError retry={list.refetch} />
        ) : empty ? (
          <FirstAgentEmpty />
        ) : (
          <>
            {load.skeleton ? (
              <SkeletonOver leaving={load.landing}>
                <ListFilters value={filter} onChange={choose} menu={listMenu} />
                <SkeletonList rows={6} roomy />
              </SkeletonOver>
            ) : null}
            {list.loading ? null : layout.order.filter((part) => shows(layout, part)).map((part) => parts[part])}
          </>
        )}
        {(grouped || holdsAll("all", recent)) && others.length > 0 && shows(layout, LAST_PART) ? (
          <StepsAside aside={some !== null}>
            <CollapsibleSection
              title={t(modeKey(org, "shell.otherChannels"))}
              roomy
              collapsed={collapsed.includes("otherChannels")}
              onToggle={() => toggle("otherChannels")}
              hold={holdFor(LAST_PART, t(modeKey(org, "shell.otherChannels")))}
            >
              {/* In the list's own rows, as every channel of the home: the tile, the name, the chevron to open it. */}
              {others.map((o) => (
                <ListRow
                  key={o.id}
                  roomy
                  leading={<ChannelTile channelId={o.id} icon="lock" size={ROOMY_ROW.avatar} />}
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
          </StepsAside>
        ) : null}
      </Animated.View>
    </LargeTitleScreen>
  );
}
