import { composioOffText } from "@agenteschat/client/lib/composio";
import { isServerUrl } from "@agenteschat/client/lib/custom-tools";
import { can } from "@agenteschat/client/lib/permissions";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { CodeWords, GroupedList, GroupedRow, Locked, RefreshControl, SearchField, SkeletonList, Text } from "@/ui";
import type { HeaderAction } from "@/ui/headerActions";
import { router } from "@/ui/navigation";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { SheetHostProvider } from "../shared/SheetHost";
import { AddressRow, kindOf, Lockup, openCategory, ShelfRow, useGallery, useStoreWords } from "./ConnectorsScreen";
import { openAddress as openAddressScreen } from "./connect";
import { FeaturedCards } from "./FeaturedCards";
import {
  catalogShelves,
  galleryTiles,
  SHELF_ROWS,
  type Shelf,
  SUGGESTED,
  searchStore,
  suggestionsOf,
  tileConnected,
} from "./logic";
import { CONNECTORS } from "./nav";
import type { StoreDef } from "./plugins";

/** The featured cards at the top: the suggested services that open here, not connected yet (`suggestionsOf`). */
const FEATURED = 6;

/**
 * The app store on the phone (ADR 0016 addendum of 2026-12-13), the web's dialog as a pushed screen (or a sheet from
 * the iPhone's places menu): the large title and the search of the system, "Manage apps" leading to Apps (what is
 * connected, Settings' page), then the catalog: the suggestions as cards, then each category in shelves that slide
 * sideways, three services a column (the mark at 44, the name, one line of what it is), "Ver todos" opening the whole
 * category on a screen of its own. A search lists what matches in one column, best first as on the web, what is
 * connected with its check; a pasted address connects a server from the search itself, as "+" does. What isn't open yet is left out rather than
 * shown dead. A service opens its own page, whose Conectar goes straight to its sign-in. `personal`: whose apps it adds
 * (Apps' tab), else the team's for who manages apps and one's own for everyone else, as the web's store.
 */
export function AppStoreScreen({ personal, fromApps = false }: { personal?: boolean | undefined; fromApps?: boolean }) {
  return (
    <SheetHostProvider>
      <Store personal={personal} fromApps={fromApps} />
    </SheetHostProvider>
  );
}

function Store({ personal: asked, fromApps }: { personal: boolean | undefined; fromApps: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  // Whose apps it adds: Apps' tab, else the team's for who manages apps and one's own for everyone else.
  const side = (asked ?? !can(org, "manage_connectors")) ? "personal" : "team";
  const {
    catalog,
    connections,
    servers,
    mailAccounts,
    tabs,
    personal,
    list,
    frozen,
    manages,
    open,
    pluginCatalog,
    installs,
    plugins,
    coding,
    computerApps,
    devices,
    maestri,
    pair,
  } = useGallery(side);
  const pull = usePullRefresh(async () => {
    await Promise.all([
      catalog.refetch(),
      connections.refetch(),
      servers.refetch(),
      devices.refetch(),
      ...(pair ? [maestri.refetch()] : []),
      mailAccounts.refetch(),
      // A refetch asks even where the query is off: plugins only for who manages apps.
      ...(manages ? [pluginCatalog.refetch(), installs.refetch()] : []),
    ]);
  });
  const [q, setQ] = useState("");
  const { items, mailboxes } = tabs;
  const admin = manages && !frozen;
  // Adding: the team's for who manages apps, one's own for everyone.
  const mayAdd = !frozen && (manages || personal);
  const words = useStoreWords();
  const { name } = words;
  const searching = q.trim().length > 0;
  // What can be connected (not yet connected, open here): what isn't open yet isn't listed, a dead row teaches nothing.
  // A plugin stays on its shelf once an agent has it: it goes on another agent too (the check says it is on one).
  const offered: StoreDef[] = useMemo(
    () => [
      ...coding,
      ...galleryTiles(list, items)
        .filter((x) => x.opens && !x.connected)
        .map((x) => x.def),
      ...plugins,
    ],
    [list, items, plugins, coding],
  );
  // The suggested services are the featured cards at the top (each opens its page); the shelves under them are the
  // catalog by category.
  const featured = useMemo(() => {
    const opens = new Set(offered.map((d) => d.id));
    return suggestionsOf(list, items, FEATURED * 2, plugins)
      .filter((d) => opens.has(d.id))
      .slice(0, FEATURED);
  }, [offered, list, items, plugins]);
  const shelves = useMemo(() => catalogShelves(offered), [offered]);
  // A search finds what is connected too (it opens its page, which leads to the connection), and the plugins, in one
  // list, best first (the web's ranking).
  const results: { def: StoreDef; connected: boolean }[] = useMemo(
    () =>
      searching
        ? searchStore(
            t,
            (key) => i18n.exists(key),
            [
              ...galleryTiles(list, items).filter((x) => x.opens),
              ...coding.map((def) => ({ def, connected: def.connected })),
              ...plugins.map((p) => ({ def: p, connected: p.on.size > 0 })),
            ],
            q,
          )
        : [],
    [searching, list, q, items, t, i18n, plugins, coding],
  );
  // Without Composio here, the services that connect only through it are left out: admins read why.
  const composioOff = admin ? composioOffText(t, list, SUGGESTED) : null;
  // Connecting by an address: the one typed in the search when it is one.
  const address = mayAdd && isServerUrl(q.trim()) ? q.trim() : undefined;
  const openAddress = () => openAddressScreen({ url: address, personal });
  const shelfTitle = (shelf: Shelf<StoreDef>) => t(`connectors.category.${shelf.key}`);
  const catalogFailed = catalog.isError && !catalog.data;
  const connected = items.length + mailboxes.length + computerApps.reduce((sum, app) => sum + app.targets.length, 0);
  // A server the store doesn't list connects by its address, in the bar as every list's "+".
  const bar: HeaderAction[] = mayAdd
    ? [{ icon: "plus", sf: "plus", label: t("connectors.otherConnect"), onPress: openAddress }]
    : [];

  return (
    <PushedLargeTitle
      title={t("appStore.title")}
      grouped
      {...(bar.length > 0 ? { actions: bar } : {})}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      // The search's results make room for the keyboard, which a drag takes away.
      keyboard
    >
      {catalogFailed ? null : (
        <View style={styles.search}>
          <SearchField
            value={q}
            onChangeText={setQ}
            placeholder={t("mobile.connectors.search")}
            accessibilityLabel={t("mobile.connectors.search")}
            returnKeyType="search"
          />
        </View>
      )}
      {/* What is connected is cared for in Apps: from it, its back is the way there. */}
      {fromApps || searching ? null : (
        <View style={styles.group}>
          <GroupedList>
            <GroupedRow
              icon="plug"
              label={t("appStore.manage")}
              {...(connected > 0 ? { value: String(connected), figure: true } : {})}
              chevron
              onPress={() => router.push(CONNECTORS as never)}
            />
          </GroupedList>
        </View>
      )}
      {catalog.isLoading || connections.isLoading || servers.isLoading ? (
        // Loading: the rows' own shape, never a spinner.
        <SkeletonList rows={4} />
      ) : catalogFailed ? (
        // A catalog that didn't load is not an empty one: what happened, and the way to ask again.
        <LoadFailed onRetry={() => void catalog.refetch()} size="panel" />
      ) : searching ? (
        <>
          {/* A pasted address connects a server by it, from the search itself. */}
          {address ? <AddressRow url={address} onPress={openAddress} /> : null}
          {results.length === 0 ? (
            address ? null : (
              <NoResults
                title={t("common.noMatch", { q: q.trim() })}
                label={mayAdd ? t("connectors.otherConnect") : t("filters.clearSearch")}
                onPress={mayAdd ? openAddress : () => setQ("")}
              />
            )
          ) : (
            <Locked when={frozen} readable keepKeyboard style={styles.results}>
              {results.map(({ def: d, connected: isConnected }, i) => (
                <Lockup
                  key={d.id}
                  def={d}
                  name={name(d)}
                  text={words.text(d)}
                  kind={kindOf(d)}
                  connected={isConnected}
                  divider={i > 0}
                  onPress={() => open(d)}
                />
              ))}
            </Locked>
          )}
        </>
      ) : (
        <Locked when={frozen} readable keepKeyboard>
          <FeaturedCards defs={featured} name={name} text={words.text} kind={kindOf} onOpen={open} />
          {shelves.map((shelf) => (
            <ShelfRow
              key={shelf.key}
              title={shelfTitle(shelf)}
              defs={shelf.defs}
              name={name}
              text={words.text}
              kind={kindOf}
              connected={tileConnected}
              onOpen={open}
              // The whole category on a screen of its own, when the shelf has more than its first column.
              {...(shelf.defs.length > SHELF_ROWS ? { onAll: () => openCategory(shelf.key, personal) } : {})}
            />
          ))}
        </Locked>
      )}
      {composioOff ? (
        <Text variant="small" tone="muted" style={styles.note}>
          <CodeWords text={composioOff} />
        </Text>
      ) : null}
    </PushedLargeTitle>
  );
}

const styles = StyleSheet.create({
  search: { paddingHorizontal: 16, paddingBottom: 8 },
  group: { paddingHorizontal: 16, paddingTop: 8 },
  note: { paddingHorizontal: 16, paddingTop: 16 },
  // A search's matches: one column at the screen's sides.
  results: { paddingHorizontal: 16, paddingTop: 4 },
});
