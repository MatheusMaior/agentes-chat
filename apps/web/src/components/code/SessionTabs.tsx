import {
  type CodeConversation,
  type CodeSession,
  type CodeTerminal,
  type CodeTerminals,
  useCodeConversationActions,
  useCodeTerminals,
  useEndCodeTerminal,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  CloseButton,
  Icon,
  type IconName,
  InlineName,
  Menu,
  MenuHeading,
  MenuItem,
  MenuNote,
  MenuSeparator,
  PixelSpinner,
} from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { Fragment, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { contextMenuHandler, type MenuEntry, openContextMenu } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { WaitMark } from "./CodeList";
import {
  type CodeSessionTabs,
  captureTabId,
  isCaptureTab,
  isTerminalTab,
  OVERVIEW_TAB,
  overviewTerminalKeep,
  TALK_TAB,
  terminalTabKeep,
} from "./layout";

/** Another conversation's tab (ADR 0215 §16), by its thread's root: no file is named so (no path starts with ":"). */
export const conversationKey = (rootId: string) => `${TALK_TAB}:${rootId}`;
/** A conversation's tab, the main one's or another's. */
export const isConversationKey = (key: string) => key === TALK_TAB || key.startsWith(`${TALK_TAB}:`);

/** One tab of the row, as the row draws it. */
interface RowTab {
  key: string;
  name: string;
  /** Hover words: a file's path, a commit's subject, a conversation's whole name. */
  title?: string;
  icon: IconName;
  /** Every tab closes but the main conversation (closing the session closes it). */
  closable: boolean;
  /** A conversation's tab: its thread's root. Named by a double click or its menu; closed for everyone. */
  rootId?: string;
  dirty: boolean;
  /** A conversation's agent working, or waiting on this person. */
  work: "working" | "waiting" | null;
}

/** A conversation's work, as its tab shows it: a mark while its agent works or waits on the person, none at rest. */
const workOf = (work: string | undefined): RowTab["work"] => (work === "working" || work === "waiting" ? work : null);

/**
 * A conversation's name (ADR 0215 §16): its thread's title (a person's, or the one the thread's assessment wrote), else
 * its first message from a person, else its number.
 */
export function conversationName(t: TFunction, c: CodeConversation) {
  const named = c.title?.trim() || c.firstLine?.trim();
  if (named) return named;
  return c.n === 1 ? t("codeSessions.tabs.talk") : t("codeSessions.tabs.conversationN", { n: c.n });
}

/**
 * A terminal's number: the computer's, once its list was read here (the same in every window and for everyone), else
 * the one this browser gave it when it opened.
 */
function terminalNumber(keep: string, names: CodeSessionTabs["names"], listed: CodeTerminals | undefined) {
  const n = listed?.terminals.find((x) => x.mine && x.keep === keep)?.n ?? Number(names[keep]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * The session's tabs, under its header (ADR 0215 §16): its conversations (never closed), then each file, diff,
 * terminal and capture opened, in a row that scrolls sideways. What doesn't fit is also under "More", and "+" opens
 * another conversation or a terminal; both sit at the row's end, outside the tab list. The keys move as in a sheet's
 * tabs: the arrows, Home and End, Delete closes, Shift+F10 opens a tab's menu. ⌘W and ⌘T stay the browser's.
 */
export function SessionTabs({
  session,
  tabs,
  overview,
  onNewConversation,
}: {
  session: CodeSession;
  tabs: CodeSessionTabs;
  /** The overview is a tab here, right after the main conversation: the window has no room for it beside the conversation. */
  overview?: boolean;
  /** "+ Conversation". */
  onNewConversation?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const agentName = dir.agentById.get(session.agentId)?.name ?? "";
  const talk = useCodeConversationActions(org.id, session.id);
  // The conversation tab whose name is being written in place (a double click, or its menu's "Rename").
  const [naming, setNaming] = useState<string | null>(null);
  /** The tab the keys go back to once its name field gives way to it again (it isn't on screen until then). */
  const refocusTab = useRef<string | null>(null);
  // Read only by the "+" menu; the row names its terminals from what that read last.
  const listed = useCodeTerminals(org.id, session.id, false).data;
  // What a tab after the conversations shows: its name, icon and hover words.
  const look = (key: string): Pick<RowTab, "name" | "icon" | "title"> => {
    const diff = tabs.diffs.get(key);
    if (diff?.kind === "change") {
      const path = diff.change.path;
      return { icon: "gitPull", name: path.slice(path.lastIndexOf("/") + 1), title: path };
    }
    if (diff?.kind === "commit") return { icon: "gitPull", name: diff.commit.short, title: diff.commit.subject };
    if (diff) return { icon: "gitPull", name: t("codeSessions.gitTab.all", { base: session.baseBranch ?? "main" }) };
    if (isTerminalTab(key)) {
      const n = terminalNumber(terminalTabKeep(key), tabs.names, listed);
      return { icon: "codeBlock", name: n ? t("codeSessions.tabs.terminalN", { n }) : t("codeTerminal.label") };
    }
    if (isCaptureTab(key)) {
      const capture = tabs.media[captureTabId(key)]?.capture;
      const phone = capture?.device ?? "";
      if (capture?.kind === "video") return { icon: "video", name: t("codeSessions.tabs.recording", { phone }) };
      return { icon: "image", name: t("codeSessions.tabs.screenshot", { phone }) };
    }
    return { icon: "file", name: key.slice(key.lastIndexOf("/") + 1), title: key };
  };
  const conversations = session.conversations ?? [];
  const main = conversations.find((c) => c.n === 1);
  const mainName = main ? conversationName(t, main) : t("codeSessions.tabs.talk");
  const row: RowTab[] = [
    {
      key: TALK_TAB,
      name: mainName,
      title: mainName,
      icon: "message",
      closable: false,
      ...(main ? { rootId: main.rootId } : {}),
      dirty: false,
      work: workOf(main?.work ?? session.work),
    },
  ];
  for (const c of [...conversations].sort((a, b) => a.n - b.n)) {
    if (c.n < 2 || c.closed) continue;
    const name = conversationName(t, c);
    row.push({
      key: conversationKey(c.rootId),
      name,
      title: name,
      icon: "message",
      closable: true,
      rootId: c.rootId,
      dirty: false,
      work: workOf(c.work),
    });
  }
  const closedTalks = conversations.filter((c) => c.n >= 2 && c.closed).sort((a, b) => b.n - a.n);
  for (const key of tabs.open) {
    row.push({ key, ...look(key), closable: true, dirty: tabs.dirty.has(key), work: null });
  }
  if (overview) {
    const name = t("codeSessions.overview.title");
    row.splice(1, 0, { key: OVERVIEW_TAB, name, icon: "sidebar", closable: false, dirty: false, work: null });
  }
  // A tab that isn't here any more (a conversation gone, a tab closed elsewhere): the main conversation is on screen.
  const active = row.some((x) => x.key === tabs.active) ? tabs.active : TALK_TAB;

  const scroller = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const outer = (key: string) => tabRefs.current.get(key)?.closest<HTMLElement>("[data-tab]") ?? null;
  const bring = (key: string) => outer(key)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });

  // The tabs not wholly in view, for "More": measured as the row or a tab changes size, and as it scrolls.
  const [hidden, setHidden] = useState<string[]>([]);
  const signature = row.map((x) => x.key).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tabs themselves are observed again when they change
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const edge = box.getBoundingClientRect();
        const out: string[] = [];
        for (const el of box.children) {
          const key = el instanceof HTMLElement ? el.dataset.tab : undefined;
          if (!key) continue;
          const r = el.getBoundingClientRect();
          if (r.left < edge.left - 0.5 || r.right > edge.right + 0.5) out.push(key);
        }
        setHidden((was) => (was.length === out.length && was.every((k, i) => k === out[i]) ? was : out));
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const el of box.children) observer.observe(el);
    box.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      box.removeEventListener("scroll", measure);
    };
  }, [signature]);

  // The tab on screen stays in view, and takes the keys back after the one that had them closed (Delete).
  const refocus = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the tab on screen changes
  useEffect(() => {
    bring(active);
    if (refocus.current) {
      refocus.current = false;
      tabRefs.current.get(active)?.focus();
    }
  }, [active]);

  // A conversation closes for everyone in the session (its thread closed, its messages kept): the main one's tab takes
  // its place here at once. Its agent at work there stops only when the person says so, in a menu at the ×.
  const closeTalk = (tab: RowTab, stop = false) => {
    const rootId = tab.rootId;
    if (!rootId) return;
    if (tab.key === tabs.active) tabs.show(TALK_TAB);
    talk.close.mutate({ rootId, stop }, { onError: (error) => toast.show(errorText(t, error), "error") });
  };
  const close = (tab: RowTab, at?: { x: number; y: number }) => {
    if (!tab.closable) return;
    if (!tab.rootId) return tabs.close(tab.key);
    if (tab.work !== "working") return closeTalk(tab);
    const r = outer(tab.key)?.getBoundingClientRect();
    openContextMenu(at?.x ?? r?.left ?? 0, at?.y ?? r?.bottom ?? 0, [
      { kind: "header", label: t("codeSessions.tabs.closeWorking", agentGrammar(agentName)) },
      {
        kind: "item",
        id: "stop-close",
        label: t("codeSessions.tabs.stopAndClose"),
        icon: "close",
        danger: true,
        run: () => closeTalk(tab, true),
      },
    ]);
  };
  // Empty gives the name back to what the conversation is about: nothing to do where it was that already.
  const rename = (tab: RowTab, title: string) => {
    const rootId = tab.rootId;
    if (!rootId || (!title && !tab.title)) return;
    talk.rename.mutate({ rootId, title }, { onError: (error) => toast.show(errorText(t, error), "error") });
  };
  const menuOf = (tab: RowTab): MenuEntry[] => [
    ...(tab.rootId
      ? [
          {
            kind: "item" as const,
            id: "rename",
            label: t("codeSessions.tabs.rename"),
            icon: "edit" as const,
            run: () => setNaming(tab.key),
          },
        ]
      : []),
    ...(tab.closable
      ? [
          {
            kind: "item" as const,
            id: "close",
            label: t("codeSessions.tabs.close", { name: tab.name }),
            icon: "close" as const,
            run: () => close(tab),
          },
        ]
      : []),
  ];
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, tab: RowTab, index: number) => {
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      const entries = menuOf(tab);
      if (entries.length) openContextMenu(r.left, r.bottom, entries);
      return;
    }
    // F2 names a conversation in place, as a file is renamed in a tree.
    if (e.key === "F2" && tab.rootId) {
      e.preventDefault();
      setNaming(tab.key);
      return;
    }
    // The Mac's delete key sends Backspace. A file with something unsaved asks in its own bar, and keeps the keys.
    if ((e.key === "Delete" || e.key === "Backspace") && tab.closable) {
      e.preventDefault();
      // The tab on screen hands the keys to the one that takes its place; another tab (the overview opened something
      // meanwhile), to the tab on screen now.
      if (tab.key === active) refocus.current = !tab.dirty;
      else if (!tab.dirty) tabRefs.current.get(active)?.focus();
      close(tab);
      return;
    }
    // The arrows follow the reading direction: in a right-to-left language the next tab is on the left.
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step = (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0) * (rtl ? -1 : 1);
    let to = -1;
    if (e.key === "Home") to = 0;
    else if (e.key === "End") to = row.length - 1;
    else if (step) to = (index + step + row.length) % row.length;
    const next = row[to];
    if (!next) return;
    e.preventDefault();
    tabs.show(next.key);
    tabRefs.current.get(next.key)?.focus();
  };

  // A hidden tab's state under "More", in words: in the waiting color when it waits on the person.
  const hintOf = (tab: RowTab) => {
    if (tab.dirty) return <span className="code-tabs__wait">{t("codeSessions.files.unsaved")}</span>;
    if (tab.work === "waiting") return <span className="code-tabs__wait">{t("codeSessions.state.waiting")}</span>;
    return tab.work === "working" ? t("codeSessions.tabs.working") : undefined;
  };
  const more = row.filter((x) => hidden.includes(x.key));
  return (
    <div className="code-tabrow">
      <div ref={scroller} className="code-tabs" role="tablist" aria-label={t("codeSessions.tabs.label")}>
        {row.map((tab, index) => {
          const selected = tab.key === active;
          if (naming === tab.key)
            return (
              <span
                key={tab.key}
                className="code-tabs__tab code-tabs__naming"
                data-tab={tab.key}
                data-selected={selected || undefined}
              >
                <Icon name={tab.icon} size={14} />
                <InlineName
                  fit
                  allowEmpty
                  className="code-tabs__field"
                  value={tab.name}
                  aria-label={t("codeSessions.tabs.nameLabel")}
                  onSave={(title) => rename(tab, title)}
                  onDone={() => {
                    refocusTab.current = tab.key;
                    setNaming(null);
                  }}
                />
              </span>
            );
          const button = (
            <button
              ref={(el) => {
                if (!el) {
                  tabRefs.current.delete(tab.key);
                  return;
                }
                tabRefs.current.set(tab.key, el);
                if (refocusTab.current === tab.key) {
                  refocusTab.current = null;
                  // Back from its name field: the keys come back to the tab, unless a click took them elsewhere.
                  if (!document.activeElement || document.activeElement === document.body) el.focus();
                }
              }}
              type="button"
              role="tab"
              className={tab.closable ? "code-tabs__open" : "code-tabs__tab"}
              data-tab={tab.closable ? undefined : tab.key}
              data-work={tab.work ?? undefined}
              aria-selected={selected}
              aria-keyshortcuts={tab.closable ? "Delete" : undefined}
              tabIndex={selected ? 0 : -1}
              title={tab.title}
              onClick={() => tabs.show(tab.key)}
              onDoubleClick={tab.rootId ? () => setNaming(tab.key) : undefined}
              onKeyDown={(e) => onTabKey(e, tab, index)}
              onContextMenu={contextMenuHandler(() => menuOf(tab))}
            >
              <Icon name={tab.icon} size={14} />
              <span className="code-tabs__name">{tab.name}</span>
              {tab.work === "working" && <PixelSpinner size={14} label={t("codeSessions.tabs.working")} />}
              {tab.work === "waiting" && (
                <>
                  <WaitMark />
                  <span className="ac-visually-hidden">{t("codeSessions.state.waiting")}</span>
                </>
              )}
              {tab.dirty && <span className="code-tabs__dot" role="img" aria-label={t("codeSessions.files.unsaved")} />}
            </button>
          );
          if (!tab.closable) return <Fragment key={tab.key}>{button}</Fragment>;
          return (
            <span key={tab.key} className="code-tabs__tab" data-tab={tab.key} data-selected={selected || undefined}>
              {button}
              {/* Out of the Tab order and of the tab list's reading: Delete and the tab's menu close it from the
                  keys. */}
              <CloseButton
                className="code-tabs__x"
                label={t("codeSessions.tabs.close", { name: tab.name })}
                tabIndex={-1}
                aria-hidden="true"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  close(tab, { x: r.left, y: r.bottom });
                }}
              />
            </span>
          );
        })}
      </div>
      <div className="code-tabs__end" data-overflow={more.length > 0 || undefined}>
        {more.length > 0 && (
          <Menu
            align="end"
            label={t("codeSessions.tabs.moreLabel")}
            trigger={
              <Button size="sm" variant="ghost" title={t("codeSessions.tabs.moreLabel")}>
                <span>{t("codeSessions.tabs.more")}</span>
                <Icon name="chevronDown" size={14} />
              </Button>
            }
          >
            {more.map((tab) => (
              <MenuItem
                key={tab.key}
                icon={tab.icon}
                hint={hintOf(tab)}
                onSelect={() => {
                  tabs.show(tab.key);
                  bring(tab.key);
                }}
              >
                {tab.name}
              </MenuItem>
            ))}
          </Menu>
        )}
        <NewTabMenu
          session={session}
          tabs={tabs}
          listed={listed}
          onNewConversation={onNewConversation}
          closed={closedTalks}
          onReopen={(c) =>
            talk.reopen.mutate(c.rootId, {
              onSuccess: () => tabs.show(conversationKey(c.rootId)),
              onError: (error) => toast.show(errorText(t, error), "error"),
            })
          }
        />
      </div>
    </div>
  );
}

/**
 * "+": another conversation (ADR 0215 §16) and a terminal (§4). The terminal counts against the session's cap, read
 * from its computer each time the menu opens: at the cap the entry is off and the open terminals are listed to close
 * one (whoever opened it, who opened the session, or an admin); at the computer's own cap it says so. An older
 * computer counts nothing: a plain "Terminal", whose refusal its pane says.
 */
function NewTabMenu({
  session,
  tabs,
  listed,
  onNewConversation,
  closed,
  onReopen,
}: {
  session: CodeSession;
  tabs: CodeSessionTabs;
  listed: CodeTerminals | undefined;
  onNewConversation?: () => void;
  /** Its closed conversations, the newest first: each opens again here, for everyone. */
  closed: CodeConversation[];
  onReopen: (c: CodeConversation) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const [opened, setOpened] = useState(false);
  useCodeTerminals(org.id, session.id, opened);
  const end = useEndCodeTerminal(org.id, session.id);
  const ready = session.worktree.state === "ready";
  const counted = listed?.supported ? listed : null;
  const sessionFull = counted !== null && counted.open >= counted.max;
  const computerFull = counted !== null && !sessionFull && counted.computer.open >= counted.computer.max;
  const closesAny = session.createdBy === me.user.id || can(org, "administrator");
  // This person's own shell in the overview's Terminal section: its line in the list says where it is.
  const overviewKeep = overviewTerminalKeep(session.id);
  const nameOf = (terminal: CodeTerminal) => {
    const name = t("codeSessions.tabs.terminalN", { n: terminal.n });
    return terminal.mine && terminal.keep === overviewKeep ? t("codeSessions.tabs.inOverview", { name }) : name;
  };
  const endOne = (terminal: CodeTerminal) =>
    end.mutate(terminal.id, {
      onSuccess: () => {
        if (!terminal.mine || !terminal.keep) return;
        // Its tab here closes with it; the overview's shell folds away.
        const tab = tabs.open.find((k) => isTerminalTab(k) && terminalTabKeep(k) === terminal.keep);
        if (tab) tabs.close(tab);
        else if (terminal.keep === overviewKeep) tabs.setTerminalOpen(false);
      },
      onError: (error) => toast.show(errorText(t, error), "error"),
    });
  const label = t("codeSessions.tabs.add");
  return (
    <Menu
      align="end"
      label={label}
      onClosed={() => setOpened(false)}
      trigger={
        <Button
          size="sm"
          variant="ghost"
          icon="plus"
          iconOnly
          aria-label={label}
          title={label}
          // Only the presses and keys that open the menu read the terminals, as "+ Screen" reads the devices.
          onPointerDown={(e) => {
            if (e.button === 0 && !e.ctrlKey) setOpened(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") setOpened(true);
          }}
        />
      }
    >
      {onNewConversation && (
        <MenuItem
          icon="message"
          description={t("codeSessions.tabs.newConversationHint")}
          disabled={!ready}
          onSelect={onNewConversation}
        >
          {t("codeSessions.tabs.newConversation")}
        </MenuItem>
      )}
      <MenuItem icon="codeBlock" disabled={!ready || sessionFull || computerFull} onSelect={tabs.openTerminal}>
        {counted
          ? t("codeSessions.tabs.terminalCount", { open: counted.open, max: counted.max })
          : t("codeTerminal.label")}
      </MenuItem>
      {sessionFull && (
        <>
          <MenuNote>{t("codeSessions.tabs.terminalsFull", { max: counted.max })}</MenuNote>
          {counted.terminals.map((terminal) => {
            const who = terminal.mine
              ? t("codeSessions.terminals.yours")
              : terminal.by
                ? t("codeSessions.terminals.by", { name: terminal.by.name })
                : t("codeSessions.terminals.someone");
            return (
              <MenuItem
                key={terminal.id}
                icon="close"
                disabled={!(terminal.mine || closesAny) || (end.isPending && end.variables === terminal.id)}
                description={terminal.watched ? `${who} · ${t("codeSessions.terminals.watched")}` : who}
                onSelect={() => endOne(terminal)}
              >
                {t("codeSessions.tabs.close", { name: nameOf(terminal) })}
              </MenuItem>
            );
          })}
        </>
      )}
      {computerFull && <MenuNote>{t("codeSessions.tabs.computerFull", { max: counted.computer.max })}</MenuNote>}
      {closed.length > 0 && (
        <>
          <MenuSeparator />
          <MenuHeading>{t("codeSessions.tabs.closedTalks")}</MenuHeading>
          {closed.map((c) => (
            <MenuItem key={c.rootId} icon="message" onSelect={() => onReopen(c)}>
              {conversationName(t, c)}
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}
