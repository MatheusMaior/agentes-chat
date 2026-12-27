import {
  useAgentAccess,
  useAgentBrowserSettings,
  useApprovalRules,
  useCatalog,
  useQuickLevels,
} from "@agenteschat/client";
import {
  type AccessResource,
  asksAt,
  LEVELS,
  type Level,
  type LevelState,
  rulesAt,
} from "@agenteschat/client/lib/access-levels";
import { approvalsLevelOf } from "@agenteschat/client/lib/approvals-level";
import { runCodeNote } from "@agenteschat/client/lib/brain";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { choiceOf, fromMailLevel } from "@agenteschat/client/lib/mail";
import { addsConnectors, can as orgCan } from "@agenteschat/client/lib/permissions";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Icon,
  Locked,
  LogoMark,
  Menu,
  MenuHeading,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LevelRow,
  levelText,
  NoConnectors,
  PersonalTag,
  ResourceIcon,
  resourceName,
  toolLabel,
  useConnectedById,
} from "@/components/AccessLevels";
import { useOpenAppStore } from "@/components/app-store-context";
import { ConnectorIcon, hasOwnMark } from "@/components/ConnectorIcon";
import { DatabaseIcon } from "@/components/DatabaseConnect";
import { ErrorState, LoadingList } from "@/components/Loading";
import { MailIcon } from "@/components/MailConnect";
import { PersonalOf } from "@/components/OwnerScope";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useFocusHome } from "@/hooks/useFocusHome";
import { ownsOrManages } from "@/lib/agent-edit";
import { lookOf } from "@/lib/look";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import { AlwaysApprove } from "./AlwaysApprove";
import { AppDialog, OthersAppDialog } from "./AppDialog";
import { ApprovalsLevelRow } from "./ApprovalsLevelRow";
import { LockNote, useAgentEdit } from "./context";
import { DatabaseDialog, useAgentDatabaseList } from "./DatabaseAccess";
import { MailboxDialog, mailAsks, useAgentMailboxes } from "./MailAccess";
import { ToolServersRow } from "./ToolServersRow";

/**
 * The agent's apps, one list on Aplicativos and on the overview: its apps, mailboxes and databases, each a row with its
 * level that opens its own dialog; the ones it doesn't use are in "Adicionar app". An app's level is the page's draft
 * (the save bar, on both tabs), the other dialogs save on their own. After them, its built-in tools: the last row on the
 * overview, whose "Como trabalha" has the approvals; on Aplicativos in a card with how much it asks.
 * Connections: the team's, then the viewer's own personal ones, then other people's personal ones the agent holds, for
 * who may take them off (ADR 0099 addendum).
 */
export function AppsCard({ overview }: { overview?: boolean }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { agent, g, viewer, draft, setLevel, can, changeOf, resources, accessState } = useAgentEdit();
  const access = useAgentAccess(org.id, agent.id);
  const seesOthers = viewer !== "member" || orgCan(org, "manage_connectors");
  const others = useAgentAccess(org.id, agent.id, seesOthers, { others: true });
  const items = useConnectedById();
  const catalog = useCatalog();
  const dir = useDirectory(org.id);
  const kept = useApprovalRules(org.id, agent.id);
  const rules = kept.data ?? [];
  const mail = useAgentMailboxes();
  const data = useAgentDatabaseList();
  /** The row whose dialog is open. */
  const [open, setOpen] = useState<string | null>(null);
  useFocusHome("ac-connectors-card", ["ac-connectors"]);

  const editable = can("levels");
  const approvals = approvalsLevelOf(agent);
  const level = (r: AccessResource) => draft.levels[r.id] ?? "none";
  const keptOf = (r: AccessResource) => rules.filter((x) => x.connectionId === r.connectionId).length;
  const connectors = resources
    .filter((r) => r.kind === "connector")
    .sort((a, b) => Number(a.personal) - Number(b.personal));
  const listed = (r: AccessResource) => level(r) !== "none" || Boolean(changeOf(`levels:${r.id}`)) || keptOf(r) > 0;
  const theirs = seesOthers
    ? (others.data?.connectors ?? []).filter((c) => c.ownerUserId && c.ownerUserId !== me.user.id)
    : [];
  const boxes = mail.boxes.filter((b) => fromMailLevel(b.saved?.level) !== "none");
  const databases = data.databases.filter((d) => d.saved?.level === "read");
  const status = (r: AccessResource) => {
    const was = [`levels:${r.id}`, ...(r.connector === "github" ? ["repos"] : [])]
      .map((key) => changeOf(key)?.was)
      .find(Boolean);
    if (was)
      return (
        <>
          {t("agentPage.before")} <s>{was}</s>
        </>
      );
    const asks = asksAt(r, level(r), approvals, kept.data ?? null).length;
    if (asks > 0) return t("agentPage.access.asksBefore", { count: asks });
    const runs = approvals === "risky" ? rulesAt(r, level(r), rules).length : 0;
    if (runs > 0) return t("agentPage.access.approves", { count: runs });
    return r.personal ? <PersonalTag /> : undefined;
  };

  // One the agent gains starts at its first level past "Sem acesso", with its dialog open on it. Whoever connected a
  // mailbox gives it here even where the rest is read-only for them.
  const free: Addable[] = [
    ...connectors
      .filter((r) => editable && !listed(r))
      .map((r) => ({
        ...addableApp(t, r, items),
        onAdd: () => {
          setLevel(r.id, r.levels.includes("read") ? "read" : "write");
          setOpen(r.id);
        },
      })),
    ...mail.boxes
      .filter((b) => b.editable && !boxes.includes(b))
      .map(({ account, name }) => ({
        id: `mail:${account.id}`,
        name,
        mark: <MailIcon choice={choiceOf(account)} size="line" />,
        waits: account.status === "pending" ? t("mail.status.pending") : undefined,
        onAdd: () => setOpen(`mail:${account.id}`),
      })),
    ...data.databases
      .filter((d) => editable && !databases.includes(d))
      .map(({ connection }) => ({
        id: `db:${connection.id}`,
        name: connection.label,
        mark: <DatabaseIcon size="line" />,
        onAdd: () => setOpen(`db:${connection.id}`),
      })),
  ];
  const adds = editable || free.length > 0;
  const changesAll = editable && connectors.length > 1;
  // The team's connectors at once: a personal one stays at what its person chose.
  const allConnectors = (l: Level) => {
    for (const r of connectors) if (!r.personal && r.levels.includes(l)) setLevel(r.id, l);
  };

  const shown = connectors.filter(listed);
  const loading = accessState === "loading" || mail.loading || data.loading || kept.isLoading;
  const failed =
    accessState === "unavailable" ? access : (mail.failed ?? data.failed ?? (kept.isError && !kept.data ? kept : null));
  const empty = shown.length + theirs.length + boxes.length + databases.length === 0;
  // With no app yet, the empty place under the head has the button; on the overview that place is one quiet line.
  const headAdds = overview || !empty;
  const nothingConnected = connectors.length + mail.boxes.length + data.databases.length === 0;
  const opened = connectors.find((r) => r.id === open);
  const openedTheirs = theirs.find((c) => `others:${c.connectionId}` === open);
  const openedBox = mail.boxes.find((b) => `mail:${b.account.id}` === open);
  const openedDatabase = data.databases.find((d) => `db:${d.connection.id}` === open);
  const close = () => setOpen(null);
  const ownerOf = (c: (typeof theirs)[number]) =>
    (c.ownerUserId && dir.memberById.get(c.ownerUserId)?.name) || t("channel.unknownPerson");
  const theirIcon = (c: (typeof theirs)[number]) => (
    <ConnectorIcon def={catalog.data?.connectors.find((d) => d.id === c.connector) ?? null} label={c.label} />
  );

  // On the overview, who may not read its access sees no card, never one with an error.
  if (overview && accessState === "unavailable") return null;
  const builtins = <BuiltinsRow rules={rules.filter((r) => r.connectionId === null).length} />;

  return (
    <>
      <Card as="section" id="ac-connectors-card" className="agp-card" aria-labelledby="ac-connectors">
        <CardHeader
          id="ac-connectors"
          icon={overview ? "plug" : undefined}
          title={isPersonal(org) ? t("agentPage.access.connectorsPersonal") : t("connectors.title")}
          action={
            !loading && (changesAll || (adds && headAdds)) ? (
              <span className="ac-acts">
                {changesAll && (
                  <MoreMenu label={t("agentPage.access.setAll")}>
                    <MenuHeading>{t("agentPage.access.setAll")}</MenuHeading>
                    {LEVELS.map((l) => (
                      <MenuItem key={l} onSelect={() => allConnectors(l)}>
                        {t(`access.level.${l}`)}
                      </MenuItem>
                    ))}
                  </MoreMenu>
                )}
                {headAdds && <AddApp free={free} />}
              </span>
            ) : (
              // A member reads who edits it once, over the cards.
              overview && !editable && viewer !== "member" && <LockNote field="levels" />
            )
          }
        />
        {loading ? (
          <LoadingList count={3} trailing />
        ) : (
          <>
            {failed && <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />}
            {empty &&
              !failed &&
              (overview ? (
                <p className="muted">{t("agentPage.overview.noAppsTitle", g)}</p>
              ) : nothingConnected ? (
                <NoConnectors look={lookOf(agent) ?? true} />
              ) : (
                <EmptyState
                  size="panel"
                  agent={lookOf(agent) ?? true}
                  title={t("agentPage.overview.noAppsTitle", g)}
                  actions={adds && <AddApp free={free} primary />}
                />
              ))}
            {(!empty || overview) && (
              <SettingRows>
                {shown.map((r) => {
                  const name = resourceName(t, r, items);
                  return (
                    <SettingRow
                      key={r.id}
                      mark={<ResourceIcon resource={r} items={items} name={name} />}
                      title={name}
                      status={status(r)}
                      value={t(`access.level.${level(r)}`)}
                      onOpen={() => setOpen(r.id)}
                    />
                  );
                })}
                {boxes.map((b) => {
                  const asks = mailAsks(b.saved, approvals);
                  return (
                    <SettingRow
                      key={b.account.id}
                      mark={<MailIcon choice={choiceOf(b.account)} />}
                      title={softBreaks(b.name, "@.")}
                      status={
                        b.account.status === "needs_reconnect" ? (
                          t("mail.status.needs_reconnect")
                        ) : asks > 0 ? (
                          t("agentPage.access.asksBefore", { count: asks })
                        ) : b.owner ? (
                          <PersonalOf name={b.owner} />
                        ) : undefined
                      }
                      value={t(`access.level.${fromMailLevel(b.saved?.level)}`)}
                      onOpen={() => setOpen(`mail:${b.account.id}`)}
                    />
                  );
                })}
                {databases.map(({ connection }) => (
                  <SettingRow
                    key={connection.id}
                    mark={<DatabaseIcon />}
                    title={connection.label}
                    value={t("access.level.read")}
                    onOpen={() => setOpen(`db:${connection.id}`)}
                  />
                ))}
                {theirs.map((c) => (
                  <SettingRow
                    key={c.connectionId}
                    mark={theirIcon(c)}
                    title={c.label}
                    status={<PersonalOf name={ownerOf(c)} />}
                    onOpen={() => setOpen(`others:${c.connectionId}`)}
                  />
                ))}
                {overview && builtins}
              </SettingRows>
            )}
          </>
        )}
      </Card>
      {!overview && !loading && (
        <Card>
          <SettingRows>
            <ApprovalsLevelRow />
            {builtins}
            {ownsOrManages(viewer) && <ToolServersRow agent={agent} />}
          </SettingRows>
        </Card>
      )}
      {opened && <AppDialog resource={opened} onClose={close} />}
      {openedBox && <MailboxDialog box={openedBox} onClose={close} />}
      {openedDatabase && <DatabaseDialog {...openedDatabase} onClose={close} />}
      {openedTheirs && (
        <OthersAppDialog
          connection={openedTheirs}
          icon={theirIcon(openedTheirs)}
          owner={ownerOf(openedTheirs)}
          onClose={close}
        />
      )}
    </>
  );
}

/** The built-in tools on one row, how many are on, which opens them. `rules`: the commands it runs without asking. */
function BuiltinsRow({ rules }: { rules: number }) {
  const { t } = useTranslation();
  const { agent, saved, resources, can } = useAgentEdit();
  const noChrome = useNoChrome(can("levels"));
  const [open, setOpen] = useState(false);
  const builtins = resources.filter((r) => r.kind === "builtin");
  if (builtins.length === 0) return null;
  const on = builtins.filter((r) => (saved.levels?.[r.id] ?? "none") !== "none");
  return (
    <>
      <SettingRow
        id="agent-builtin-tools"
        mark={
          <span className="connector-icon connector-icon--brand" aria-hidden="true">
            <LogoMark size={20} />
          </span>
        }
        title={t("agentPage.access.builtin")}
        status={
          noChrome && on.some((r) => r.area === "browser")
            ? noChrome
            : approvalsLevelOf(agent) === "risky" && rules > 0
              ? t("agentPage.access.approves", { count: rules })
              : undefined
        }
        value={t("agentPage.overview.builtinCount", { count: on.length, total: builtins.length })}
        onOpen={() => setOpen(true)}
      />
      <BuiltinsDialog open={open} onClose={() => setOpen(false)} builtins={builtins} />
    </>
  );
}

/** One entry of "Adicionar app". */
interface Addable {
  id: string;
  name: string;
  /** Its own mark at an icon's size; a service without one goes by its name alone, as in a line of words. */
  mark: ReactNode;
  /** It can't be added yet, and why ("Connecting"). */
  waits?: string;
  onAdd: () => void;
}

/** A connected app as an entry of "Adicionar app". */
function addableApp(t: TFunction, r: AccessResource, items: ReturnType<typeof useConnectedById>) {
  const name = resourceName(t, r, items);
  const item = r.connectionId ? items.get(r.connectionId) : undefined;
  return {
    id: r.id,
    name,
    mark:
      item && hasOwnMark(item.def, item.image) ? (
        <ConnectorIcon def={item.def} image={item.image} label={name} size="line" />
      ) : null,
  };
}

/**
 * "Adicionar app": the workspace's apps the agent doesn't use yet, then the store for one the workspace hasn't
 * connected, for who may connect apps. `primary`: the one button of an empty place.
 */
function AddApp({ free, primary }: { free: Addable[]; primary?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const openStore = useOpenAppStore();
  const store = addsConnectors(org);
  if (free.length === 0 && !store) return null;
  const label = t("connectors.add");
  return (
    <Menu
      label={label}
      align={primary ? undefined : "end"}
      trigger={
        <Button {...(primary ? { variant: "primary" } : { size: "sm" })} icon="plus">
          {label}
        </Button>
      }
    >
      {free.length > 0 && <MenuHeading>{t("agentPage.overview.addFromWorkspace")}</MenuHeading>}
      {free.map((a) => (
        <MenuItem
          key={a.id}
          {...(a.mark ? { leading: a.mark } : { icon: "plug" as const })}
          disabled={Boolean(a.waits)}
          hint={a.waits}
          onSelect={a.onAdd}
        >
          {a.name}
        </MenuItem>
      ))}
      {free.length > 0 && store && <MenuSeparator />}
      {store && (
        <MenuItem icon="apps" description={t("agentPage.overview.opensStore")} onSelect={() => openStore()}>
          {t("connectors.add")}
        </MenuItem>
      )}
    </Menu>
  );
}

/**
 * Its browser is on, but its computer has no Google Chrome: the sentence that says so, said where the browser is turned
 * on; null while all is well.
 */
function useNoChrome(asked: boolean): string | null {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const browser = useAgentBrowserSettings(org.id, agent.id, asked).data;
  return browser?.chromeMissing && browser.machine
    ? t("browser.chrome.notFound", { computer: computerNameOf(t, org.name, browser.machine.name, isPersonal(org)) })
    : null;
}

/**
 * The built-in tools (Drive, Tarefas, the browser…), one level each, saved together with Salvar and taken back with the
 * toast's "Desfazer", then the commands its computer runs without asking. Who may not change levels reads them and
 * closes.
 */
function BuiltinsDialog({
  open,
  onClose,
  builtins,
}: {
  open: boolean;
  onClose: () => void;
  builtins: AccessResource[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { agent, g, saved, can, changeOf, revert } = useAgentEdit();
  const items = useConnectedById();
  const noChrome = useNoChrome(open);
  const quick = useQuickLevels(org.id, agent.id);
  const [draft, setDraft] = useState<Record<string, Level>>({});
  const editable = can("levels");
  const savedLevel = (id: string): LevelState => saved.levels?.[id] ?? "none";
  const level = (r: AccessResource): LevelState => draft[r.id] ?? savedLevel(r.id);
  const changes = Object.fromEntries(Object.entries(draft).filter(([id, l]) => l !== savedLevel(id)));
  const close = () => {
    setDraft({});
    onClose();
  };
  const builtinNote = (r: AccessResource, now: LevelState) => {
    if (r.area === "browser" && noChrome && now !== "none")
      return (
        <span className="level-row__owner ac-iconline">
          <Icon name="alert" size={14} />
          <span>{noChrome}</span>
        </span>
      );
    // Its CLI's own shell and files go with "Run code", its files alone with "Files only" (ADR 0252 addendum).
    const note = runCodeNote(t, r.area, agent.brain?.kind, now);
    return note ? <span className="muted">{note}</span> : undefined;
  };
  const save = () =>
    quick.set.mutate(changes, {
      onSuccess: ({ before }) => {
        for (const id of Object.keys(changes)) if (changeOf(`levels:${id}`)) revert(`levels:${id}`);
        close();
        toast.show(t("agentPage.overview.builtinSaved", { ...g, name: agent.name }), "info", {
          label: t("agentPage.undo"),
          run: () => quick.undo.mutate(before, { onError: (e) => toast.show(errorText(t, e), "error") }),
        });
      },
      onError: (e) => toast.show(errorText(t, e), "error"),
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title={t("agentPage.access.builtin")}
      closeLabel={t("common.close")}
    >
      <Locked when={quick.set.isPending}>
        <DialogBody>
          <ul className="level-list" aria-label={t("access.kind.builtin")}>
            {builtins.map((r) => {
              const name = resourceName(t, r, items);
              const now = level(r);
              return (
                <LevelRow
                  key={r.id}
                  icon={<ResourceIcon resource={r} items={items} name={name} />}
                  area={r.area}
                  name={name}
                  hint={levelText(t, r, now, g)}
                  asks={asksAt(r, now, agent.approvalsLevel).map((x) => toolLabel(t, r, x))}
                  extra={builtinNote(r, now)}
                  levels={r.levels}
                  value={now}
                  onChange={editable ? (l) => setDraft((d) => ({ ...d, [r.id]: l })) : undefined}
                />
              );
            })}
          </ul>
          <AlwaysApprove connectionId={null} />
        </DialogBody>
      </Locked>
      <DialogFooter>
        {editable ? (
          <>
            <Button onClick={close}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              disabled={Object.keys(changes).length === 0}
              loading={quick.set.isPending}
              onClick={save}
            >
              {t("common.save")}
            </Button>
          </>
        ) : (
          <Button onClick={close}>{t("common.close")}</Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
