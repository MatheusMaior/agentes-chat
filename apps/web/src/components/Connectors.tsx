import type { Agent, DatabaseConnection, MailAccount } from "@agenteschat/client";
import {
  useAgents,
  useCatalog,
  useComposioUsage,
  useConnections,
  useCustomServers,
  useDatabases,
  useGitHubApp,
  useMailAccounts,
  useMailAction,
  useServerDatabases,
  useTakeConnectionOffAgent,
} from "@agenteschat/client";
import { levelIn } from "@agenteschat/client/lib/access-levels";
import { codingTiles, computerAppOpeners } from "@agenteschat/client/lib/coding-store";
import { composioUsageText, nearComposioLimit } from "@agenteschat/client/lib/composio";
import {
  type ConnectedItem,
  connectedItems,
  connectionActs,
  connectionTabs,
  itemName,
  reconnectAddsText,
} from "@agenteschat/client/lib/connected";
import { errorText } from "@agenteschat/client/lib/errors";
import { relativeTime } from "@agenteschat/client/lib/format";
import {
  BOT_LOGO_PATH,
  missingEventsText,
  serverAppNeedText,
  serverAppSteps,
  serverAppToSetUp,
} from "@agenteschat/client/lib/github-app";
import { useMaestri } from "@agenteschat/client/lib/maestri";
import { choiceOf, mailboxName, newestAccount } from "@agenteschat/client/lib/mail";
import { ownerScopeOf } from "@agenteschat/client/lib/owner-split";
import { can } from "@agenteschat/client/lib/permissions";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  codeAndBold,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Icon,
  List,
  MenuItem,
  MoreMenu,
  Segmented,
  SettingNote,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useAppStore } from "@/components/app-store-context";
import { ConnectedRow } from "@/components/ConnectedRow";
import { ConnectFlow, type FlowState, useConnectorReturn } from "@/components/ConnectFlow";
import { ConnectedSkeleton, StoreBack, StoreFoot, StoreItemOpen } from "@/components/ConnectorCatalog";
import { AgentFaces, ConnectorDialog, DisconnectDialog, whoUsesText } from "@/components/ConnectorDialog";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import {
  DatabaseConnectFlow,
  DatabaseDisconnectDialog,
  type DatabaseFlowState,
  DatabaseIcon,
  DatabaseReconnectDialog,
  DatabaseScopeDialog,
} from "@/components/DatabaseConnect";
import { useDevices } from "@/components/devices/queries";
import {
  GitHubAppPanel,
  RemoveServerAppDialog,
  useCallbackAdded,
  useCreateServerApp,
  useLinkGitHub,
} from "@/components/GitHubAppPanel";
import { MaestriDialog } from "@/components/MaestriDialog";
import {
  MailAddressesDialog,
  MailConnectFlow,
  MailDisconnectDialog,
  type MailFlowState,
  MailIcon,
  MailReconnectDialog,
  mailChoiceName,
} from "@/components/MailConnect";
import { CommandBlock } from "@/components/machine-bits";
import { type OwnerTab, PersonalOf } from "@/components/OwnerScope";
import { useOrg } from "@/components/org-context";
import { PluginsSection } from "@/components/plugins/PluginsSection";
import { SettingsHeadActions } from "@/components/SettingsHead";
import { useAgentsAccess } from "@/hooks/useAgentsAccess";
import { useDirectory } from "@/hooks/useDirectory";
import { useFocusHome } from "@/hooks/useFocusHome";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { takesConnectorReturn } from "@/lib/desktop";
import { navigateAway } from "@/lib/navigate";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import "./connectors.css";
import { ErrorState } from "@/components/Loading";

/** One connection as the Connected tab and its page show it, whatever its kind (a service, a mailbox, a database). */
interface Linked {
  key: string;
  /** Device-backed apps keep their permissions on the paired computer. */
  open?: () => void;
  /** A service's connection: its row opens its dialog, not a page. */
  item?: ConnectedItem;
  icon: ReactNode;
  name: string;
  /** Under the name: the account, how many tools. */
  sub: string[];
  /** What it needs from a person, and the button that settles it (`name`: the button's name for screen readers). */
  need: { text: string; label?: string; name?: string; run?: () => void } | null;
  /** Who uses it; null where agents don't use it (this server's GitHub app), and until it is known. */
  using: Agent[] | null;
  /** The viewer may change it (its own, or the team's for who manages connectors). */
  mayChange: boolean;
  /** Its page's lines: a title, what is set now and the button that changes it. */
  lines: { id: string; title: string; text: ReactNode; end?: ReactNode; action?: ReactNode }[];
  more: { id: string; icon: "edit" | "plus" | "members"; label: string; run: () => void }[];
  disconnect?: () => void;
  /** The page's last button, when it isn't "Disconnect {name}". */
  disconnectLabel?: string;
}

/**
 * Settings › Apps: a line with a few services' marks and "Browse apps" (the app store, a dialog over the page:
 * `useAppStore`), then what is connected, one line per connection whatever its kind (a service, an MCP server, a
 * mailbox, a database, this server's GitHub app). Only what needs a person shows a state, with the button that settles
 * it. A service's line opens its dialog over the list (`?service=on:…`: who uses it, what they can do, its routine,
 * its ⋯); a mailbox's or a database's opens its page.
 *
 * Back from OAuth (`?connected=github` or `custom:{id}`, `?outcome`): `useConnectorReturn`, as the store does. Back
 * from Gmail/Outlook: `?mail=connected&account={id}` opens "O que faz" for that mailbox (older returns without
 * `account`: the newest); `?mail=failed` says it didn't work. Mailboxes (ADR 0038) are rows of the same list.
 *
 * Where the workspace has more than one person (or personal connections exist), "Equipe | Pessoal" splits the lists as
 * the Vault does (ADR 0099 addendum): the team's, and the viewer's own, which any member adds. A mailbox is always its
 * person's. Who manages connectors also sees other people's personal ones under the team's, without their details,
 * and may only remove them or take them off an agent.
 */
export function ConnectorsSection({
  connected,
  outcome,
  review,
  mail,
  account,
  service,
}: {
  connected?: string;
  /** What the OAuth return did: `connected` (a new account), `reconnected` or `same_account`. */
  outcome?: string;
  review?: boolean;
  mail?: string;
  /** The mailbox Gmail/Outlook came back with. */
  account?: string;
  /** The connection whose page is open (`on:…`). */
  service?: string;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const admin = can(org, "manage_connectors");
  const catalog = useCatalog();
  // Who manages connectors also gets other people's personal ones, as bare rows.
  const others = { others: admin };
  const connections = useConnections(org.id, true, others);
  const servers = useCustomServers(org.id, true, others);
  const members = useDirectory(org.id).members.length;
  const [picked, setPicked] = useState<OwnerTab | null>(null);
  const agents = useAgents(org.id);
  const composio = useComposioUsage(org.id);
  const navigate = useNavigate();
  const openService = (key?: string) =>
    void navigate({
      to: "/org/$orgId/settings/$section",
      params: { orgId: org.id, section: "connectors" },
      search: key ? { service: key } : {},
    });
  const [flow, setFlow] = useState<FlowState | null>(null);
  const githubApp = useGitHubApp(org.id).data;
  const serverApp = githubApp?.setup;
  const createApp = useCreateServerApp();
  const linkGitHub = useLinkGitHub();
  const callbackAdded = useCallbackAdded();
  const [removingApp, setRemovingApp] = useState(false);
  const [removing, setRemoving] = useState<ConnectedItem | null>(null);
  const toast = useToast();
  const mailAccounts = useMailAccounts(org.id, true, others);
  const { connectComposio } = useMailAction(org.id);
  const [mailFlow, setMailFlow] = useState<MailFlowState | null>(null);
  const [reconnecting, setReconnecting] = useState<MailAccount | null>(null);
  const [addressesOf, setAddressesOf] = useState<MailAccount | null>(null);
  const [removingMail, setRemovingMail] = useState<MailAccount | null>(null);
  // People's Postgres databases (ADR 0039): rows of the same list, the same kind of flow.
  const databases = useDatabases(org.id);
  const [dbFlow, setDbFlow] = useState<DatabaseFlowState | null>(null);
  const [reconnectingDb, setReconnectingDb] = useState<DatabaseConnection | null>(null);
  const [scopingDb, setScopingDb] = useState<DatabaseConnection | null>(null);
  const [removingDb, setRemovingDb] = useState<DatabaseConnection | null>(null);
  const reconnect = (account: MailAccount) => {
    // Gmail/Outlook sign in again on the provider's page; the rest take a new app password or API key.
    if (account.via === "composio" && (account.provider === "gmail" || account.provider === "outlook")) {
      connectComposio.mutate(
        { provider: account.provider, accountId: account.id, desktop: takesConnectorReturn() },
        { onSuccess: (started) => navigateAway(started.redirectUrl) },
      );
    } else setReconnecting(account);
  };
  // Back from Gmail/Outlook: "O que faz" for the mailbox that came in, or why it didn't.
  const mailReturned = useRef(false);
  useEffect(() => {
    if (mailReturned.current || !mail) return;
    if (mail === "connected" && !mailAccounts.data && !mailAccounts.isError) return;
    mailReturned.current = true;
    const list = (mailAccounts.data ?? []).filter((a) => ownerScopeOf(a, me.user.id) !== "others");
    // Another mailbox may be newer (one started and left on the provider's page): the one that came back, by its id.
    const came = mail !== "connected" ? null : account ? list.find((a) => a.id === account) : newestAccount(list);
    if (came) {
      toast.show(t("mail.returned"));
      if (came.ownerUserId === me.user.id) setPicked("personal");
      setMailFlow({ step: 1, account: came });
    } else if (mail !== "connected") toast.show(t("mail.failed"), "error");
    window.history.replaceState(null, "", window.location.pathname);
  }, [mail, account, mailAccounts.data, mailAccounts.isError, me.user.id, t, toast]);
  const defs = catalog.data?.connectors ?? [];
  const everything = connectedItems(connections.data ?? [], servers.data ?? [], defs);
  const tabs = connectionTabs({
    items: everything,
    mailboxes: mailAccounts.data ?? [],
    me: me.user.id,
    members,
    manages: admin,
    picked,
    databases: databases.data?.length ?? 0,
  });
  const scope = tabs.tab;
  const personal = scope === "personal";
  const devices = useDevices(org.id, false, !personal);
  const canPair = can(org, "pair_computers");
  const maestri = useMaestri(org.id, canPair && !personal);
  const coding = codingTiles({
    team: admin,
    pair: canPair,
    servers: servers.data ?? [],
    devices: personal ? [] : (devices.data?.devices ?? []),
    pairings: { maestri: personal ? [] : (maestri.data?.links ?? []) },
  });
  const [wireLink, setWireLink] = useState<string | null>(null);
  const { items, mailboxes: accounts } = tabs;
  // On Pessoal a person's mailboxes are a group of their own: they keep their own rule (ADR 0038), not the note's.
  const listedMail = personal ? [] : accounts;
  // Databases are the team's.
  const dbList = personal ? [] : (databases.data ?? []);
  const mayAdd = admin || personal;
  const agentList = agents.data ?? [];
  const access = useAgentsAccess(agentList, everything.length > 0);
  const using = (item: ConnectedItem) =>
    ownerScopeOf(item, me.user.id) === "others"
      ? agentList.filter((a) => item.agentIds.includes(a.id))
      : agentList.filter((a) => levelIn(access.byAgent.get(a.id), `connector:${item.id}`) !== "none");
  /** `using` once it is known: null while it loads, and for "nobody" when an agent's access couldn't be read. */
  const knownUsing = (item: ConnectedItem) => {
    const list = using(item);
    if (!agents.data || access.loading) return null;
    return list.length > 0 || access.byAgent.size === agentList.length ? list : null;
  };

  // Back from OAuth: as connecting ends (the routine, one notice with Ajustar).
  useConnectorReturn({ connected, outcome, review, onFlow: setFlow, onPersonal: () => setPicked("personal") });

  const loaded = connections.isSuccess && servers.isSuccess;
  const look = useRightHandLook();
  const [takingOff, setTakingOff] = useState<ConnectedItem | null>(null);
  const othersCount = tabs.others.length + tabs.othersMail.length;
  // A row taken off or removed leaves the focus on the list's heading, not on the page.
  useFocusHome("conn-sec", ["connected-others", "sec-conn"]);

  // Who uses a connection, in words: the agents by name while they are few, else how many of the team.
  const whoText = (list: Agent[]) => whoUsesText(t, i18n.language, list, agentList.length);
  const faces = (list: Agent[]) => <AgentFaces list={list} />;
  // `main`: the line's button is the page's way out (Reconnect, where the sign-in ended), so it takes the main look.
  const act = (label: string, name: string, run: () => void, main = false) => (
    <Button size="sm" variant={main ? "primary" : undefined} aria-label={name} onClick={run}>
      {label}
    </Button>
  );
  const whoLine = (list: Agent[], name: string, run: () => void) => ({
    id: "who",
    title: t("connectors.who"),
    text: agents.data ? whoText(list) : "",
    end: faces(list),
    action: act(t("connectors.store.change"), t("connectors.whoName", { name }), run),
  });

  // A service's row opens its dialog (who uses it, what they can do, its routine, its ⋯).
  const fromItem = (item: ConnectedItem): Linked => {
    const acts = connectionActs(item, me.user.id, admin);
    const name = itemName(t, item);
    const adds = item.needsReconnect ? null : reconnectAddsText(t, item);
    const signIn = () => setFlow({ step: 0, def: item.def, mode: "reconnect", item });
    const reconnectLabel = t("connectors.detail.reconnect");
    const reconnectName = t("connectors.reconnectName", { name });
    return {
      key: `on:${item.id}`,
      item,
      icon: <ConnectorIcon def={item.def} image={item.image} server={item.server} label={name} />,
      name,
      sub: [item.account, t("connectors.toolsCount", { count: item.tools })].filter((x): x is string => !!x),
      need: item.needsReconnect
        ? { text: t("connectors.composio.needsReconnect"), label: reconnectLabel, name: reconnectName, run: signIn }
        : adds
          ? { text: adds, label: reconnectLabel, name: reconnectName, run: signIn }
          : item.toolsError
            ? { text: t("connectors.noToolsNow") }
            : null,
      using: knownUsing(item),
      mayChange: acts.change && !item.viaGithubApp,
      lines: [],
      more: [],
    };
  };
  const fromMail = (box: (typeof accounts)[number]): Linked => {
    const name = box.address;
    const list = agentList.filter((a) => box.agents.some((x) => x.agentId === a.id));
    const signIn = () => reconnect(box);
    return {
      key: `on:mail-${box.id}`,
      icon: <MailIcon choice={choiceOf(box)} />,
      name: mailChoiceName(t, choiceOf(box)),
      sub: [box.address],
      need:
        box.status === "needs_reconnect"
          ? {
              text: t("mail.status.needs_reconnect"),
              label: t("mail.reconnect"),
              name: t("mail.reconnectName", { name }),
              run: signIn,
            }
          : box.status === "pending"
            ? { text: t("mail.status.pending") }
            : null,
      using: agents.data ? list : null,
      mayChange: connectionActs(box, me.user.id, admin).change,
      lines: [
        whoLine(list, name, () => setMailFlow({ step: 2, account: box })),
        {
          id: "tools",
          title: t("connectors.tools"),
          text: t("connectors.store.toolsText"),
          action: act(t("connectors.store.see"), t("connectors.toolsName", { name }), () =>
            setMailFlow({ step: 1, account: box }),
          ),
        },
        {
          id: "addresses",
          title: t("mail.addresses.button"),
          text: t("connectors.store.addressesText"),
          action: act(t("connectors.store.change"), t("mail.addresses.buttonName", { name }), () =>
            setAddressesOf(box),
          ),
        },
        {
          id: "account",
          title: t("connectors.store.account"),
          // A mailbox whose sign-in ended names its address alone: the page says it needs reconnecting.
          text: [
            box.status === "needs_reconnect" ? box.address : t("connectors.connectedAs", { account: box.address }),
            relativeTime(t, i18n.language, box.createdAt),
          ].join(" · "),
          action: act(t("mail.reconnect"), t("mail.reconnectName", { name }), signIn, box.status === "needs_reconnect"),
        },
      ],
      more: [],
      disconnect: () => setRemovingMail(box),
      // Two mailboxes of one provider share its name: the address says which one goes.
      disconnectLabel: t("connectors.disconnectName", { name: box.address }),
    };
  };
  const fromDatabase = (db: DatabaseConnection): Linked => {
    const name = db.label;
    const list = agentList.filter((a) => db.agents.some((x) => x.agentId === a.id));
    const signIn = () => setReconnectingDb(db);
    const where = db.wholeServer ? `${db.username}@${db.host}` : `${db.username}@${db.host}/${db.database}`;
    return {
      key: `on:db-${db.id}`,
      icon: <DatabaseIcon />,
      name,
      sub: [t("database.readOnlyChip"), where],
      need:
        db.status === "needs_reconnect"
          ? {
              text: t("mail.status.needs_reconnect"),
              label: t("mail.reconnect"),
              name: t("mail.reconnectName", { name }),
              run: signIn,
            }
          : null,
      using: agents.data ? list : null,
      mayChange: admin,
      lines: [
        whoLine(list, name, () => setDbFlow({ step: 2, connection: db })),
        {
          id: "tools",
          title: t("connectors.tools"),
          text: t("connectors.store.toolsText"),
          action: act(t("connectors.store.see"), t("connectors.toolsName", { name }), () =>
            setDbFlow({ step: 1, connection: db }),
          ),
        },
        {
          id: "scope",
          title: t("database.scopeEdit"),
          text: db.wholeServer ? (
            <>
              <DatabaseCount connection={db} />
              {db.databasePrefix && ` · ${t("database.prefixRow", { prefix: db.databasePrefix })}`}
            </>
          ) : (
            db.database
          ),
          action: (
            <>
              {db.wholeServer && <DatabaseRefresh connection={db} />}
              {act(t("connectors.store.change"), t("database.scopeEditName", { name }), () => setScopingDb(db))}
            </>
          ),
        },
        {
          id: "account",
          title: t("connectors.store.account"),
          text: [t("connectors.connectedAs", { account: where }), relativeTime(t, i18n.language, db.createdAt)].join(
            " · ",
          ),
          action: act(t("mail.reconnect"), t("mail.reconnectName", { name }), signIn),
        },
      ],
      more: [],
      disconnect: () => setRemovingDb(db),
    };
  };
  /**
   * What the server's app still asks on GitHub, once GitHub said who owns it: our logo (without one GitHub shows its
   * owner's picture on every pull request and comment), moving a person's app to the organization it's installed on,
   * and linking the owner's own GitHub account ("Sou eu").
   */
  const serverAppStepLines = () => {
    const steps = serverAppSteps(githubApp);
    if (!steps) return [];
    const open = (href: string) => (
      <Button asChild size="sm">
        <a href={href} target="_blank" rel="noopener noreferrer">
          <Icon name="external" size={14} />
          {t("githubApp.server.open")}
        </a>
      </Button>
    );
    return [
      {
        id: "face",
        title: t("githubApp.face.title"),
        text: t("githubApp.face.text", { owner: steps.owner }),
        action: (
          <span className="ac-acts">
            <Button asChild size="sm">
              <a href={BOT_LOGO_PATH} download="agentes-chat-bot.png">
                <Icon name="download" size={14} />
                {t("githubApp.face.download")}
              </a>
            </Button>
            {open(steps.settingsUrl)}
          </span>
        ),
      },
      ...(steps.transfer
        ? [
            {
              id: "transfer",
              title: t("githubApp.transfer.title", { org: steps.transfer.org }),
              text: t("githubApp.transfer.text", { owner: steps.owner }),
              action: open(steps.transfer.url),
            },
          ]
        : []),
      ...(steps.isYou
        ? [
            {
              id: "me",
              title: t("githubApp.me.isYou", { owner: steps.owner }),
              text: t("githubApp.me.isYouText"),
              action: (
                <Button
                  size="sm"
                  loading={linkGitHub.pending}
                  disabled={linkGitHub.pending}
                  onClick={() => linkGitHub.run(`/org/${org.id}/settings/connectors?service=on:github-app`)}
                >
                  {t("githubApp.me.thisIsMe")}
                </Button>
              ),
            },
          ]
        : []),
    ];
  };
  // This server's GitHub app (its owner's, never on agentes.chat Cloud): to create while missing, then its own page.
  const fromServerApp = (setup: NonNullable<typeof serverApp>): Linked => {
    const name = t("githubApp.server.title");
    const events = missingEventsText(t, setup);
    const needText = serverAppNeedText(t, githubApp);
    const note =
      setup.source === "env"
        ? t("githubApp.server.line.env")
        : setup.state === "invalid"
          ? t("githubApp.server.line.invalid")
          : null;
    const outside = (href: string, label: string) => (
      <Button asChild size="sm">
        <a href={href} target="_blank" rel="noopener noreferrer">
          <Icon name="external" size={14} />
          {label}
        </a>
      </Button>
    );
    const create = (
      <Button size="sm" variant="primary" onClick={createApp.run}>
        {t("githubApp.server.create")}
      </Button>
    );
    return {
      key: "on:github-app",
      icon: <ConnectorIcon def={defs.find((d) => d.id === "github") ?? null} label="GitHub" />,
      name,
      sub: setup.canCreate || !setup.slug ? [] : [setup.slug],
      need: needText
        ? { text: needText, ...(setup.canCreate ? { label: t("githubApp.server.create"), run: createApp.run } : {}) }
        : null,
      using: null,
      mayChange: true,
      lines: setup.canCreate
        ? [
            {
              id: "app",
              title: t("connectors.store.appLine"),
              text: (
                <>
                  {t("githubApp.server.without")}
                  <br />
                  {t("githubApp.server.permissions")}
                </>
              ),
              action: create,
            },
          ]
        : [
            {
              id: "app",
              title: t("connectors.store.appLine"),
              text: (
                <>
                  {setup.slug ?? name}
                  {note && (
                    <>
                      <br />
                      {codeAndBold(note)}
                    </>
                  )}
                </>
              ),
              action: setup.htmlUrl ? outside(setup.htmlUrl, t("githubApp.server.open")) : undefined,
            },
            // The server's address moved since the app was made: GitHub sends nobody back here until it has this one.
            ...(setup.callback
              ? [
                  {
                    id: "callback",
                    title: t("githubApp.callback.title"),
                    text: (
                      <>
                        {t("githubApp.callback.text")}
                        <CommandBlock command={setup.callback.url} labelled />
                      </>
                    ),
                    action: (
                      <span className="ac-acts">
                        {setup.settingsUrl && outside(setup.settingsUrl, t("githubApp.callback.open"))}
                        <Button
                          size="sm"
                          loading={callbackAdded.pending}
                          disabled={callbackAdded.pending}
                          onClick={() => callbackAdded.run()}
                        >
                          {t("githubApp.callback.done")}
                        </Button>
                      </span>
                    ),
                  },
                ]
              : []),
            ...(events
              ? [
                  {
                    id: "events",
                    title: t("connectors.store.eventsLine"),
                    text: events,
                    action: setup.events ? outside(setup.events.url, t("githubApp.server.events")) : undefined,
                  },
                ]
              : []),
            ...serverAppStepLines(),
          ],
      more: [],
      disconnect: setup.source === "settings" && !setup.canCreate ? () => setRemovingApp(true) : undefined,
      disconnectLabel: t("githubApp.server.remove"),
    };
  };
  // What needs a person first; the rest in the order they came.
  const first = (list: Linked[]) => [...list.filter((l) => l.need), ...list.filter((l) => !l.need)];
  const ownMail = personal ? accounts.map(fromMail) : [];
  const linked = [...listedMail.map(fromMail), ...dbList.map(fromDatabase), ...items.map(fromItem)];
  const openComputerApp = computerAppOpeners(
    (deviceId) => void navigate({ to: "/org/$orgId/settings/devices/$deviceId", params: { orgId: org.id, deviceId } }),
    { maestri: setWireLink },
  );
  for (const app of coding) {
    if (app.target !== "computer") continue;
    for (const { id, name } of app.targets) {
      linked.push({
        key: `${app.provider}:${id}`,
        open: () => openComputerApp(app.provider, id),
        icon: <ConnectorIcon def={app} label={app.label} />,
        name: app.label,
        sub: [name],
        need: null,
        using: null,
        mayChange: false,
        lines: [],
        more: [],
      });
    }
  }
  const failed = [connections, servers, mailAccounts, databases, catalog].find((q) => q.isError && !q.data);
  // Nothing connected yet shows the empty state; this server's GitHub app still lists under it.
  const noneYet =
    loaded &&
    !devices.isLoading &&
    !maestri.isLoading &&
    !mailAccounts.isLoading &&
    !databases.isLoading &&
    ownMail.length + linked.length === 0;
  // Until it exists and is installed here, this server's app is a step to take, never a connection.
  const serverAppRow = serverApp && !personal ? fromServerApp(serverApp) : null;
  const setUp = serverAppRow && serverAppToSetUp(githubApp) ? serverAppRow : null;
  const listed = first([...(serverAppRow && !setUp ? [serverAppRow] : []), ...linked]);
  const everyLinked = [...ownMail, ...(setUp ? [setUp] : []), ...listed];

  // The app store opens over this page; a service by its address connects in the dialog right here.
  const appStore = useAppStore();
  // One skeleton until the list, the mailboxes, the databases and the catalog are all in.
  const loading =
    connections.isLoading ||
    servers.isLoading ||
    devices.isLoading ||
    maestri.isLoading ||
    mailAccounts.isLoading ||
    databases.isLoading ||
    catalog.isLoading;
  const opened = service ? (everyLinked.find((l) => l.key === service) ?? null) : null;
  // A service's connection opens in its dialog over the list; a mailbox, a database or this server's app on a page.
  const current = opened?.item ? null : opened;
  const dialogItem = opened?.item ?? null;
  const back = () => openService();

  // What the row says under its name: what waits on a person, then its facts. A step says it under its head line (the
  // mark, the name and its button on one line), wrapping whole.
  const stateLine = (l: Linked) =>
    (l.need || l.sub.length > 0) && (
      <>
        {l.need && (
          <>
            <span className="store-state" data-s="wait">
              {l.need.text}
            </span>
            {l.sub.length > 0 && " · "}
          </>
        )}
        {/* An account or a host breaks after its dots and dashes, never inside a word. */}
        {softBreaks(l.sub.join(" · "), "@.\\-")}
      </>
    );
  const linkedRow = (l: Linked, step = false) => (
    <li key={l.key} className={step ? "store-item store-item--link store-item--step" : "store-item store-item--link"}>
      <StoreItemOpen onClick={l.open ?? (() => openService(l.key))}>
        {l.icon}
        <span className="store-item__text">
          <b className={step ? undefined : "ac-captop"}>{l.name}</b>
          {!step && <small>{stateLine(l)}</small>}
        </span>
      </StoreItemOpen>
      {l.need?.run && l.mayChange ? (
        <Button size="sm" variant="primary" aria-label={l.need.name ?? l.need.label} onClick={l.need.run}>
          {l.need.label}
        </Button>
      ) : (
        l.using && (
          <span className="store-who">
            {faces(l.using)}
            {l.using.length > 0 ? t("connectors.store.agents", { count: l.using.length }) : t("connectors.usedByNone")}
          </span>
        )
      )}
      <Icon name="chevronRight" size={16} className="store-item__chev" />
      {step && <small className="store-item__state">{stateLine(l)}</small>}
    </li>
  );

  return (
    <div className="store" id="conn-sec">
      {wireLink && canPair && !personal && maestri.data && (
        <MaestriDialog flow={{ kind: "manage", id: wireLink }} devices={maestri.data} close={() => setWireLink(null)} />
      )}
      {current ? (
        <div className="store-page">
          <StoreBack onBack={back} />
          <div className="store-page__head">
            <span className="store-page__icon">{current.icon}</span>
            <div className="store-page__title">
              <h3>{current.name}</h3>
              <p>
                <span className="store-state" data-s={current.need ? "wait" : "ok"}>
                  {current.need ? current.need.text : t("connectors.store.connected")}
                </span>
                {current.sub.length > 0 && softBreaks(` · ${current.sub.join(" · ")}`, "@.\\-")}
              </p>
            </div>
            {current.mayChange && current.more.length > 0 && (
              <MoreMenu label={t("connectors.actionsName", { name: current.name })}>
                {current.more.map((m) => (
                  <MenuItem key={m.id} icon={m.icon} onSelect={m.run}>
                    {m.label}
                  </MenuItem>
                ))}
              </MoreMenu>
            )}
          </div>
          {current.mayChange ? (
            <>
              <ul className="store-list store-list--lines">
                {current.lines.map((line) => (
                  <li key={line.id} className="store-item store-item--tall">
                    <span className="store-item__text">
                      <b>{line.title}</b>
                      <small>{line.text}</small>
                    </span>
                    {line.end && <span className="store-who">{line.end}</span>}
                    {line.action}
                  </li>
                ))}
              </ul>
              {current.disconnect && (
                <p className="store-foot">
                  <Button variant="link" wrap className="store-danger" onClick={current.disconnect}>
                    <span>
                      {softBreaks(
                        current.disconnectLabel ?? t("connectors.disconnectName", { name: current.name }),
                        "@.\\-",
                      )}
                    </span>
                  </Button>
                </p>
              )}
            </>
          ) : (
            current.using && <p className="store-foot">{whoText(current.using)}</p>
          )}
        </div>
      ) : (
        <>
          {mayAdd && (
            <SettingsHeadActions>
              <Button variant="primary" icon="apps" onClick={() => appStore?.()}>
                {t("connectors.store.browse")}
              </Button>
            </SettingsHeadActions>
          )}
          {/* A filter, not tabs: the page's own tabs stand right over it. It covers the list. */}
          {tabs.shown && loaded && (
            <div>
              <Segmented<OwnerTab>
                label={t("connectors.title")}
                value={scope}
                onValueChange={setPicked}
                options={[
                  { value: "team", label: t(modeKey(org, "vault.tab.team")), count: tabs.team },
                  { value: "personal", label: t("vault.tab.personal"), count: tabs.mine },
                ]}
              />
              {personal && !loading && items.length > 0 && (
                <SettingNote icon="lock">{t("connectors.personal.note")}</SettingNote>
              )}
            </div>
          )}
          {composio.data && nearComposioLimit(composio.data) && (
            <p className="small muted">{composioUsageText(t, i18n.language, composio.data)}</p>
          )}
          {!loading && failed && <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />}
          {loading ? (
            <ConnectedSkeleton />
          ) : noneYet && !failed ? (
            <EmptyState
              size="panel"
              agent={look}
              title={t(
                personal
                  ? "connectors.personal.emptyTitle"
                  : admin
                    ? modeKey(org, "connectors.noneTitle")
                    : "access.noConnectorsViewerTitle",
              )}
            >
              {personal ? t("connectors.personal.emptyText") : admin ? null : t("access.noConnectorsViewer")}
            </EmptyState>
          ) : null}
          {!loading && ownMail.length > 0 && (
            <section className="store-sec" aria-labelledby="sec-own-mail">
              <div className="store-sec__head">
                <h3 id="sec-own-mail">{t("connectors.personal.mailTitle")}</h3>
              </div>
              <p className="small muted">{t("connectors.personal.mailNote")}</p>
              <ul className="store-list">{first(ownMail).map((l) => linkedRow(l))}</ul>
            </section>
          )}
          {!loading && setUp && (
            <section className="store-sec" aria-labelledby="sec-set-up">
              <div className="store-sec__head">
                <h3 id="sec-set-up">{t("connectors.setUpFilter")}</h3>
              </div>
              <ul className="store-list">{linkedRow(setUp, true)}</ul>
            </section>
          )}
          {!loading && listed.length > 0 && (
            <section className="store-sec" aria-labelledby="sec-conn">
              <div className="store-sec__head">
                <h3 id="sec-conn" tabIndex={-1}>
                  {t("connectors.connectedFilter")}
                </h3>
              </div>
              <ul className="store-list">{listed.map((l) => linkedRow(l))}</ul>
            </section>
          )}
          {!loading && admin && !personal && <PluginsSection />}
          {!loading && !personal && (
            <GitHubAppPanel
              onConnectAccount={() => {
                const github = defs.find((d) => d.id === "github");
                if (github) setFlow({ step: 0, def: github, account: true });
              }}
            />
          )}
          {admin && !personal && othersCount > 0 && (
            <OthersPersonal
              items={tabs.others}
              mail={tabs.othersMail}
              agents={agentList}
              onRemove={setRemoving}
              onRemoveMail={setRemovingMail}
              onTakeOff={setTakingOff}
            />
          )}
          {!loading && mayAdd && <StoreFoot onOther={() => setFlow({ step: 0, def: null, personal })} />}
        </>
      )}
      <ConnectFlow flow={flow} onChange={setFlow} onClose={() => setFlow(null)} />
      <MailConnectFlow flow={mailFlow} onChange={setMailFlow} onClose={() => setMailFlow(null)} />
      <MailReconnectDialog account={reconnecting} onClose={() => setReconnecting(null)} />
      <MailAddressesDialog account={addressesOf} onClose={() => setAddressesOf(null)} />
      <MailDisconnectDialog account={removingMail} onClose={() => setRemovingMail(null)} />
      <DatabaseConnectFlow flow={dbFlow} onChange={setDbFlow} onClose={() => setDbFlow(null)} />
      <DatabaseReconnectDialog connection={reconnectingDb} onClose={() => setReconnectingDb(null)} />
      <DatabaseScopeDialog connection={scopingDb} onClose={() => setScopingDb(null)} />
      <DatabaseDisconnectDialog connection={removingDb} onClose={() => setRemovingDb(null)} />
      {dialogItem && (
        <ConnectorDialog
          key={dialogItem.id}
          item={dialogItem}
          onClose={back}
          onReconnect={(item) => setFlow({ step: 0, def: item.def, mode: "reconnect", item })}
          onAddAccount={(item) => setFlow({ step: 0, def: item.def, mode: "add", item })}
        />
      )}
      <DisconnectDialog item={removing} using={removing ? using(removing) : []} onClose={() => setRemoving(null)} />
      <RemoveServerAppDialog open={removingApp} onClose={() => setRemovingApp(false)} />
      {createApp.dialog}
      {linkGitHub.dialog}
      <TakeOffDialog item={takingOff} agents={takingOff ? using(takingOff) : []} onClose={() => setTakingOff(null)} />
    </div>
  );
}

/** How many databases a whole-server connection reaches now. */
function DatabaseCount({ connection }: { connection: DatabaseConnection }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const servers = useServerDatabases(org.id, connection.id, connection.wholeServer);
  const count = servers.data?.length ?? connection.databaseCount;
  return <>{count !== null ? t("database.count", { count }) : connection.host}</>;
}

/** Reads a whole-server connection's databases again. */
function DatabaseRefresh({ connection }: { connection: DatabaseConnection }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const servers = useServerDatabases(org.id, connection.id, connection.wholeServer);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={t("database.refreshName", { name: connection.label })}
      disabled={servers.refresh.isPending}
      loading={servers.refresh.isPending}
      onClick={() => servers.refresh.mutate()}
    >
      {t("database.refresh")}
    </Button>
  );
}

/** "Renomear": the account's name, which people and agents tell it apart by (its tools keep their names). */
/**
 * Other people's personal connections and mailboxes, for who manages connectors: what it is, whose it is and which
 * agents hold it, never its account, tools or settings. Only Remover and Tirar de um agente.
 */
function OthersPersonal({
  items,
  mail,
  agents,
  onRemove,
  onRemoveMail,
  onTakeOff,
}: {
  items: ConnectedItem[];
  mail: MailAccount[];
  agents: Agent[];
  onRemove: (item: ConnectedItem) => void;
  onRemoveMail: (account: MailAccount) => void;
  onTakeOff: (item: ConnectedItem) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  // A quiet group under the team's list: a few rows, the rest behind "Ver todas".
  const [all, setAll] = useState(false);
  const ownerOf = (id: string | null | undefined) => (id && dir.memberById.get(id)?.name) || t("channel.unknownPerson");
  const row = (
    key: string,
    icon: ReactNode,
    name: string,
    owner: string | null | undefined,
    using: Agent[],
    remove: () => void,
    takeOff?: () => void,
  ) => (
    <ConnectedRow
      key={key}
      icon={icon}
      name={name}
      chips={null}
      meta={
        <>
          <Icon name="lock" size={14} />
          <PersonalOf name={ownerOf(owner)} />
        </>
      }
      using={using}
      total={agents.length}
      details={[]}
      actions={
        <>
          {takeOff && using.length > 0 && (
            <Button variant="link" onClick={takeOff}>
              {t("connectors.personal.takeOff")}
            </Button>
          )}
          <Button variant="link" aria-label={t("connectors.personal.removeName", { name })} onClick={remove}>
            {t("connectors.personal.remove")}
          </Button>
        </>
      }
    />
  );
  const total = items.length + mail.length;
  const rows = [
    ...mail.map((account) =>
      row(
        `mail-${account.id}`,
        <MailIcon choice={choiceOf(account)} />,
        mailboxName(t, account),
        account.ownerUserId,
        agents.filter((a) => account.agents.some((x) => x.agentId === a.id)),
        () => onRemoveMail(account),
      ),
    ),
    ...items.map((item) => {
      const name = itemName(t, item);
      return row(
        item.id,
        <ConnectorIcon def={item.def} image={item.image} server={item.server} label={name} />,
        name,
        item.ownerUserId,
        agents.filter((a) => item.agentIds.includes(a.id)),
        () => onRemove(item),
        () => onTakeOff(item),
      );
    }),
  ];
  return (
    <section className="connected-others" aria-labelledby="connected-others">
      <h3 id="connected-others" className="ac-eyebrow">
        {t("connectors.personal.others")} · <span className="tabular">{total}</span>
      </h3>
      <List className="connected-list" aria-labelledby="connected-others">
        {all ? rows : rows.slice(0, OTHERS_INLINE)}
      </List>
      {total > OTHERS_INLINE && (
        <Button variant="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("folded.less") : t("connectors.personal.seeAll", { count: total })}
        </Button>
      )}
    </section>
  );
}

/** How many of other people's personal connections show before "Ver todas". */
const OTHERS_INLINE = 5;

/** "Tirar de um agente": the agents that hold someone else's personal connection, each with Tirar. */
function TakeOffDialog({
  item,
  agents,
  onClose,
}: {
  item: ConnectedItem | null;
  agents: Agent[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const takeOff = useTakeConnectionOffAgent(org.id);
  const name = item ? itemName(t, item) : "";
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t("connectors.personal.takeOffTitle", { name })}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <ul className="connected-takeoff">
          {agents.map((a) => (
            <li key={a.id} className="connected-takeoff__row">
              <AgentAvatar agentId={a.id} name={a.name} size="sm" />
              <span className="connected-takeoff__name">{a.name}</span>
              <Button
                size="sm"
                aria-label={t("connectors.personal.takeOffName", { name, agent: a.name })}
                disabled={takeOff.isPending}
                loading={takeOff.isPending && takeOff.variables?.agentId === a.id}
                onClick={() =>
                  item &&
                  takeOff.mutate(
                    { connectionId: item.id, agentId: a.id },
                    {
                      onSuccess: () => {
                        toast.show(t("connectors.personal.takenOff", { name, agent: a.name }));
                        if (agents.length <= 1) onClose();
                      },
                      onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
                    },
                  )
                }
              >
                {t("connectors.personal.takeOffOne")}
              </Button>
            </li>
          ))}
        </ul>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.close")}</Button>
      </DialogFooter>
    </Dialog>
  );
}
