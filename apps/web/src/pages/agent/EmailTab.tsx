import {
  type AgentEmailThread,
  useAgentEmail,
  useAgentEmailActions,
  useAgentEmailMutations,
  useAgentEmailSettings,
} from "@agenteschat/client";
import {
  asksLine,
  EMAIL_FILTER,
  EMAIL_FOLDERS,
  EMAIL_SEARCH_MAX,
  EMAIL_START_MAX,
  type EmailFolder,
  type EmailNames,
  emailAudienceLine,
  emailHealthNotice,
  emailWho,
  rowMark,
} from "@agenteschat/client/lib/agent-email";
import { listTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { sentLine } from "@agenteschat/client/lib/text";
import { badgeCount } from "@agenteschat/client/lib/unread";
import {
  Button,
  Card,
  EmptyState,
  Icon,
  type IconName,
  Refreshing,
  SearchField,
  Segmented,
  scrollerOf,
} from "@agenteschat/ui";
import { clipText } from "@agenteschat/ui/widgets/spec";
import type { TFunction } from "i18next";
import {
  type KeyboardEvent,
  type ReactNode,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useCopy } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useEmailNames } from "@/hooks/useEmailNames";
import type { MenuEntry } from "@/lib/context-menu";
import { entityMenu } from "@/lib/entity-menu";
import { lookOf } from "@/lib/look";
import { useAgentEdit } from "./context";
import { EditDialog } from "./EditDialog";
import { AgentEmailDialog } from "./EmailDialog";
import { AddressWithIcon, AsksLine, EmailThread, useMoveToSpam } from "./EmailThread";
import { AudienceEditor } from "./SettingsTab";
import "./email.css";

/**
 * Email: the agent's own address and its conversations by it (ADR 0333), in the folders every mail app has, one open at
 * a time in the same place. A row says who, what about and when, and nothing else: the rest is in the conversation.
 * Every name, subject and text here was typed by a stranger: shown as text, and with the characters that turn its
 * direction written out (`sentLine`).
 */
export function EmailTab({
  mail,
  from,
  onMail,
}: {
  mail?: string;
  /** The folder `mail` was opened from. */
  from?: EmailFolder;
  onMail?: (threadId: string | null, folder: EmailFolder) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { agent, can, goTo, openWork } = useAgentEdit();
  const g = agentGrammar(agent.name);
  // Null while a conversation opened by its address alone hasn't said where it belongs.
  const [at, setAt] = useState<EmailFolder | null>(from ?? (mail ? null : "inbox"));
  // Another conversation in the address, also by the browser's Back: the folder goes with it. From the inbox it names
  // none, and the conversation says so by itself.
  const [shownMail, setShownMail] = useState(mail);
  if (mail !== shownMail) {
    setShownMail(mail);
    if (mail) setAt(from ?? null);
  }
  const folder = at ?? "inbox";
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const search = useDeferredValue(q.trim());
  const [local, setLocal] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [audienceOpen, setAudienceOpen] = useState(false);
  const dir = useDirectory(org.id);
  const copy = useCopy();
  const names = useEmailNames();
  const list = useAgentEmail(org.id, agent.id, { filter: EMAIL_FILTER[folder], q: search });
  const settings = useAgentEmailSettings(org.id, agent.id);
  const { update } = useAgentEmailMutations(org.id);
  const { markRead, markUnread, markAllRead } = useAgentEmailActions(org.id, agent.id);
  const moveToSpam = useMoveToSpam();
  const openId = onMail ? (mail ?? null) : local;
  const head = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  /** Where the list stood when a conversation was opened from it. */
  const place = useRef<number | null>(null);
  const go = (id: string | null, box: EmailFolder) => {
    if (id) place.current = scrollerOf(rows.current)?.scrollTop ?? null;
    setAt(box);
    if (onMail) onMail(id, box);
    else setLocal(id);
  };

  // Closed, the list is where it was and the keyboard on the row that opened it, or on the folder once the row left it.
  const left = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (openId) left.current = openId;
    else if (left.current) {
      const scroller = scrollerOf(head.current);
      if (scroller && place.current !== null) scroller.scrollTop = place.current;
      (
        rows.current?.querySelector<HTMLElement>(`[data-mail="${CSS.escape(left.current)}"]`) ??
        head.current?.querySelector<HTMLElement>('[aria-checked="true"]')
      )?.focus({ preventScroll: place.current !== null });
      left.current = place.current = null;
    }
  }, [openId]);
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const endSearch = () => {
    setQ("");
    setSearching(false);
    opener.current?.focus();
  };
  useEffect(() => {
    if (searching) field.current?.focus();
  }, [searching]);

  const first = list.data?.pages[0];
  const threads = list.data?.pages.flatMap((page) => page.threads) ?? [];
  const state = settings.data?.state ?? agent.email?.state ?? "off";
  const address = settings.data?.address ?? agent.email?.address ?? null;
  const writers = settings.data?.writers;
  const counts = first?.counts;

  if (openId)
    return (
      <EmailThread
        key={openId}
        id={openId}
        row={threads.find((thread) => thread.id === openId)}
        writers={writers}
        folder={at}
        onBack={(box) => go(null, box)}
      />
    );

  // On its way back from a folder or a search with nothing in it, the list isn't empty: it hasn't come yet.
  const coming = list.isPending || (list.isPlaceholderData && threads.length === 0);
  const any = threads.length > 0 || coming || folder !== "inbox" || Boolean(search) || Boolean(counts?.all);
  const turnOn =
    state === "off" || state === "failed"
      ? {
          label: t(state === "failed" ? "common.retry" : "agentEmail.off.turnOn"),
          loading: update.isPending,
          run: () => update.mutate({ agentId: agent.id, enabled: true }),
        }
      : undefined;
  const count = (value: EmailFolder) => (value === "inbox" ? counts?.unread : value === "spam" ? counts?.held : 0);
  const searchFor = t(`agentEmail.searchIn.${folder}`);
  const elsewhere = folder === "inbox" ? "sent" : "inbox";
  const health = emailHealthNotice(t, i18n.language, first?.health, org.name);

  // From the agent as it is now: what was read with the emails is from before a change made here.
  const answers = emailAudienceLine(
    t,
    agent,
    { writers, notice: first?.notice },
    (id) => dir.memberById.get(id)?.name,
    dir.roleName,
  );

  // One at a time, the one that stops the most first.
  const note =
    first?.notice === "workspace_paused" && (state === "on" || state === "creating") ? (
      <EmailNote icon="pause">{t("agentEmail.notice.workspacePaused", g)}</EmailNote>
    ) : any && state !== "on" ? (
      <EmailNote icon="mail" action={turnOn}>
        {t(`agentEmail.${state}.title`, g)}
      </EmailNote>
    ) : first?.notice === "plan" && state === "on" && !health?.paused ? (
      <EmailNote
        icon="alert"
        why={t("agentEmail.notice.outsideWhy")}
        action={
          can("brain")
            ? {
                label: t("agentEmail.notice.changePlan"),
                run: () => (isRightHand(agent) ? goTo("settings") : openWork("brain")),
              }
            : undefined
        }
      >
        {t("agentEmail.notice.outside", g)}
      </EmailNote>
    ) : health ? (
      <EmailNote icon="alert" why={health.text} urgent={health.paused}>
        {health.title}
      </EmailNote>
    ) : first?.notice === "audience" && answers && state === "on" ? (
      <EmailNote
        icon="members"
        quiet
        action={
          can("audience")
            ? {
                label: t("agentSetup.change"),
                run: () => (isRightHand(agent) ? goTo("settings") : setAudienceOpen(true)),
              }
            : undefined
        }
      >
        {answers}
      </EmailNote>
    ) : null;
  const asks =
    folder === "inbox" && !search && first ? asksLine(t, first, agent.name, (s) => quotedSubject(s, t)) : null;

  const menu = (thread: AgentEmailThread): MenuEntry[] =>
    // A server that says no `asOf` is older than all of it.
    folder === "sent" || !first?.asOf
      ? []
      : [
          {
            kind: "item",
            id: "read",
            label: t(thread.unread ? "contextMenu.markRead" : "contextMenu.markUnread"),
            icon: "mail",
            run: () =>
              thread.unread ? markRead.mutate({ id: thread.id, asOf: first.asOf }) : markUnread.mutate(thread.id),
          },
          ...(folder === "inbox"
            ? ([
                {
                  kind: "item",
                  id: "spam",
                  label: t("agentEmail.spam.move"),
                  icon: "shield",
                  run: () => moveToSpam(thread.id),
                },
                { kind: "separator" },
                {
                  kind: "item",
                  id: "all-read",
                  label: t("notifications.readAll"),
                  icon: "check",
                  disabled: !counts?.unread,
                  run: () => markAllRead.mutate(first.asOf),
                },
              ] satisfies MenuEntry[])
            : []),
        ];

  return (
    <Card as="section" className="agp-card" aria-label={t("agentPage.tabs.email")}>
      <div className="agp-mail__top" ref={head}>
        <div className="agp-mail__head">
          {searching ? (
            <SearchField
              ref={field}
              size="sm"
              data-esc-own
              maxLength={EMAIL_SEARCH_MAX}
              aria-label={searchFor}
              placeholder={searchFor}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && endSearch()}
              onClear={endSearch}
              clearLabel={t("filters.clearSearch")}
            />
          ) : (
            <h2>
              {address ? (
                <Button
                  variant="bare"
                  className="agp-mail__address"
                  title={t("agentEmail.copy")}
                  onClick={() => void copy(address, t("agentEmail.copied"))}
                >
                  <AddressWithIcon text={address}>
                    <Icon name="copy" size={16} inline className="agp-mail__copy" label={t("agentEmail.copy")} />
                  </AddressWithIcon>
                </Button>
              ) : (
                t("agentPage.tabs.email")
              )}
            </h2>
          )}
          {any && (
            <Segmented
              size="sm"
              block
              label={t("agentEmail.show")}
              value={folder}
              onValueChange={setAt}
              options={EMAIL_FOLDERS.map((value) => {
                const n = count(value);
                return { value, label: t(`agentEmail.folder.${value}`), hint: n ? badgeCount(n) : undefined };
              })}
            />
          )}
          <span className="ac-acts agp-mail__tools">
            {any && (
              <Button
                ref={opener}
                size="sm"
                variant="ghost"
                iconOnly
                icon="search"
                aria-pressed={searching}
                aria-label={t("agentEmail.search")}
                title={t("agentEmail.search")}
                onClick={searching ? endSearch : () => setSearching(true)}
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="cog"
              aria-label={t("agentEmail.settings")}
              title={t("agentEmail.settings")}
              onClick={() => setSettingsOpen(true)}
            />
          </span>
        </div>
      </div>
      {(note || asks) && (
        <div className="agp-mail__notes">
          {note}
          {asks && <AsksLine ask={asks.ask}>{asks.text}</AsksLine>}
        </div>
      )}
      <Refreshing busy={list.isPlaceholderData} label={t("common.loading")}>
        {coming && list.fetchStatus === "paused" ? (
          <ErrorState message={t("common.offline")} onRetry={() => void list.refetch()} />
        ) : list.isError && !list.data ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : coming ? (
          <LoadingList avatar={false} />
        ) : threads.length > 0 ? (
          <ul className="agp-list agp-mail" ref={rows} onKeyDown={moveRow}>
            {threads.map((thread) => (
              <li key={thread.id}>
                <EmailRow
                  thread={thread}
                  names={names}
                  folder={folder}
                  menu={() => menu(thread)}
                  onOpen={() => go(thread.id, folder)}
                />
              </li>
            ))}
          </ul>
        ) : search ? (
          <EmptyState
            size="inline"
            actions={
              <Button
                size="sm"
                onClick={() => {
                  setAt(elsewhere);
                  // This button goes with what it says: the keyboard goes on in the search.
                  field.current?.focus();
                }}
              >
                {t(`agentEmail.searchIn.${elsewhere}`)}
              </Button>
            }
          >
            {t(`agentEmail.notFound.${folder}`, { q: search })}
          </EmptyState>
        ) : any ? (
          <EmptyState size="panel" title={t(`agentEmail.empty.${folder}`)}>
            {folder === "spam" ? t("agentEmail.dialog.whoHelp", g) : undefined}
          </EmptyState>
        ) : state === "on" ? (
          <EmptyState size="panel" agent={lookOf(agent) ?? true} title={t("agentEmail.empty.title")}>
            {t(
              writers === "team"
                ? "agentEmail.empty.textTeam"
                : writers !== "list"
                  ? "agentEmail.empty.text"
                  : settings.data?.writerRules.length
                    ? "agentEmail.empty.textList"
                    : "agentEmail.nobody",
              { ...g, org: org.name },
            )}
          </EmptyState>
        ) : (
          <EmptyState
            size="panel"
            agent={lookOf(agent) ?? true}
            mood="thinking"
            title={t(`agentEmail.${state}.title`, g)}
            actions={
              turnOn && (
                <Button
                  variant="primary"
                  icon={state === "off" ? "mail" : undefined}
                  loading={turnOn.loading}
                  onClick={turnOn.run}
                >
                  {turnOn.label}
                </Button>
              )
            }
          >
            {t(state === "off" ? "agentEmail.off.textNew" : `agentEmail.${state}.text`, g)}
          </EmptyState>
        )}
      </Refreshing>
      {list.hasNextPage && !coming && (
        <div className="agp-files__more">
          <Button size="sm" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t("drive.loadMore")}
          </Button>
        </div>
      )}
      <AgentEmailDialog agent={agent} open={settingsOpen} onOpenChange={setSettingsOpen} />
      <EditDialog
        open={audienceOpen}
        onClose={() => setAudienceOpen(false)}
        title={t("audience.title", g)}
        fields={["audience"]}
      >
        <AudienceEditor />
      </EditDialog>
    </Card>
  );
}

/** The longest subject said inside one of our own lines. */
const SUBJECT_MAX = 60;
/** A stranger's subject inside our words, kept from turning their direction. */
const quotedSubject = (subject: string, t: TFunction) =>
  `\u2068${clipText(sentLine(subject), SUBJECT_MAX) || t("approval.email.noSubject")}\u2069`;

/** What keeps the agent from its email, on one short line, the reason behind "Why". */
function EmailNote({
  icon,
  why,
  action,
  urgent,
  quiet,
  children,
}: {
  icon: IconName;
  why?: string;
  action?: { label: string; loading?: boolean; run: () => void };
  urgent?: boolean;
  /** How the agent is set, with nothing to put right. */
  quiet?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="agp-mail__note ac-iconline" role={urgent ? "alert" : undefined}>
      <Icon name={icon} size={16} className={quiet ? undefined : "agp-mail__waits"} />
      <div>
        {children}
        {why && (
          <>
            <span className="agp-mail__notegap"> </span>
            <Button variant="link" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
              {t("agentEmail.notice.why")}
            </Button>
          </>
        )}
        {action && (
          <>
            <span className="agp-mail__notegap"> </span>
            <Button variant="link" loading={action.loading} onClick={action.run}>
              {action.label}
            </Button>
          </>
        )}
        {why && (
          <p id={id} hidden={!open}>
            {why}
          </p>
        )}
      </div>
    </div>
  );
}

/** Up and down go from row to row, as in every mail app. */
function moveRow(e: KeyboardEvent<HTMLUListElement>) {
  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-mail]")];
  const next = all[all.indexOf(document.activeElement as HTMLElement) + step];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

/**
 * One conversation on one line, or two in a narrow list: who, what about and how it starts, when. Read or not is the
 * dot and the weight of the name, and there is one other mark at most (`rowMark`).
 */
function EmailRow({
  thread,
  names,
  folder,
  menu,
  onOpen,
}: {
  thread: AgentEmailThread;
  names: EmailNames;
  folder: EmailFolder;
  menu: () => MenuEntry[];
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { agent } = useAgentEdit();
  const sent = folder === "sent";
  const unread = Boolean(thread.unread) && !sent;
  const mark = rowMark(t, thread, folder);
  // Cut at a word with no "…": it is a hint however wide the row, and dots with room after them read as a mistake.
  const start = clipText(sentLine(thread.snippet), EMAIL_START_MAX).replace(/…$/, "");
  const who = emailWho(thread.name, thread.address, names);
  return (
    <Button
      variant="bare"
      data-mail={thread.id}
      data-unread={unread || undefined}
      className="agp-mail__row"
      onClick={onOpen}
      {...entityMenu(menu)}
    >
      {unread && <span className="agp-mail__dot" role="img" aria-label={t("agentEmail.unread")} />}
      <span className="agp-mail__name">
        <bdi>{sent ? t("agentEmail.sentTo", { name: who }) : who}</bdi>
      </span>
      <span className="agp-mail__words">
        <bdi>{sentLine(thread.subject) || t("approval.email.noSubject")}</bdi>
        {start && (
          <span className="agp-mail__start">
            {" "}
            {/* A mark, not "Ada:", which a stranger's own words could start with. In Sent they are always the agent's. */}
            {thread.lastIsOurs && !sent && (
              <Icon name="reply" size={14} inline className="agp-mail__ours" label={`${agent.name}:`} />
            )}
            <bdi>{start}</bdi>
          </span>
        )}
      </span>
      <span className="agp-mail__end">
        {mark && <Icon name={mark.sign} size={14} inline className={`agp-mail__${mark.sign}`} label={mark.text} />}
        <span>{listTime(t, i18n.language, thread.at)}</span>
      </span>
    </Button>
  );
}
