import { useSetChatPrefs, useWikiGraph } from "@agenteschat/client";
import { relativeTime } from "@agenteschat/client/lib/format";
import {
  buildWikiScene,
  SCENE_PAGES,
  WIKI_VIEWS,
  type WikiScene,
  type WikiView,
  wikiViewOf,
} from "@agenteschat/client/lib/wiki-scene";
import { Stack, useIsFocused } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { Button, Filters, Icon, IconButton, insetPastFold, Segmented, Text, useFoldRoom, useTheme } from "@/ui";
import { barTitleStyle } from "@/ui/navigation";
import { ThemeSchemeOverride } from "@/ui/theme";
import { Constellation } from "../constellation/Constellation";
import { linkCount, mostLinked, pagesMap, type StarMap } from "../constellation/logic";
import { useDirectory, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { PushedHeader } from "../shared/parts";
import { openWikiPage } from "./WikiScreen";
import {
  WIKI_MAP_READY_MS,
  type WikiMapCall,
  wikiMapEvent,
  wikiMapScript,
  wikiMapStays,
  wikiMapUrl,
} from "./wiki-map-page";

/** The night stays in both themes behind the stars (the constellation's own). */
const NIGHT = "#070b14";
/**
 * The bar over the night: its title and back in white whatever the theme (the theme's ink is near black in light,
 * unreadable on the night). The title keeps the bar's own type (`barTitleStyle`: Material 3's Title Large on Android),
 * since this style takes the place of the stack's.
 */
const NIGHT_BAR = {
  headerTintColor: "#ffffff",
  headerTitleStyle: barTitleStyle("#ffffff"),
  headerShown: true,
} as const;
/** Full screen: the map alone, no bar (its × in the corner brings everything back). */
const NIGHT_FULL = { ...NIGHT_BAR, headerShown: false } as const;

type MapFilter = "all" | "agent" | `folder:${string}`;

/** The stars a filter keeps, and only the links between them (as the web's graph filters). */
export function filterMap(map: StarMap, filter: MapFilter): StarMap {
  if (filter === "all") return map;
  const keep = new Set(
    map.stars
      .filter((s) =>
        filter === "agent" ? Boolean(s.agentId) : (s.folder ?? "").split("/")[0] === filter.slice("folder:".length),
      )
      .map((s) => s.id),
  );
  return {
    stars: map.stars.filter((s) => keep.has(s.id)),
    links: map.links.filter((l) => keep.has(l.from) && keep.has(l.to)),
  };
}

/**
 * The wiki's whole map, as the web's "Grafo", drawn as the person last chose (`wikiView`, the same choice as the
 * web's): a brain, a town, metro lines or bookshelves (the web's own canvas views, in a WebView), or the plain graph:
 * every page a star (the most linked bigger, an agent's page in its color), every [[link]] a line, filtered by who
 * wrote them or the top folder. The night fills the whole screen behind a clear bar (on both platforms, as over an
 * agent's sky): its title, its back and the status bar in white over the night. Drag and pinch to explore, a tap
 * lights a page's links, the line at the bottom opens it. Full screen hides the bar, the views, the filters and the line:
 * the map alone, its × (or the system's back) brings them back.
 */
export function WikiMapScreen() {
  // The graph always draws a night sky. Its filters and retry button need the same contrast in daylight.
  return (
    <ThemeSchemeOverride scheme="dark">
      <NightMap />
    </ThemeSchemeOverride>
  );
}

function NightMap() {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const chosen = wikiViewOf(useOrg().org?.chatPrefs);
  const setPrefs = useSetChatPrefs(orgId);
  // A server without the map's page: the plain graph, and a line saying why.
  const [noPage, setNoPage] = useState(false);
  const view: WikiView = noPage ? "graph" : chosen;
  const graph = useWikiGraph(orgId, true, view !== "graph");
  const dir = useDirectory();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const { height } = useWindowDimensions();
  // Folded like a book (ADR 0212), the line that opens the page (a button as wide as the screen) keeps to the half
  // past the fold; the night passes under it.
  const foldSide = useFoldRoom();
  const [filter, setFilter] = useState<MapFilter>("all");
  const [alone, setAlone] = useState(false);
  // Only while the map is on top: a page pushed over it keeps the system's back for itself.
  useEffect(() => {
    if (!alone || !focused) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setAlone(false);
      return true;
    });
    return () => sub.remove();
  }, [alone, focused]);
  const [picked, setPicked] = useState<string | null>(null);
  const full = useMemo(() => (graph.data ? pagesMap(graph.data) : null), [graph.data]);
  const map = useMemo(() => (full ? filterMap(full, filter) : null), [full, filter]);
  const heart = map ? mostLinked(map) : null;
  const star = map?.stars.find((s) => s.id === picked) ?? map?.stars.find((s) => s.id === heart);
  const folders = useMemo(
    () => [...new Set((full?.stars ?? []).map((s) => (s.folder ?? "").split("/")[0] ?? ""))].filter(Boolean).sort(),
    [full],
  );
  const scene = useMemo<WikiScene | null>(
    () =>
      graph.data
        ? buildWikiScene(
            graph.data,
            dir.agents.map((a) => ({ id: a.id, name: a.name, ...agentLook(a) })),
            { otherLabel: t("wiki.scene.other"), maxPages: SCENE_PAGES.phone },
          )
        : null,
    [graph.data, dir.agents, t],
  );
  const [scenePick, setScenePick] = useState<string | null>(null);
  const [folderPick, setIsolate] = useState(-1);
  const drawn = view !== "graph" && scene;
  // A filter on a folder the wiki no longer draws apart lifts by itself.
  const isolate = drawn && folderPick < scene.folders.length ? folderPick : -1;
  const page = drawn ? scene.pages.find((p) => p.slug === scenePick) : undefined;
  const latest = drawn ? scene.events[0] : undefined;
  const items = drawn
    ? [{ key: "-1", label: t("wiki.allPages") }, ...scene.folders.map((f, i) => ({ key: String(i), label: f.name }))]
    : [
        { key: "all", label: t("wiki.allPages") },
        ...(full?.stars.some((s) => s.agentId) ? [{ key: "agent", label: t("wiki.graphAgents") }] : []),
        ...folders.map((f) => ({ key: `folder:${f}`, label: f })),
      ];
  const foot = (title: string, sub: string, onPress: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={t("mobile.constellation.openHint")}
      onPress={onPress}
      style={({ pressed }) => [
        styles.foot,
        { paddingBottom: insets.bottom + 12 },
        foldSide && insetPastFold(foldSide, 0),
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.footText}>
        <Text variant="body" style={styles.footTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text variant="footnote" style={styles.footSub} numberOfLines={1}>
          {sub}
        </Text>
      </View>
      <Icon name="right" size={16} color="rgba(255,255,255,0.55)" />
    </Pressable>
  );
  const agentName = (id: string | null) => (id ? (dir.agentById.get(id)?.name ?? "") : "");
  return (
    <View style={styles.fill}>
      {drawn ? (
        <SceneMap
          kind={view}
          scene={scene}
          focus={scenePick}
          isolate={isolate}
          top={alone ? insets.top + 8 + 44 + 8 : headerHeight + 8 + 44 + 8 + (items.length > 1 ? 48 : 0)}
          bottom={alone ? insets.bottom + 16 : insets.bottom + 88}
          onFocus={setScenePick}
          onMissing={() => setNoPage(true)}
        />
      ) : null}
      {!drawn && map && map.stars.length > 0 ? (
        <Constellation
          map={map}
          selected={star?.id ?? null}
          height={height}
          onSelect={(id) => (id === star?.id ? openWikiPage(id) : setPicked(id))}
        />
      ) : null}
      <PushedHeader
        title={t("wiki.graph")}
        plate
        actions={[
          {
            icon: "fullscreen",
            sf: "arrow.up.left.and.arrow.down.right",
            label: t("common.fullScreen"),
            onPress: () => setAlone(true),
          },
        ]}
      />
      <Stack.Screen options={alone ? NIGHT_FULL : NIGHT_BAR} />
      {/* Light over the night only while the map shows: a screen pushed over it gets the app's own back. */}
      {focused ? <StatusBar style="light" /> : null}
      {/* Right under the clear bar, wherever the system put its bottom edge (never a guessed height). */}
      {alone ? (
        <View style={[styles.exit, { top: insets.top + 8 }]}>
          <IconButton icon="x" plate label={t("common.exitFullScreen")} onPress={() => setAlone(false)} />
        </View>
      ) : null}
      {/* Hidden, not gone, in full screen: the filters come back scrolled where they were. */}
      <View style={[styles.filters, { top: headerHeight + 8 }, alone && styles.gone]}>
        <View style={styles.views}>
          <Segmented
            wide
            items={WIKI_VIEWS.map((v) => ({ key: v, label: t(`wiki.scene.${v}`) }))}
            value={view}
            onChange={(key) => {
              setNoPage(false);
              setScenePick(null);
              setPrefs.mutate({ wikiView: key as WikiView });
            }}
          />
        </View>
        {noPage && chosen !== "graph" ? (
          <Text variant="footnote" style={[styles.dim, styles.views]}>
            {t("wiki.scene.unavailable")}
          </Text>
        ) : null}
        {items.length > 1 ? (
          <Filters
            items={items}
            value={drawn ? String(isolate) : filter}
            onChange={(key) => {
              if (drawn) {
                setIsolate(Number(key));
                if (page && Number(key) >= 0 && page.folder !== Number(key)) setScenePick(null);
              } else {
                setFilter(key as MapFilter);
                setPicked(null);
              }
            }}
          />
        ) : null}
      </View>
      {graph.isLoading ? <ActivityIndicator color="#ffffff" style={styles.center} /> : null}
      {graph.isError && !graph.data ? (
        <View style={styles.center}>
          <Text variant="subhead" style={styles.dim}>
            {t("common.loadFailed")}
          </Text>
          <Button
            variant="secondary"
            size="sm"
            centered
            label={t("mobile.common.retry")}
            onPress={() => void graph.refetch()}
          />
        </View>
      ) : null}
      {(drawn ? scene.pages.length === 0 : map && map.stars.length === 0) ? (
        <View style={styles.center}>
          <Text variant="subhead" style={styles.dim}>
            {t("agentPage.activity.noneFilter")}
          </Text>
        </View>
      ) : null}
      {drawn && page && !alone
        ? foot(
            page.title,
            [scene.folders[page.folder]?.name, t("mobile.wiki.links", { count: page.links.length })]
              .filter(Boolean)
              .join(" · "),
            () => openWikiPage(page.slug),
          )
        : null}
      {drawn && !page && latest && !alone
        ? foot(
            t(latest.kind === "edited" ? "wiki.scene.edited" : "wiki.scene.read", {
              agent: agentName(latest.agentId),
              page: scene.pages[latest.page]?.title ?? "",
            }),
            [t("wiki.scene.live"), relativeTime(t, i18n.language, new Date(latest.at).toISOString())].join(" · "),
            () => {
              const p = scene.pages[latest.page];
              if (p && isolate >= 0 && p.folder !== isolate) setIsolate(-1);
              setScenePick(p?.slug ?? null);
            },
          )
        : null}
      {!drawn && star && map && !alone ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint={t("mobile.constellation.openHint")}
          onPress={() => openWikiPage(star.id)}
          style={({ pressed }) => [
            styles.foot,
            { paddingBottom: insets.bottom + 12 },
            foldSide && insetPastFold(foldSide, 0),
            pressed && styles.pressed,
          ]}
        >
          <View style={styles.footText}>
            <Text variant="body" style={styles.footTitle} numberOfLines={1}>
              {star.title}
            </Text>
            <Text variant="footnote" style={styles.footSub} numberOfLines={1}>
              {[star.folder, t("mobile.wiki.links", { count: linkCount(map, star.id) })].filter(Boolean).join(" · ")}
            </Text>
          </View>
          <Icon name="right" size={16} color="rgba(255,255,255,0.55)" />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * A canvas view of the map: the server's `/wiki-map.html`, sent the scene once it says `ready` and again on every
 * change. A page that never says it (a server older than it) hands the screen back to the plain graph.
 */
function SceneMap({
  kind,
  scene,
  focus,
  isolate,
  top,
  bottom,
  onFocus,
  onMissing,
}: {
  kind: Exclude<WikiView, "graph">;
  scene: WikiScene;
  focus: string | null;
  isolate: number;
  top: number;
  bottom: number;
  onFocus: (slug: string | null) => void;
  onMissing: () => void;
}) {
  const server = serverUrl();
  const { reducedMotion } = useTheme();
  const web = useRef<WebView<object>>(null);
  const [ready, setReady] = useState(false);
  const call = (c: WikiMapCall) => web.current?.injectJavaScript(wikiMapScript(c));
  const missing = useRef(onMissing);
  missing.current = onMissing;
  useEffect(() => {
    if (ready) return;
    const late = setTimeout(() => missing.current(), WIKI_MAP_READY_MS);
    return () => clearTimeout(late);
  }, [ready]);
  // The filter and the picked page go with it: another view is a stage drawn afresh.
  const now = useRef({ isolate, focus });
  now.current = { isolate, focus };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the scene is sent whole when any of it changes.
  useEffect(() => {
    if (ready) call({ type: "scene", kind, scene, reduced: reducedMotion, top, bottom, ...now.current });
  }, [ready, kind, scene, reducedMotion, top, bottom]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sent as it changes.
  useEffect(() => {
    if (ready) call({ type: "focus", slug: focus });
  }, [ready, focus]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sent as it changes.
  useEffect(() => {
    if (ready) call({ type: "isolate", folder: isolate });
  }, [ready, isolate]);
  return (
    <WebView
      ref={web}
      source={{ uri: wikiMapUrl(server) }}
      originWhitelist={[new URL(server).origin]}
      onShouldStartLoadWithRequest={(request) => wikiMapStays(server, request.url)}
      incognito
      javaScriptEnabled
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      androidLayerType="hardware"
      style={[StyleSheet.absoluteFill, styles.fill]}
      // A page loading again (its process was ended) says `ready` again and is sent everything anew.
      onLoadStart={() => setReady(false)}
      onHttpError={onMissing}
      onError={onMissing}
      onMessage={(e) => {
        const event = wikiMapEvent(server, e.nativeEvent);
        if (event?.type === "ready") setReady(true);
        else if (event?.type === "focus") onFocus(event.slug);
      }}
      onContentProcessDidTerminate={() => web.current?.reload()}
      onRenderProcessGone={() => web.current?.reload()}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: NIGHT },
  filters: { position: "absolute", left: 0, right: 0, gap: 8 },
  gone: { display: "none" },
  exit: { position: "absolute", right: 16 },
  views: { marginHorizontal: 16 },
  center: { position: "absolute", left: 16, right: 16, top: "45%", alignItems: "center", gap: 12 },
  dim: { color: "rgba(255,255,255,0.72)", textAlign: "center" },
  foot: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: "rgba(7,11,20,0.86)",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(255,255,255,0.14)",
  },
  footText: { flex: 1, minWidth: 0, gap: 2 },
  footTitle: { color: "#ffffff", fontWeight: "600" },
  footSub: { color: "rgba(255,255,255,0.66)" },
  pressed: { opacity: 0.8 },
});
