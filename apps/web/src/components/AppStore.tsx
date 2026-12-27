import {
  isPluginId,
  type PluginId,
  resumesPlugin,
  useCatalog,
  useConnections,
  useCustomServers,
  useDatabases,
  useGitHubApp,
  useMailAccounts,
  useMailProviders,
  usePluginCatalog,
  usePlugins,
} from "@agenteschat/client";
import { codingTiles } from "@agenteschat/client/lib/coding-store";
import {
  connectedIds,
  connectedItems,
  connectionReplaced,
  personalAllowed,
  replacesText,
} from "@agenteschat/client/lib/connected";
import { connectChoices } from "@agenteschat/client/lib/connector-use";
import { isServerUrl } from "@agenteschat/client/lib/custom-tools";
import { useMaestri } from "@agenteschat/client/lib/maestri";
import { availableMaestriComputers } from "@agenteschat/client/lib/maestri-pairing";
import { choiceOf } from "@agenteschat/client/lib/mail";
import { ownerScopeOf } from "@agenteschat/client/lib/owner-split";
import { can } from "@agenteschat/client/lib/permissions";
import { markedParts, rankStore } from "@agenteschat/client/lib/store-search";
import {
  Button,
  Dialog,
  DialogSections,
  Icon,
  type IconName,
  SearchSuggest,
  type SearchSuggestOption,
} from "@agenteschat/ui";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type AppStoreRequest, appStoreReturn } from "@/components/app-store-context";
import { ConnectFlow, codingConnectFlow, type FlowState, useConnectorReturn } from "@/components/ConnectFlow";
import {
  type CatalogEntry,
  findEntries,
  ServiceDialog,
  StoreEmpty,
  StoreFeatured,
  StoreFoot,
  StoreRows,
  StoreSkeleton,
  type StoreTab,
  useCatalogEntries,
} from "@/components/ConnectorCatalog";
import { DatabaseConnectFlow, type DatabaseFlowState } from "@/components/DatabaseConnect";
import type { ConnectStart } from "@/components/devices/ConnectDialog";
import { useDevices } from "@/components/devices/queries";
import { ErrorState } from "@/components/Loading";
import { MaestriDialog, type MaestriFlow } from "@/components/MaestriDialog";
import { MailConnectFlow, type MailFlowState, mailChoices } from "@/components/MailConnect";
import { useOrg } from "@/components/org-context";
import { PluginFlow, type PluginFlowState } from "@/components/plugins/PluginFlow";
import { useDirectory } from "@/hooks/useDirectory";
import { lazyDialog } from "@/lib/lazy-dialog";

const ConnectComputer = lazyDialog(() => import("./devices/ConnectDialog").then((m) => m.ConnectDialog));

/** Each category's mark in the store's list, as a shelf's sign. */
const CATEGORY_ICONS: Record<StoreTab, IconName> = {
  featured: "star",
  dev: "code",
  product: "issues",
  docs: "document",
  data: "database",
  payments: "wallet",
  sales: "chart",
  support: "question",
  marketing: "sparkle",
  automation: "bolt",
  social: "members",
  email: "mail",
  messaging: "message",
  appStores: "phone",
};

/** The list's mark while a search's results show: no category is the page then. */
const SEARCHING = "search";

/** How many services the search suggests as it is typed, and categories after them; the rest are its results. */
const SUGGESTED_APPS = 6;
const SUGGESTED_CATEGORIES = 2;

/** A suggestion's value: a service by its key, a category, or a way to connect by address. */
const APP = "app:";
const CATEGORY = "category:";
const ADDRESS = "~address";
const OTHER = "~other";

/** A name with what was typed in it heavier (`rankStore`'s marks). */
function Marked({ text, marks }: { text: string; marks: [number, number][] }) {
  return markedParts(text, marks).map((part, i) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed text
    part.mark ? <b key={i}>{part.text}</b> : part.text,
  );
}

/** How long a closing dialog takes to leave (`--dur-fast` and a frame): the store lets go after it. */
const CLOSE_MS = 200;

/**
 * The app store ("Loja de apps"), one dialog over whatever page opened it (ADR 0016 addendum of 2026-12-13): the
 * categories in a list beside the page, "Featured" first (the suggestions as features, then a row of services per
 * category), a search over every service on top of that list (addendum of 2026-12-17: as it is typed it suggests
 * services and categories, Enter or its last row shows every result as the page), and a line per service that opens
 * its page over the store, where it connects; a service the store doesn't list connects by its address in the connect
 * dialog, which a typed address offers at once. Connecting goes straight to the service's page and comes back to the
 * page the store was over (`appStoreReturn`), where connecting ends (the app's routine and one notice with Ajustar):
 * who manages apps adds the team's, everyone else their own, and "Configurações avançadas" on a service's page opens
 * what that assumes. Who manages apps also installs plugins on an
 * agent (ADR 0280). What is connected is cared for in Settings › Apps, which "Manage apps" opens.
 */
export function AppStore({ request, onClose }: { request: AppStoreRequest; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const admin = can(org, "manage_connectors");
  const canPair = can(org, "pair_computers");
  const navigate = useNavigate();
  const devices = useDevices(org.id);
  const [pairing, setPairing] = useState<ConnectStart | null>(null);
  const maestri = useMaestri(org.id, canPair);
  const [wire, setWire] = useState<MaestriFlow | null>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const catalog = useCatalog();
  const catalogFailed = catalog.isError && !catalog.data;
  const connections = useConnections(org.id);
  const servers = useCustomServers(org.id);
  const mailProviders = useMailProviders(org.id);
  const mailAccounts = useMailAccounts(org.id);
  const databases = useDatabases(org.id);
  const [shown, setShown] = useState(request.store);
  const [app, setApp] = useState<string | null>(null);
  const [flow, setFlow] = useState<FlowState | null>(null);
  // What the request opens over the store comes once the store is up: two dialogs opened in one commit hide each
  // other from assistive technology (each hides the rest of the page as it opens), so the one on top would be unread.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request, which is this store's own (its key)
  useEffect(() => {
    if (request.app) setApp(request.app);
    if (request.address) setFlow({ step: 0, def: null, url: request.address, personal: !admin, viaComputer: true });
  }, []);
  // Back from a service's page: as connecting ends (the routine, one notice with Ajustar).
  useConnectorReturn({ connected: request.connected, outcome: request.outcome, onFlow: setFlow, store: true });
  const githubApp = useGitHubApp(org.id, admin);
  const severalPeople = useDirectory(org.id).members.length > 1;
  const [mailFlow, setMailFlow] = useState<MailFlowState | null>(null);
  const [dbFlow, setDbFlow] = useState<DatabaseFlowState | null>(null);
  const [pluginFlow, setPluginFlow] = useState<PluginFlowState | null>(null);
  const pluginCatalog = usePluginCatalog(org.id, admin);
  const installs = usePlugins(org.id, admin);
  const [tab, setTab] = useState<StoreTab>("featured");
  // What is typed, and the search whose results are the page (Enter, or the suggestions' last row).
  const [q, setQ] = useState("");
  const [sought, setSought] = useState("");
  const defs = catalog.data?.connectors ?? [];
  const personal = !admin;
  // Connected, for the viewer: the team's for who adds the team's, else their own.
  const items = connectedItems(connections.data ?? [], servers.data ?? [], defs).filter((i) =>
    personal ? ownerScopeOf(i, me.user.id) === "mine" : !i.ownerUserId,
  );
  const boxes = (mailAccounts.data ?? []).filter((a) => ownerScopeOf(a, me.user.id) === "mine");
  const coding = codingTiles({
    team: admin,
    pair: canPair,
    servers: servers.data ?? [],
    devices: devices.data?.devices ?? [],
    pairings: { maestri: maestri.data?.links ?? [] },
  });
  const connectMaestri = () => {
    if (availableMaestriComputers(maestri.data).length) setWire({ kind: "pair" });
    else setPairing({ step: "choose", computerSetup: t("coding.maestriSetup") });
  };
  const connectT3 = () => setFlow(codingConnectFlow(t, "t3"));
  const pair = () => setPairing({ step: "choose", computerSetup: t("coding.storeOrcaSetup"), orca: true });
  const manageServer = (id?: string) => {
    const only = id && items.find((item) => item.server?.id === id);
    if (only) return setFlow({ step: "open", item: only });
    setShown(false);
    void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section: "connectors" } });
  };
  const manageComputer = (deviceId?: string) => {
    setShown(false);
    if (deviceId) void navigate({ to: "/org/$orgId/settings/devices/$deviceId", params: { orgId: org.id, deviceId } });
    else void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section: "devices" } });
  };
  const codingSetup = {
    t3: { query: servers, manage: manageServer, connect: connectT3 },
    orca: { query: devices, manage: manageComputer, connect: canPair ? pair : undefined },
    maestri: { query: maestri, manage: () => setWire({ kind: "manage" }), connect: connectMaestri },
  };
  const { entries, categories, composioOff } = useCatalogEntries({
    // GitHub connects for the team only.
    connectors: personal ? defs.filter((d) => personalAllowed(d.id)) : defs,
    connected: connectedIds(items),
    replaces: (id) => {
      const current = connectionReplaced(connections.data, id, personal ? me.user.id : null);
      return current && replacesText(t, current.accountLabel);
    },
    coding: Object.fromEntries(
      coding.map((tile) => {
        const { query, manage, connect } = codingSetup[tile.provider];
        const { targets } = tile;
        const hasDevices = tile.target === "computer" && !tile.paired && devices.data?.devices.length;
        return [
          tile.provider,
          {
            connected: tile.connected,
            names: targets.map((target) => target.name),
            loading: query.isLoading,
            retry: query.isError && !query.data ? () => void query.refetch() : undefined,
            manage:
              targets.length || hasDevices
                ? () => manage(targets.length === 1 ? targets[0]?.id : undefined)
                : undefined,
            connect,
          },
        ];
      }),
    ),
    onPick: (def, giveTo) => {
      // Connected already: a server by address takes another account, a catalog connector a new sign-in. GitHub
      // through the agentes.chat app alone has no sign-in: it offers the app on another account, or an account.
      // The pick holds for another account too: someone else may have connected the service while its dialog was open.
      const item = items.find((i) => i.def?.id === def.id);
      setFlow(
        item && !item.viaGithubApp
          ? { step: 0, def, item, ...(item.custom ? { mode: "add", giveTo } : { mode: "reconnect" }) }
          : { step: 0, def, personal, giveTo },
      );
    },
    onAdvanced: (def, giveTo) => setFlow({ step: 0, def, personal, giveTo, dialog: true }),
    hasChoices: (def) => connectChoices(def, admin, severalPeople),
    // GitHub's own app installs on GitHub, with no pick to carry: its connect ends asking who uses it.
    picksWho: (def) => admin && (def.id !== "github" || githubApp.data?.installable === false),
    mail: {
      choices: mailChoices(mailProviders.data),
      connected: new Set(boxes.map(choiceOf)),
      onPick: (choice) => setMailFlow({ step: 0, choice }),
    },
    // Databases are the team's.
    database: admin
      ? { connected: (databases.data?.length ?? 0) > 0, onPick: () => setDbFlow({ step: 0 }) }
      : undefined,
    plugins: pluginCatalog.data
      ? {
          recipes: pluginCatalog.data.plugins,
          on: pluginsOn(installs.data ?? []),
          onInstall: (recipe, agentId) => setPluginFlow({ plugin: recipe.id, agentId, installId: null }),
        }
      : undefined,
  });
  // Back from a service's sign-in page (X): the install that waits for it, mine, picks up where it was.
  const resumable = app?.startsWith("plugin:")
    ? (installs.data ?? []).find((p) => `plugin:${p.plugin}` === app && resumesPlugin(p, me.user.id))
    : undefined;
  useEffect(() => {
    if (!resumable) return;
    setPluginFlow({ plugin: resumable.plugin, agentId: resumable.agentId, installId: resumable.id });
    setApp(null);
  }, [resumable]);
  const entry = app && !resumable ? (entries.find((e) => e.key === app) ?? null) : null;
  // A service's page keeps the service it showed while it closes.
  const kept = useRef<CatalogEntry | null>(null);
  if (entry) kept.current = entry;
  // Every part closed (the store, a service's page, a flow): once they have left, the shell lets the store go. A return
  // alone has nothing open until its flow does.
  const open =
    shown ||
    entry !== null ||
    flow !== null ||
    mailFlow !== null ||
    dbFlow !== null ||
    wire !== null ||
    pluginFlow !== null ||
    pairing !== null;
  const wasOpen = useRef(open);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closed) return;
    const timer = window.setTimeout(onClose, CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, onClose]);
  const typed = q.trim();
  const needle = sought.trim();
  const found = needle ? findEntries(entries, needle) : [];
  // Any service by its address: the connect dialog itself says what to paste.
  const other = () => setFlow({ step: 0, def: null, personal });
  const pick = (e: CatalogEntry) => setApp(e.key);
  const tabs: StoreTab[] = ["featured", ...categories];
  const listed = entries.filter((e) => e.category === tab);
  const categoryName = (c: StoreTab) =>
    c === "featured" ? t("connectors.store.featured") : t(`connectors.category.${c}`);
  const clear = () => {
    setQ("");
    setSought("");
  };
  // As it is typed: a server's address connects by it; else the closest services, then the categories it names.
  const hits = typed ? findEntries(entries, typed) : [];
  const shelves = typed ? rankStore(categories, typed, (c) => ({ name: categoryName(c), aliases: [c] })) : [];
  const address = isServerUrl(typed) ? typed : null;
  const grouped = hits.length > 0 && shelves.length > 0;
  const nothing = hits.length === 0 && shelves.length === 0 && !address;
  const suggestions: SearchSuggestOption[] = [
    ...(address
      ? [{ value: ADDRESS, label: t("connectors.otherConnect"), description: address, leading: <Icon name="link" /> }]
      : []),
    ...hits.slice(0, SUGGESTED_APPS).map(({ item: e, marks }) => ({
      value: `${APP}${e.key}`,
      label: <Marked text={e.name} marks={marks} />,
      leading: e.icon("sm"),
      // As the store's rows: connected, coming soon (or off on this server), else the shelf it is on.
      side: e.connected ? (
        <span className="store-suggest-ok">{t("connectors.store.connected")}</span>
      ) : !e.available ? (
        <>
          <Icon name="lock" size={14} />
          {t("common.soon")}
        </>
      ) : (
        t(`connectors.category.${e.category}`)
      ),
      disabled: e.soon,
      ...(grouped ? { group: "apps" } : {}),
    })),
    ...shelves.slice(0, SUGGESTED_CATEGORIES).map(({ item: c, marks }) => ({
      value: `${CATEGORY}${c}`,
      label: <Marked text={categoryName(c)} marks={marks} />,
      leading: <Icon name={CATEGORY_ICONS[c]} />,
      ...(grouped ? { group: "categories" } : {}),
    })),
    // Nothing matches: the way in for a service the store doesn't list.
    ...(nothing ? [{ value: OTHER, label: t("connectors.otherConnect"), leading: <Icon name="link" /> }] : []),
  ];
  const onSuggestion = (option: SearchSuggestOption) => {
    if (option.value === ADDRESS && address) setFlow({ step: 0, def: null, url: address, personal });
    else if (option.value === OTHER) other();
    else if (option.value.startsWith(CATEGORY)) {
      clear();
      setTab(option.value.slice(CATEGORY.length) as StoreTab);
    } else setApp(option.value.slice(APP.length));
  };

  return (
    <>
      <Dialog
        open={shown}
        onOpenChange={(o) => !o && setShown(false)}
        title={t("appStore.title")}
        closeLabel={t("common.close")}
        size="xl"
        className="app-store"
        // Esc leaves a search first (its results, what is typed), then the store.
        onEscapeKeyDown={(e) => {
          if (!q && !sought) return;
          e.preventDefault();
          clear();
        }}
        actions={
          <Button asChild size="sm" variant="ghost" icon="settings">
            <Link
              to="/org/$orgId/settings/$section"
              params={{ orgId: org.id, section: "connectors" }}
              onClick={() => setShown(false)}
            >
              {t("appStore.manage")}
            </Link>
          </Button>
        }
      >
        <DialogSections
          label={t("connectors.categories")}
          sections={tabs.map((c) => ({ value: c, label: categoryName(c), icon: <Icon name={CATEGORY_ICONS[c]} /> }))}
          value={needle ? (SEARCHING as StoreTab) : tab}
          onValueChange={(c) => {
            clear();
            setTab(c);
          }}
          search={
            <SearchSuggest
              value={q}
              onValueChange={(v) => {
                setQ(v);
                // An empty field is no search: the category comes back.
                if (!v.trim()) setSought("");
              }}
              options={suggestions}
              onPick={onSuggestion}
              onSubmit={setSought}
              submitLabel={hits.length > 0 ? t("connectors.store.seeResults", { count: hits.length }) : undefined}
              emptyText={nothing && !catalogFailed ? t("common.noMatch", { q: typed }) : undefined}
              groupLabel={(g) => (g === "apps" ? t("connectors.store.apps") : t("connectors.categories"))}
              labels={{
                search: t("connectors.search"),
                list: t("connectors.store.suggestions"),
                clear: t("filters.clearSearch"),
              }}
              placeholder={t("connectors.search")}
            />
          }
        >
          <div className="store">
            {needle ? (
              found.length > 0 ? (
                <>
                  <section className="store-sec" aria-labelledby="store-results">
                    <div className="store-sec__head">
                      <h3 id="store-results">{t("connectors.store.results", { count: found.length, q: needle })}</h3>
                    </div>
                    <StoreRows entries={found.map((hit) => hit.item)} onOpen={pick} />
                  </section>
                  <StoreFoot onOther={other} />
                </>
              ) : catalogFailed ? (
                <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
              ) : (
                <StoreEmpty query={needle} onOther={other} />
              )
            ) : catalog.isLoading ? (
              <StoreSkeleton />
            ) : catalogFailed ? (
              <>
                <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
                <StoreFoot onOther={other} />
              </>
            ) : tab === "featured" ? (
              <>
                <StoreFeatured entries={entries} categories={categories} onOpen={pick} onCategory={setTab} />
                <StoreFoot onOther={other} composioOff={composioOff} />
              </>
            ) : listed.length > 0 ? (
              <>
                <StoreRows entries={listed} onOpen={pick} />
                <StoreFoot onOther={other} />
              </>
            ) : (
              <StoreEmpty query="" onOther={other} />
            )}
          </div>
        </DialogSections>
      </Dialog>
      <ServiceDialog
        entry={entry ?? kept.current}
        open={entry !== null}
        onClose={() => setApp(null)}
        onOpenKey={(key) => setApp(key)}
      />
      <ConnectFlow flow={flow} onChange={setFlow} onClose={() => setFlow(null)} returnTo={appStoreReturn(pathname)} />
      {pairing && (
        <Suspense fallback={null}>
          <ConnectComputer
            start={pairing}
            onClose={() => {
              setPairing(null);
              if (canPair) void maestri.refetch();
            }}
          />
        </Suspense>
      )}
      {wire && maestri.data && <MaestriDialog flow={wire} devices={maestri.data} close={() => setWire(null)} />}
      <MailConnectFlow flow={mailFlow} onChange={setMailFlow} onClose={() => setMailFlow(null)} />
      <DatabaseConnectFlow flow={dbFlow} onChange={setDbFlow} onClose={() => setDbFlow(null)} />
      <PluginFlow
        flow={pluginFlow}
        recipes={pluginCatalog.data?.plugins ?? []}
        xCallbackUrl={pluginCatalog.data?.xCallbackUrl ?? ""}
        onChange={setPluginFlow}
        onClose={() => setPluginFlow(null)}
      />
    </>
  );
}

/** The agents each plugin is on. */
export function pluginsOn(installs: readonly { plugin: string; agentId: string }[]) {
  const on = new Map<PluginId, Set<string>>();
  for (const p of installs) {
    if (!isPluginId(p.plugin)) continue;
    const agents = on.get(p.plugin) ?? new Set<string>();
    agents.add(p.agentId);
    on.set(p.plugin, agents);
  }
  return on;
}
