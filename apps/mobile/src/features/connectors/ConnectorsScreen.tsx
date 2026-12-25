import {
  type ConnectorDef,
  type MailAccount,
  useCatalog,
  useComposioUsage,
  useConnections,
  useCustomServerAction,
  useCustomServers,
  useDisconnect,
  useGitHubApp,
  useMailAccounts,
  useMailAction,
  useMembers,
  usePluginCatalog,
  usePlugins,
  useTakeConnectionOffAgent,
} from "@agenteschat/client";
import { computerAppOpeners } from "@agenteschat/client/lib/coding-store";
import { composioUsageText, nearComposioLimit } from "@agenteschat/client/lib/composio";
import {
  type ConnectedItem,
  connectedItems,
  isMcpItem,
  itemName,
  personalAllowed,
  personalOfText,
  personalServesAgents,
} from "@agenteschat/client/lib/connected";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { serverAppToSetUp } from "@agenteschat/client/lib/github-app";
import { useMaestri } from "@agenteschat/client/lib/maestri";
import { choiceOf, MAIL_BRANDS, mailboxName } from "@agenteschat/client/lib/mail";
import { can } from "@agenteschat/client/lib/permissions";
import { pluginName, pluginWords } from "@agenteschat/client/lib/plugins";
import { connectorDescription, connectorName } from "@agenteschat/client/lib/scopes";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  Disclosure,
  EmptyState,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Locked,
  PressScale,
  RefreshControl,
  RowPressable,
  SectionHeader,
  Segmented,
  SideScroll,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import type { HeaderAction } from "@/ui/headerActions";
import { router } from "@/ui/navigation";
import { openComputer } from "../devices/DevicesScreen";
import { useDevices } from "../devices/queries";
import { chooseAction, confirmAction } from "../settings/parts";
import { FirstUse, LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useErrorToast, useMeId, useOrgId, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { useSurface } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { ConnectorIcon } from "./ConnectorIcon";
import { openAddress as openAddressScreen, openConnection, useConnectNow } from "./connect";
import { ServerAppStep } from "./GitHubApp";
import { KindTag, type StoreKind, useKindWord } from "./KindTag";
import {
  type ConnectionTab,
  codingTiles,
  connectionBrand,
  connectionTabs,
  galleryTiles,
  shelfColumns,
  shownMailboxes,
} from "./logic";
import { MaestriSheet } from "./MaestriSheet";
import { MailboxSheet } from "./MailboxSheet";
import { connectorsHref } from "./nav";
import { InstalledPlugins } from "./PluginRows";
import { isPluginTile, type PluginTile, pluginTiles, type StoreDef } from "./plugins";

/** What a store row draws of a service or a plugin: its key, its mark. */
type StoreMark = Pick<ConnectorDef, "id" | "iconUrl" | "brandColor">;

/** A catalog row's mark; the text column starts after it, where its hairline does. */
const LOCKUP_MARK = 44;
const LOCKUP_GAP = 12;
/** A connected row's mark, the grouped list's leading size. */
const ROW_MARK = 30;
/** Between a shelf's columns, and how much of the next one shows past the screen's edge (the shelf slides on). */
const SHELF_GAP = 16;
const SHELF_PEEK = 78;
/** A shelf's column on a wide screen: never wider than a phone's. */
const SHELF_MAX = 360;

/** A service's own page (`ServicePage`), from Pessoal (`personal`) or the team's. */
export const openService = (id: string, personal: boolean) =>
  router.push(connectorsHref(`/service/${encodeURIComponent(id)}`, { personal: personal ? "1" : undefined }) as never);

/** A category's every service, from its shelf's "See all". */
export const openCategory = (category: string, personal: boolean) =>
  router.push(connectorsHref("/category", { c: category, personal: personal ? "1" : undefined }) as never);

/**
 * The app store (`AppStoreScreen`): `personal` adds one's own apps (Apps' Pessoal tab) or the team's, else the store
 * picks; `fromApps` when Apps opens it, whose back leads there.
 */
export const openStore = (personal?: boolean, fromApps = false) =>
  router.push(
    connectorsHref("/store", {
      personal: personal === undefined ? undefined : personal ? "1" : "0",
      from: fromApps ? "apps" : undefined,
    }) as never,
  );

/** A plugin's own page (`PluginPage`, ADR 0280), by its id. */
export const openPlugin = (id: string) => router.push(connectorsHref(`/plugin/${encodeURIComponent(id)}`) as never);

/** What a store row is beside its name: a plugin, an MCP server or a computer. */
export const kindOf = (d: StoreDef): StoreKind =>
  "provider" in d && d.target === "computer" ? "computer" : isPluginTile(d) ? "plugin" : "mcp";

/** A store row's name and its line in the app's language: a catalog service's, or a plugin's. */
export function useStoreWords() {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      name: (d: StoreDef) =>
        "provider" in d ? d.label : isPluginTile(d) ? pluginName(t, d.recipe.id) : connectorName(t, d),
      text: (d: StoreDef) =>
        "provider" in d
          ? t(d.description)
          : isPluginTile(d)
            ? t(`plugins.${pluginWords(d.recipe.id)}.text`)
            : connectorDescription(t, d),
    }),
    [t],
  );
}

/**
 * Apps ("Aplicativos", ADR 0016 addendum of 2026-12-13) on the phone, Settings' page of what is connected: the large
 * title with "+" in the bar (the app store), on the grouped gray of the system's settings: "Equipe | Pessoal" where
 * the workspace splits them, the way to the app store with how many apps wait to be connected, then what is connected
 * as a grouped list (its mark, its name, its account or how many tools; what waits on the person in amber in its
 * place, a tap going where it is decided). With nothing connected yet, what connecting gives and the store as its one
 * button. A connection opens its own screen; a mailbox, of any kind, opens a sheet of who uses it. Finding and
 * connecting a new app is the app store's (`AppStoreScreen`).
 */
export function ConnectorsScreen() {
  return (
    <SheetHostProvider>
      <Apps />
    </SheetHostProvider>
  );
}

/**
 * What the gallery, a category's screen and a service's page read: the catalog, what is connected (the team's and
 * one's own, others' for who manages connectors), and what a service's row does when tapped: its page, pushed
 * (connected or not; the page says which and leads to the connection).
 */
export function useGallery(picked: ConnectionTab | null) {
  const orgId = useOrgId();
  const { org } = useOrg();
  const sheet = useSheet();
  const catalog = useCatalog();
  const me = useMeId() ?? "";
  const members = useMembers(orgId).data?.length ?? 0;
  // The team's connections are for who manages connectors; every member connects their own (Pessoal). Being deleted,
  // nothing connects, as on the web: what is connected still opens.
  const frozen = settingsFrozen(org, "connectors");
  const manages = can(org, "manage_connectors");
  // Who manages connectors also gets other people's personal ones, as bare rows.
  const others = { others: manages };
  const connections = useConnections(orgId, true, others);
  // Servers connected by address (a vendor's own, like Sentry's) come from their own list, as on the web.
  const servers = useCustomServers(orgId, true, others);
  // Mailboxes (ADR 0038): rows of what is connected; they connect on the web.
  const mailAccounts = useMailAccounts(orgId, true, others);
  const everything = useMemo(
    () => connectedItems(connections.data ?? [], servers.data ?? [], catalog.data?.connectors ?? []),
    [connections.data, servers.data, catalog.data],
  );
  const tabs = connectionTabs({
    items: everything,
    mailboxes: shownMailboxes(mailAccounts.data ?? []),
    me,
    members,
    manages,
    picked,
  });
  const personal = tabs.tab === "personal";
  // GitHub connects for the team only: not offered on Pessoal.
  const list = useMemo(
    () => (catalog.data?.connectors ?? []).filter((d) => !personal || personalAllowed(d.id)),
    [catalog.data, personal],
  );
  // Plugins (ADR 0280): who manages connectors installs them on the team's agents, on the team's side.
  const pluginCatalog = usePluginCatalog(orgId, manages);
  const installs = usePlugins(orgId, manages);
  const plugins: PluginTile[] = useMemo(
    () => (manages && !personal && !frozen ? pluginTiles(pluginCatalog.data?.plugins ?? [], installs.data ?? []) : []),
    [manages, personal, frozen, pluginCatalog.data, installs.data],
  );
  const devices = useDevices();
  const pair = can(org, "pair_computers") && !settingsFrozen(org, "devices");
  const maestri = useMaestri(orgId, pair);
  const coding = useMemo(
    () =>
      codingTiles({
        team: manages && !personal,
        pair,
        servers: servers.data ?? [],
        devices: devices.data?.devices ?? [],
        pairings: { maestri: maestri.data?.links ?? [] },
      }),
    [manages, personal, pair, servers.data, devices.data, maestri.data],
  );
  const open = (def: StoreDef) => (isPluginTile(def) ? openPlugin(def.recipe.id) : openService(def.id, personal));
  return {
    org,
    sheet,
    catalog,
    connections,
    servers,
    mailAccounts,
    tabs,
    personal,
    list,
    frozen,
    manages,
    members,
    open,
    pluginCatalog,
    installs,
    plugins,
    coding,
    computerApps: personal ? [] : coding.filter((app) => app.target === "computer"),
    openComputerApp: computerAppOpeners(openComputer, {
      maestri: (id) => sheet.open(<MaestriSheet linkId={id} />),
    }),
    pair,
    devices,
    maestri,
  };
}

function Apps() {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const composio = useComposioUsage(orgId);
  const serverApp = useGitHubApp(orgId);
  const [picked, setPicked] = useState<ConnectionTab | null>(null);
  const {
    org,
    sheet,
    catalog,
    connections,
    servers,
    mailAccounts,
    tabs,
    personal,
    list,
    frozen,
    manages,
    pluginCatalog,
    installs,
    plugins,
    coding,
    computerApps,
    openComputerApp,
    devices,
    maestri,
    pair,
  } = useGallery(picked);
  const pull = usePullRefresh(async () => {
    await Promise.all([
      catalog.refetch(),
      connections.refetch(),
      servers.refetch(),
      devices.refetch(),
      ...(pair ? [maestri.refetch()] : []),
      mailAccounts.refetch(),
      serverApp.refetch(),
      // A refetch asks even where the query is off: plugins only for who manages apps.
      ...(manages ? [pluginCatalog.refetch(), installs.refetch()] : []),
    ]);
  });
  const { items, mailboxes } = tabs;
  // Adding: the team's for who manages apps, one's own for everyone.
  const mayAdd = !frozen && (manages || personal);
  const apps = items.filter((i) => !isMcpItem(i));
  const mcps = items.filter(isMcpItem);
  const rowMail = personal ? [] : mailboxes;
  // The team's installed plugins are a group of their own, as the web's Settings › Apps has them.
  const installed = !personal && manages ? (installs.data ?? []) : [];
  const connectedCount =
    items.length + rowMail.length + computerApps.reduce((count, app) => count + app.targets.length, 0);
  // What the store offers on this side, said on the way to it: what isn't connected yet and opens here, and plugins.
  const offered = useMemo(
    () =>
      galleryTiles(list, items).filter((x) => x.opens && !x.connected).length +
      plugins.length +
      coding.filter((app) => !app.connected).length,
    [list, items, plugins, coding],
  );
  const toStore = () => openStore(personal, true);
  // A connection opens its own screen (a server connected by an address we don't know included).
  const openItem = (item: ConnectedItem) => openConnection(item.id);
  const mailRow = (a: (typeof mailboxes)[number]) => (
    <GroupedRow
      key={a.id}
      leading={<ConnectorIcon def={MAIL_BRANDS[choiceOf(a)] ?? null} label={a.label} size={ROW_MARK} />}
      label={a.label}
      {...(a.status === "needs_reconnect"
        ? { sub: t("connectors.composio.needsReconnect"), subTone: "amber" as const }
        : a.address
          ? { sub: a.address }
          : {})}
      chevron
      onPress={() => sheet.open(<MailboxSheet accountId={a.id} />)}
    />
  );
  // From an agent's card in the chat (`?connect=<catalog id>` or `?mcp=<address>`, `?mcp=` alone: any address): what
  // its "Conectar" does here, once the catalog is in: straight to the service's page, or the address screen.
  const { connect, mcp } = useLocalSearchParams<{ connect?: string; mcp?: string }>();
  const connectNow = useConnectNow();
  const offeredOnce = useRef(false);
  useEffect(() => {
    if (offeredOnce.current || (connect === undefined && mcp === undefined) || !catalog.data || frozen) return;
    // Who may not add the team's connects it as their own, on Pessoal; GitHub stays with who manages apps.
    if (!manages && !personalServesAgents(connect)) return;
    offeredOnce.current = true;
    const def = connect ? catalog.data.connectors.find((d) => d.id === connect) : undefined;
    const theirs = !manages || personal;
    if (!manages) setPicked("personal");
    if (def) void connectNow.run({ def, personal: theirs });
    else openAddressScreen({ url: mcp || undefined, personal: theirs });
  });
  const catalogFailed = catalog.isError && !catalog.data;
  const listFailed = [connections, servers].find((q) => q.isError && !q.data);
  const loading = catalog.isLoading || connections.isLoading || servers.isLoading || (!personal && maestri.isLoading);
  const empty = connectedCount === 0 && installed.length === 0 && !(personal && mailboxes.length > 0);
  const bar: HeaderAction[] = mayAdd
    ? [{ icon: "plus", sf: "plus", label: t("connectors.add"), onPress: toStore }]
    : [];

  return (
    <PushedLargeTitle
      title={t("mobile.connectors.title")}
      grouped
      // Adding an app lives in the bar, as every list's "+": the app store.
      {...(bar.length > 0 ? { actions: bar } : {})}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      {composio.data && nearComposioLimit(composio.data) ? (
        <Text variant="small" tone="muted" style={styles.usage}>
          {composioUsageText(t, i18n.language, composio.data)}
        </Text>
      ) : null}
      {/* A catalog that didn't load leaves nothing to switch between: only what happened and its retry. */}
      {tabs.shown && connections.isSuccess && servers.isSuccess && !catalogFailed ? (
        <View style={styles.tabs}>
          <Segmented
            wide
            size="page"
            items={[
              { key: "team", label: t(modeKey(org, "vault.tab.team")) },
              { key: "personal", label: t("vault.tab.personal") },
            ]}
            value={tabs.tab}
            onChange={(k) => setPicked(k as ConnectionTab)}
          />
        </View>
      ) : null}
      {loading ? (
        // Loading: the rows' own shape, never a spinner.
        <SkeletonList rows={4} />
      ) : catalogFailed ? (
        // A catalog that didn't load is not an empty one: what happened, and the way to ask again.
        <LoadFailed onRetry={() => void catalog.refetch()} size="panel" />
      ) : listFailed ? (
        <LoadFailed onRetry={() => void listFailed.refetch()} size="panel" />
      ) : (
        <>
          {/* The way to the app store, with how many apps wait there, as the web's band over what is connected. */}
          {mayAdd && !empty ? (
            <View style={styles.group}>
              <GroupedList>
                <GroupedRow
                  icon="apps"
                  label={t("connectors.store.browse")}
                  {...(offered > 0 ? { sub: t("connectors.store.bandTitle", { count: offered }) } : {})}
                  chevron
                  onPress={toStore}
                />
              </GroupedList>
            </View>
          ) : null}
          {/* On Personal a person's mailboxes are a group of their own: they keep their own rule (ADR 0038), said
              under them as the group's footer, in the header's column. */}
          {personal && mailboxes.length > 0 ? (
            <View style={styles.group}>
              <GroupedHeader>{`${t("connectors.personal.mailTitle")} · ${mailboxes.length}`}</GroupedHeader>
              <GroupedList>{mailboxes.map(mailRow)}</GroupedList>
              <GroupedFooter>{t("connectors.personal.mailNote")}</GroupedFooter>
            </View>
          ) : null}
          {/* The server's owner: its GitHub app, until it exists and is installed here, as the web's "To set up". */}
          {!personal && serverAppToSetUp(serverApp.data) ? (
            <View style={styles.group}>
              <ServerAppStep def={catalog.data?.connectors.find((d) => d.id === "github") ?? null} />
            </View>
          ) : null}
          {connectedCount > 0 ? (
            <View style={styles.group}>
              {/* Personal's rule behind the header's ⓘ: the list itself is what the person came for. */}
              <GroupedHeader
                {...(personal
                  ? {
                      hint: {
                        name: t("common.about", { label: t("mobile.connectors.connected") }),
                        text: t("connectors.personal.note"),
                      },
                    }
                  : {})}
              >
                {`${t("mobile.connectors.connected")} · ${connectedCount}`}
              </GroupedHeader>
              <GroupedList>
                {/* Mailboxes first, as on the web, by their name ("Suporte"). */}
                {rowMail.map(mailRow)}
                {/* Services, then servers connected by address (oldest first, as on the web). */}
                {[...apps, ...mcps].map((item) => (
                  <ConnectedRow key={item.id} item={item} onPress={() => openItem(item)} />
                ))}
                {computerApps.flatMap((computerApp) =>
                  computerApp.targets.map((device) => (
                    <GroupedRow
                      key={`${computerApp.id}:${device.id}`}
                      leading={<ConnectorIcon def={computerApp} label={computerApp.label} size={ROW_MARK} />}
                      label={computerApp.label}
                      sub={device.name}
                      chevron
                      onPress={() => openComputerApp(computerApp.provider, device.id)}
                    />
                  )),
                )}
              </GroupedList>
            </View>
          ) : installed.length > 0 ? null : (
            // Nothing connected yet: what connecting gives, as every empty place says it, its words starting where the
            // groups' headers and footers do, and the app store as its one button (who can't connect is told who does).
            <View style={styles.group}>
              <FirstUse
                place="connectors"
                acts={mayAdd}
                size="inline"
                align="start"
                label={t("connectors.store.browse")}
                onPress={toStore}
                {...(personal ? { copy: PERSONAL_EMPTY } : {})}
              />
            </View>
          )}
          {installed.length > 0 ? (
            <View style={styles.group}>
              <InstalledPlugins installs={installed} recipes={pluginCatalog.data?.plugins ?? []} />
            </View>
          ) : null}
          {tabs.others.length + tabs.othersMail.length > 0 ? (
            <OthersPersonal items={tabs.others} mailboxes={tabs.othersMail} />
          ) : null}
        </>
      )}
    </PushedLargeTitle>
  );
}

/**
 * A category's every service, from its shelf's "Ver todos" (`/connectors/category?c=<category>`, `personal=1` on
 * Pessoal): the large title in the category's name, one column of the catalog's rows, what is connected with its
 * check and no button (a tap opens its connection).
 */
export function ConnectorCategoryScreen({ category, personal }: { category: string; personal: boolean }) {
  return (
    <SheetHostProvider>
      <Category category={category} personal={personal} />
    </SheetHostProvider>
  );
}

function Category({ category, personal }: { category: string; personal: boolean }) {
  const { t } = useTranslation();
  const { catalog, connections, servers, tabs, list, frozen, open, plugins, coding } = useGallery(
    personal ? "personal" : "team",
  );
  const words = useStoreWords();
  const rows: { def: StoreDef; connected: boolean }[] = [
    ...coding.filter((app) => app.category === category).map((def) => ({ def, connected: def.connected })),
    ...galleryTiles(
      list.filter((d) => d.category === category),
      tabs.items,
    ).filter((x) => x.opens),
    ...plugins.filter((p) => p.category === category).map((p) => ({ def: p, connected: p.on.size > 0 })),
  ];
  return (
    <PushedLargeTitle title={t(`connectors.category.${category}`)} grouped>
      {catalog.isLoading || connections.isLoading || servers.isLoading ? (
        <SkeletonList rows={4} />
      ) : catalog.isError && !catalog.data ? (
        <LoadFailed onRetry={() => void catalog.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState size="inline" title={t("connectors.emptyCategory")} />
      ) : (
        <Locked when={frozen} readable style={styles.results}>
          {rows.map(({ def: d, connected }, i) => (
            <Lockup
              key={d.id}
              def={d}
              name={words.name(d)}
              text={words.text(d)}
              kind={kindOf(d)}
              connected={connected}
              divider={i > 0}
              onPress={() => open(d)}
            />
          ))}
        </Locked>
      )}
    </PushedLargeTitle>
  );
}

/** The Pessoal side's own empty words. */
const PERSONAL_EMPTY = { title: "connectors.personal.emptyTitle", text: "connectors.personal.emptyText" };

/**
 * Other people's personal connections and mailboxes, for who manages connectors, in a quiet group under the team's:
 * the service, its name and whose it is, the agents that hold it. Never its account, tools or settings. A tap offers
 * only "Tirar de um agente" (a connection some agent holds) and "Remover".
 */
function OthersPersonal({
  items,
  mailboxes,
}: {
  items: ConnectedItem[];
  mailboxes: Pick<MailAccount, "id" | "label" | "provider" | "preset" | "ownerUserId" | "agents">[];
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const failed = useErrorToast();
  const takeOff = useTakeConnectionOffAgent(orgId);
  const { disconnect: removeMail } = useMailAction(orgId);
  const { disconnect: removeServer } = useCustomServerAction(orgId);
  const removeConnection = useDisconnect(orgId);
  const busy = takeOff.isPending || removeMail.isPending || removeServer.isPending || removeConnection.isPending;
  const ownerOf = (id: string | null | undefined) =>
    personalOfText(t, (id && dir.memberById.get(id)?.name) || t("channel.unknownPerson"));
  const holders = (ids: string[]) =>
    ids.map((id) => dir.agentById.get(id)).filter((a): a is NonNullable<typeof a> => Boolean(a));
  const remove = (name: string, run: (done: { onSuccess: () => void; onError: (e: unknown) => void }) => void) =>
    confirmAction({
      title: t("connectors.personal.removeTitle", { name }),
      action: t("connectors.personal.remove"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        run({
          onSuccess: () => toast({ title: t("mobile.connectors.disconnected", { name }), icon: "check" }),
          onError: failed,
        }),
    });
  const offAgent = (item: ConnectedItem, name: string) =>
    chooseAction(
      t("connectors.personal.takeOffTitle", { name }),
      holders(item.agentIds).map((a) => ({
        label: a.name,
        onPress: () =>
          takeOff.mutate(
            { connectionId: item.id, agentId: a.id },
            {
              onSuccess: () =>
                toast({ title: t("connectors.personal.takenOff", { name, agent: a.name }), icon: "check" }),
              onError: failed,
            },
          ),
      })),
      t("common.cancel"),
    );
  const actions = (item: ConnectedItem) => {
    const name = itemName(t, item);
    chooseAction(
      name,
      [
        ...(item.agentIds.length > 0
          ? [{ label: t("connectors.personal.takeOff"), onPress: () => offAgent(item, name) }]
          : []),
        {
          label: t("connectors.personal.remove"),
          destructive: true,
          onPress: () =>
            remove(name, (done) =>
              item.custom ? removeServer.mutate(item.id, done) : removeConnection.mutate(item.id, done),
            ),
        },
      ],
      t("common.cancel"),
    );
  };
  const usedBy = (ids: string[]) =>
    holders(ids)
      .map((a) => a.name)
      .join(", ");
  return (
    <>
      <GroupedHeader>{`${t("connectors.personal.others")} · ${items.length + mailboxes.length}`}</GroupedHeader>
      <View style={styles.others}>
        <GroupedList>
          {mailboxes.map((m) => {
            const name = mailboxName(t, m);
            return (
              <GroupedRow
                key={`mail-${m.id}`}
                icon="mail"
                label={name}
                sub={ownerOf(m.ownerUserId)}
                labelLines={0}
                subLines={0}
                {...(m.agents.length > 0 ? { below: <UsedBy names={usedBy(m.agents.map((a) => a.agentId))} /> } : {})}
                more
                disabled={busy}
                // The same choice a connection's row opens, with only Remover: a mailbox has no take-off here.
                onPress={() =>
                  chooseAction(
                    name,
                    [
                      {
                        label: t("connectors.personal.remove"),
                        destructive: true,
                        onPress: () => remove(name, (done) => removeMail.mutate(m.id, done)),
                      },
                    ],
                    t("common.cancel"),
                  )
                }
              />
            );
          })}
          {items.map((item) => (
            <GroupedRow
              key={item.id}
              leading={<ConnectorIcon def={item.def} image={item.image} label={itemName(t, item)} size={30} />}
              label={itemName(t, item)}
              sub={ownerOf(item.ownerUserId)}
              labelLines={0}
              subLines={0}
              {...(item.agentIds.length > 0 ? { below: <UsedBy names={usedBy(item.agentIds)} /> } : {})}
              more
              disabled={busy}
              onPress={() => actions(item)}
            />
          ))}
        </GroupedList>
      </View>
    </>
  );
}

/** The agents that hold someone else's connection, wrapping as the row needs. */
function UsedBy({ names }: { names: string }) {
  return (
    <Text variant="footnote" tone="faint">
      {names}
    </Text>
  );
}

/** Searching with an address: connecting a server by it, one tap. */
export function AddressRow({ url, onPress }: { url: string; onPress: () => void }) {
  const { t } = useTranslation();
  const surface = useSurface();
  // The suggestions' own card, with "Conectar" where the eye lands: it pushes a screen, so no haptic of its own.
  return (
    <PressScale
      haptic={false}
      fill={false}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t("connectors.otherConnect")}. ${url}`}
      style={[styles.card, styles.address, surface]}
      contentStyle={styles.cardIn}
    >
      <View style={styles.grow}>
        <Text variant="body" numberOfLines={1} style={styles.bold}>
          {t("connectors.otherConnect")}
        </Text>
        <Text variant="subhead" tone="muted" numberOfLines={1}>
          {url}
        </Text>
      </View>
      <ConnectWord />
    </PressScale>
  );
}

/** "Conectar" in words at a row's or a card's end: the whole row is the button, this is where the eye lands. */
function ConnectWord() {
  const { t } = useTranslation();
  return (
    <Text variant="subhead" tone="ink2" style={styles.bold}>
      {t("mobile.connectors.connect")}
    </Text>
  );
}

/**
 * A connection in the grouped list: its mark, its name, and under it its account (or how many tools it gives); when
 * it waits on the person (its sign-in stopped working, or its tools couldn't be read), that, in amber, in its place.
 * A tap opens it.
 */
function ConnectedRow({ item, onPress }: { item: ConnectedItem; onPress: () => void }) {
  const { t } = useTranslation();
  const name = itemName(t, item);
  const why = item.needsReconnect
    ? t("connectors.composio.needsReconnect")
    : item.toolsError
      ? t("connectors.noToolsNow")
      : null;
  const fact = item.account ?? (item.tools > 0 ? t("connectors.toolsCount", { count: item.tools }) : null);
  return (
    <GroupedRow
      leading={<ConnectorIcon def={connectionBrand(item)} image={item.image} label={name} size={ROW_MARK} />}
      label={name}
      {...(why ? { sub: why, subTone: "amber" as const } : fact ? { sub: fact } : {})}
      chevron
      onPress={onPress}
    />
  );
}

/**
 * A shelf of the catalog: its header ("Ver todos ›" opening the whole category, when there is more than its first
 * column), then its columns of three sliding sideways, each snapping to the screen's side with the next one's edge in
 * sight, so the shelf reads as going on.
 */
export function ShelfRow<T extends StoreMark>({
  title,
  defs,
  name,
  text,
  kind,
  connected,
  onOpen,
  onAll,
  grouped = false,
}: {
  title: string;
  defs: readonly T[];
  name: (d: T) => string;
  text: (d: T) => string;
  /** What each one is, beside its name (a plugin, or MCP). */
  kind?: (d: T) => StoreKind;
  /** The check on its mark: a plugin some agent has already (it stays on the shelf, for another agent). */
  connected?: (d: T) => boolean;
  onOpen: (d: T) => void;
  onAll?: () => void;
  /** Under the grouped lists' own header (a service's page, where every section has it). */
  grouped?: boolean;
}) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const c = useColors();
  const column = Math.min(width - SHELF_PEEK, SHELF_MAX);
  const columns = shelfColumns(defs);
  return (
    <View>
      {grouped ? (
        <View style={styles.groupedHead}>
          <GroupedHeader
            aside={
              onAll ? (
                <Button variant="text" size="sm" label={t("mobile.connectors.seeAll")} onPress={onAll} />
              ) : undefined
            }
          >
            {title}
          </GroupedHeader>
        </View>
      ) : (
        <SectionHeader
          title={title}
          {...(onAll ? { action: { label: t("mobile.connectors.seeAll"), onPress: onAll } } : {})}
        />
      )}
      <SideScroll
        fade={c.grouped}
        // A column at a time, as the system's shelves move: snapped to the screen's side, never left between two; a
        // fade at the edge where more columns wait.
        snapToInterval={column + SHELF_GAP}
        decelerationRate="fast"
        disableIntervalMomentum
        scrollEnabled={columns.length > 1}
        contentContainerStyle={styles.shelf}
      >
        {columns.map((col) => (
          <View key={col[0]?.id} style={{ width: column }}>
            {col.map((d, i) => (
              <Lockup
                key={d.id}
                def={d}
                name={name(d)}
                text={text(d)}
                {...(kind ? { kind: kind(d) } : {})}
                connected={connected?.(d) ?? false}
                divider={i > 0}
                onPress={() => onOpen(d)}
              />
            ))}
          </View>
        ))}
      </SideScroll>
    </View>
  );
}

/**
 * One service of the catalog: its mark at 44 (a check on it once it is connected), its name, one line of what it is,
 * and the chevron: the whole row opens it, as a store's row opens its app (no button of its own in the list).
 */
export function Lockup({
  def,
  name,
  text,
  kind,
  connected,
  divider,
  onPress,
}: {
  def: StoreMark;
  name: string;
  text: string;
  kind?: StoreKind;
  connected: boolean;
  divider: boolean;
  onPress: () => void;
}) {
  const c = useColors();
  const word = useKindWord();
  return (
    // A row of a list: it lights as the settings' rows do, a beat late so a scroll never flashes it.
    <RowPressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={kind ? `${name}, ${word(kind)}. ${text}` : `${name}. ${text}`}
      style={styles.lockup}
    >
      {divider ? <View style={[styles.lockupLine, { backgroundColor: c.separator }]} /> : null}
      <ConnectorIcon def={def} label={name} size={LOCKUP_MARK} check={connected} />
      <View style={styles.grow}>
        <View style={styles.nameRow}>
          <Text variant="body" numberOfLines={1} style={[styles.bold, styles.name]}>
            {name}
          </Text>
          {kind ? <KindTag kind={kind} /> : null}
        </View>
        <Text variant="footnote" tone="faint" numberOfLines={1}>
          {text}
        </Text>
      </View>
      <Disclosure />
    </RowPressable>
  );
}

const styles = StyleSheet.create({
  tabs: { paddingHorizontal: 16, paddingBottom: 12 },
  group: { paddingHorizontal: 16, paddingTop: 8 },
  others: { paddingHorizontal: 16 },
  usage: { paddingHorizontal: 16, paddingBottom: 8 },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  // A name and its kind on one line, the kind centered on it; a long name gives way first.
  nameRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  name: { flexShrink: 1 },
  // A grouped header over a shelf: at the screen's sides, as the grouped lists over it.
  groupedHead: { paddingHorizontal: 16 },
  // The app's card with its cut corner (no hairline box), as every card standing on the page.
  card: { borderRadius: 20, borderBottomLeftRadius: 6 },
  cardIn: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16 },
  address: { marginHorizontal: 16, marginTop: 8 },
  // A shelf's columns, at the screen's sides, the next one's edge past the right one.
  shelf: { gap: SHELF_GAP, paddingHorizontal: 16 },
  // A search's matches: one column at the screen's sides.
  results: { paddingHorizontal: 16, paddingTop: 4 },
  lockup: { flexDirection: "row", alignItems: "center", gap: LOCKUP_GAP, minHeight: 66, paddingVertical: 10 },
  // The hairline starts where the text does.
  lockupLine: {
    position: "absolute",
    top: 0,
    right: 0,
    left: LOCKUP_MARK + LOCKUP_GAP,
    height: StyleSheet.hairlineWidth,
  },
});
