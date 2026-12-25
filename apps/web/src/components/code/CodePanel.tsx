import {
  type CodeSession,
  type PhoneDevice,
  useAddCodeSessionDevice,
  useCodeFiles,
  useCodeTerminals,
  useDesktopStatus,
  useMachines,
  useRemoveCodeSessionDevice,
} from "@agenteschat/client";
import { computerName } from "@agenteschat/client/lib/computer";
import { statusPill } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { can } from "@agenteschat/client/lib/permissions";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Icon,
  isApple,
  Menu,
  MenuHeading,
  MenuItem,
  MenuNote,
  MenuSeparator,
  MoreMenu,
  matchesNow,
  ResizeHandle,
  useMatchMedia,
} from "@agenteschat/ui";
import { type ReactNode, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import type { ConnectStart } from "@/components/devices/ConnectDialog";
import { useDevices } from "@/components/devices/queries";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lazyDialog } from "@/lib/lazy-dialog";
import { useToast } from "@/lib/toast";
import { CommandsPane, useCommandsLine } from "./CodeCommands";
import { FilesPane } from "./CodeFiles";
import { type GitOpened, GitPane, NotReady } from "./CodeGit";
import { ComputerScreenBody, PhoneScreenBody } from "./CodeScreen";
import { CodeSection, type SectionAction, type SectionDrag, type SectionSlots } from "./CodeSection";
import { CodeHorizon } from "./CodeSky";
import {
  type CodeLayout,
  overviewTerminalKeep,
  phoneSectionKey,
  type Reveal,
  SECTION_HEAD,
  type Section,
  type SectionKey,
  STACKED,
  sectionPhoneId,
} from "./layout";
import { useCodeKey } from "./shortcuts";
import {
  changesSummary,
  commandsSummary,
  computerSummary,
  filesSummary,
  phoneSummary,
  type Summary,
  terminalSummary,
} from "./summaries";
import { endKeptTerminal, TerminalPane } from "./TerminalPane";
import "./code-overview.css";

const ConnectDialog = lazyDialog(() => import("@/components/devices/ConnectDialog").then((m) => m.ConnectDialog));

/**
 * Under these widths the overview gives way: "+ Screen" keeps only its icon and an open section drops its line; then a
 * screen's buttons keep only theirs, so its title stays whole; then a folded section's line keeps only its state word.
 */
const ROW_NARROW = 440;
const ROW_COMPACT = 420;
const ROW_TIGHT = 350;

/** The panel's width, read as it changes (a drag of its gutter, the window). */
function useWidth(el: HTMLElement | null) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [el]);
  return width;
}

/** A section's element in the stack, by its key. */
function sectionIn(stack: HTMLElement | null, key: SectionKey): HTMLElement | null {
  if (!stack) return null;
  for (const el of stack.children) if (el instanceof HTMLElement && el.dataset.section === key) return el;
  return null;
}

/** Each section's height on the screen (px), by its key, as it changes: where the line between two open ones starts. */
function useHeights(stack: HTMLElement | null) {
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({});
  useLayoutEffect(() => {
    if (!stack || typeof ResizeObserver === "undefined") return;
    const read = () => {
      const next: Record<string, number> = {};
      for (const el of stack.children)
        if (el instanceof HTMLElement && el.dataset.section)
          next[el.dataset.section] = Math.round(el.getBoundingClientRect().height);
      setHeights((was) => {
        const keys = Object.keys(next);
        return keys.length === Object.keys(was).length && keys.every((k) => was[k] === next[k]) ? was : next;
      });
    };
    const sizes = new ResizeObserver(read);
    const watch = () => {
      sizes.disconnect();
      for (const el of stack.children) sizes.observe(el);
      read();
    };
    watch();
    // A section that comes, goes or moves (a phone, a new order) is watched from then on.
    const children = typeof MutationObserver === "undefined" ? null : new MutationObserver(watch);
    children?.observe(stack, { childList: true });
    return () => {
      sizes.disconnect();
      children?.disconnect();
    };
  }, [stack]);
  return heights;
}

/**
 * The session's side panel (ADR 0215 §4): its overview, a stack of sections one under another, with no tabs to pick
 * from. Its changes (the agents' sky rising at their foot, the session's agent standing on it), the session's computer
 * and each of its phones live (§18), its files and its terminal. Each folds to one line, moves (its header dragged, its
 * ⋯, Alt+↑ and Alt+↓) and shares the height with the open one above it (the line between them drags). How this person
 * arranged it is theirs in the workspace (`useCodeLayout`); "+ Screen" shows one of their phones in the session, for
 * everyone in it. A screen streams only while open and in view. ⌘J opens the terminal with the cursor in it; ⌘P finds
 * a file.
 */
export function CodeOverview({
  session,
  layout,
  openFile,
  openDiff,
  shownFile,
}: {
  session: CodeSession;
  layout: CodeLayout;
  /** Opens a file in a tab beside the conversation (the session's tabs' own, by default). */
  openFile?: (path: string) => void;
  /** Opens a diff (a change, a commit, the whole branch) in a tab beside the conversation. */
  openDiff?: (opened: GitOpened) => void;
  /** The tab on screen there: a file's path marks its row in the tree. */
  shownFile?: string;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(session.agentId) ?? null;
  const { sections, tabs } = layout;
  const onFile = openFile ?? tabs.openFile;
  const onDiff = openDiff ?? tabs.openDiff;
  const shown = shownFile ?? tabs.active;

  const [pane, setPane] = useState<HTMLElement | null>(null);
  const width = useWidth(pane);
  const narrow = width > 0 && width < ROW_NARROW;
  const compact = width > 0 && width < ROW_COMPACT;
  const tight = width > 0 && width < ROW_TIGHT;
  // One column: each open section takes a set share of the window and none drags.
  const stacked = useMatchMedia(STACKED);
  const [stack, setStack] = useState<HTMLDivElement | null>(null);
  const heights = useHeights(stack);

  // The session's phones by their names, platforms and states: this person's devices list, read while "+ Screen" is
  // open or a phone is in the session.
  const [menuOpen, setMenuOpen] = useState(false);
  const devices = useDevices(org.id, 15_000, menuOpen || sections.some((s) => s.kind === "phone"));
  const phones = useMemo(() => {
    const byId = new Map<string, { phone: PhoneDevice; host: string }>();
    for (const computer of devices.data?.devices ?? [])
      for (const phone of computer.phones) byId.set(phone.id, { phone, host: computer.name });
    return byId;
  }, [devices.data]);
  const phoneOf = (s: Section) => {
    const id = sectionPhoneId(s.key);
    return id ? (phones.get(id) ?? null) : null;
  };
  // Never read: why, in place of "no phone" (a list read before stays, a later read failing or not).
  const devicesFailed = devices.data ? null : devices.error;
  const add = useAddCodeSessionDevice(org.id, session.id);
  const remove = useRemoveCodeSessionDevice(org.id, session.id);

  // The session's computer, and the one its agent is on now (as the computer's own facts read it): when both are known
  // and differ, the session's screen isn't the agent's now.
  const machines = useMachines(org.id);
  const home = machines.data?.find((m) => m.id === session.machineId) ?? null;
  const now = machines.data?.find((m) => m.agents.some((a) => a.id === session.agentId)) ?? null;
  const elsewhere = Boolean(session.machineId && now && now.id !== session.machineId);
  const computer = computerName(t, org.name, home, isPersonal(org));
  // Folded, the computer's line reads its state from the stage's own query, asked now and then.
  const computerFolded = sections.some((s) => s.kind === "computer" && !s.expanded);
  const desktop = useDesktopStatus(org.id, session.agentId, { enabled: computerFolded, poll: 15_000 }).data;
  const controllerId = desktop?.controllerUserId ?? null;
  const controllerName = controllerId ? dir.memberById.get(controllerId)?.name : undefined;

  // What folded Files says, from what this page read already: nothing is asked for it.
  const fileCount = useCodeFiles(org.id, session.id, false).data?.paths.length;
  // Folded with its shell running, the Terminal says its number: the computer's, asked of it once then.
  const drawerKeep = overviewTerminalKeep(session.id);
  const shellFolded = tabs.terminalOpen && sections.some((s) => s.kind === "terminal" && !s.expanded);
  const terminals = useCodeTerminals(org.id, session.id, shellFolded).data?.terminals;
  const terminalN = terminals?.find((x) => x.mine && x.keep === drawerKeep)?.n;
  const terminalName = terminalN ? t("codeSessions.tabs.terminalN", { n: terminalN }) : null;
  // The command running now, and how many ran: the Commands header's line, open or folded.
  const commands = useCommandsLine(session, org.id);

  const titleOf = (s: Section): string => {
    switch (s.kind) {
      case "changes":
        return t("codeSessions.section.changes");
      case "computer":
        return agent ? t("codeSessions.screen.computer", agentGrammar(agent.name)) : computer;
      case "phone":
        return phoneOf(s)?.phone.name ?? t("codeSessions.section.phone");
      case "commands":
        return t("codeSessions.commands.title");
      case "files":
        return t("codeSessions.files.label");
      case "terminal":
        return t("codeTerminal.label");
    }
  };
  // Its line in the header: folded, always; open, unless the panel is narrow (an open computer has its live line).
  const summaryOf = (s: Section): Summary | null => {
    if (s.expanded && narrow) return null;
    const room = { tight };
    switch (s.kind) {
      case "changes":
        return changesSummary(t, session, room);
      case "computer":
        return computerSummary(
          t,
          {
            status: desktop,
            working: session.work === "working",
            agentName: agent?.name ?? "",
            controller: controllerName ? firstName(controllerName) : null,
            elsewhere,
          },
          room,
        );
      case "phone": {
        const found = phoneOf(s);
        return found ? phoneSummary(t, found.phone, found.host, room) : null;
      }
      case "commands":
        return commandsSummary(t, commands, room);
      case "files":
        return filesSummary(t, fileCount, i18n.language);
      case "terminal":
        return terminalSummary(t, { open: tabs.terminalOpen, name: terminalName }, room);
    }
  };

  // A move said where it landed, politely (the same words twice are said again).
  const [said, setSaid] = useState({ text: "", n: 0 });
  const moved = (s: Section, at: { n: number; total: number } | null) => {
    if (!at) return;
    const text = t("codeSessions.section.moved", { name: titleOf(s), n: at.n, total: at.total });
    setSaid((was) => ({ text, n: was.n + 1 }));
  };

  const addPhone = (phoneId: string) =>
    add.mutate(phoneId, {
      onSuccess: () => {
        // Whoever adds a phone sees it: open for them from now on, and in view now.
        layout.setExpanded(phoneSectionKey(phoneId), true);
        layout.reveal(phoneSectionKey(phoneId));
      },
      onError: (error) => toast.show(errorText(t, error), "error"),
    });
  const removePhone = (phoneId: string) =>
    remove.mutate(phoneId, { onError: (error) => toast.show(errorText(t, error), "error") });
  // None to add: where phones are connected.
  const [connecting, setConnecting] = useState<ConnectStart | null>(null);
  // Its shell ends now, and the Terminal folds away until it is opened again here.
  const closeTerminal = () => {
    endKeptTerminal(drawerKeep);
    tabs.setTerminalOpen(false);
  };

  const actionsOf = (s: Section, i: number): SectionAction[] => {
    const list: SectionAction[] = [
      {
        kind: "item",
        id: "up",
        label: t("codeSessions.section.moveUp"),
        disabled: i === 0,
        run: () => moved(s, layout.moveBy(s.key, -1)),
      },
      {
        kind: "item",
        id: "down",
        label: t("codeSessions.section.moveDown"),
        disabled: i === sections.length - 1,
        run: () => moved(s, layout.moveBy(s.key, 1)),
      },
      { kind: "separator" },
      {
        kind: "item",
        id: "fold",
        label: s.expanded ? t("codeSessions.section.collapse") : t("codeSessions.section.expand"),
        run: () => layout.setExpanded(s.key, !s.expanded),
      },
    ];
    const phoneId = sectionPhoneId(s.key);
    if (phoneId)
      list.push({
        kind: "item",
        id: "remove",
        label: t("codeSessions.section.removePhone"),
        run: () => removePhone(phoneId),
      });
    if (s.kind === "terminal" && tabs.terminalOpen)
      list.push({
        kind: "item",
        id: "close",
        label: t("codeSessions.tabs.close", { name: terminalName ?? titleOf(s) }),
        run: closeTerminal,
      });
    return list;
  };

  // A header being dragged: which, and the section it would land before (null: the end). Escape gives it up.
  const [drag, setDrag] = useState<{ key: SectionKey; before: SectionKey | null } | null>(null);
  const dragging = useRef(drag);
  dragging.current = drag;
  const slotAt = (y: number, key: SectionKey): SectionKey | null => {
    for (const el of stack?.children ?? []) {
      if (!(el instanceof HTMLElement) || !el.dataset.section || el.dataset.section === key) continue;
      const head = el.querySelector(":scope > .code-sec__head") ?? el;
      const r = head.getBoundingClientRect();
      // Before the first header whose middle is below the pointer.
      if (y < r.top + r.height / 2) return el.dataset.section as SectionKey;
    }
    return null;
  };
  const onDrag = (key: SectionKey) => (d: SectionDrag) => {
    if ("y" in d) {
      const before = slotAt(d.y, key);
      setDrag((was) => (was?.key === key && was.before === before ? was : { key, before }));
      return;
    }
    const was = dragging.current;
    setDrag(null);
    if (!d.drop || was?.key !== key) return;
    const s = sections.find((x) => x.key === key);
    if (s) moved(s, layout.move(key, was.before));
  };
  // The drop line, where the section would land and only where that moves it.
  const from = drag ? sections.findIndex((s) => s.key === drag.key) : -1;
  const still = drag !== null && drag.before === (sections[from + 1]?.key ?? null);
  const dropOn = drag && !still ? drag.before : undefined;

  // The line between two open neighbours shares their height; the pair's sum, read when a drag or a key starts, stays.
  const pair = useRef(0);
  const handleFor = (upper: Section, lower: Section): ReactNode => {
    if (stacked || !upper.expanded || !lower.expanded) return undefined;
    const top = heights[upper.key] ?? 0;
    const min = SECTION_HEAD + upper.min;
    const max = Math.max(min, top + (heights[lower.key] ?? 0) - (SECTION_HEAD + lower.min));
    const share = (px: number) => px / (pair.current || top + (heights[lower.key] ?? 0) || 1);
    return (
      <ResizeHandle
        axis="y"
        variant="edge"
        className="code-sec__resize"
        value={Math.min(max, Math.max(min, top))}
        min={min}
        max={max}
        measure={() => {
          const size = (k: SectionKey) => sectionIn(stack, k)?.getBoundingClientRect().height ?? 0;
          const upperSize = size(upper.key);
          pair.current = upperSize + size(lower.key);
          return upperSize;
        }}
        onResize={(px) => layout.resizePair(upper.key, lower.key, share(px))}
        onCommit={(px) => layout.resizePair(upper.key, lower.key, share(px), true)}
        onReset={() => layout.resetPair(upper.key, lower.key)}
        label={t("codeSessions.section.height", { name: titleOf(upper) })}
      />
    );
  };

  // ⌘J: the terminal, opened (its shell starts in this session) and in view, with the cursor in it. On a Mac, with the
  // cursor in it already, it folds away (its shell keeps running); elsewhere Ctrl+J stays the shell's.
  const [focusKey, setFocusKey] = useState(0);
  useCodeKey("terminal", () => {
    const term = sections.find((s) => s.kind === "terminal");
    if (!term) return;
    if (term.expanded && isApple()) {
      const el = sectionIn(stack, term.key);
      if (el?.querySelector(".code-sec__body")?.contains(document.activeElement)) {
        layout.setExpanded(term.key, false);
        requestAnimationFrame(() => el.querySelector<HTMLElement>(".code-sec__toggle")?.focus());
        return;
      }
    }
    if (!term.expanded) layout.setExpanded(term.key, true);
    layout.reveal(term.key);
    setFocusKey((n) => n + 1);
  });
  // ⌘P with Files folded: it opens for this page, and its search takes the key that opened it (`takeCodeKey`).
  useCodeKey("files", () => {
    const section = sections.find((s) => s.kind === "files");
    if (section && !section.expanded) layout.reveal(section.key);
  });

  // The section the page asked for (the agent turning to a screen, a key) comes into view, once it is there: a phone
  // the session doesn't show yet, as soon as it does.
  const revealed = layout.revealed;
  const present = revealed !== null && sections.some((s) => s.key === revealed.key);
  const answered = useRef<Reveal | null>(null);
  useEffect(() => {
    if (!revealed || !present || answered.current === revealed) return;
    const el = sectionIn(stack, revealed.key);
    if (!el) return;
    answered.current = revealed;
    const reduced = matchesNow("(prefers-reduced-motion: reduce)");
    el.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [revealed, present, stack]);

  const bodyOf = (s: Section, { sub, acts, altId }: SectionSlots): ReactNode => {
    switch (s.kind) {
      case "changes":
        return (
          <>
            <GitPane session={session} onOpen={onDiff} acts={acts} />
            {/* The agents' sky rises from the section's foot, with the session's agent on it (where there's room). */}
            {agent && (
              <>
                <div className="code-hz" aria-hidden="true">
                  <CodeHorizon />
                </div>
                <div className="code-hz__row">
                  <AgentAvatar
                    agentId={agent.id}
                    name={agent.name}
                    size="lg"
                    framed={false}
                    state={session.work === "working" ? "writing" : undefined}
                  />
                  <span className="code-hz__w">
                    <b>{agent.name}</b> {t(`codeSessions.panel.agent_${session.work}`)}
                  </span>
                </div>
              </>
            )}
          </>
        );
      case "computer":
        return agent ? (
          <ComputerScreenBody
            agent={agent}
            root={stack}
            sub={sub}
            acts={acts}
            altId={altId}
            elsewhere={elsewhere}
            computer={computer}
          />
        ) : null;
      case "phone":
        return s.device ? (
          <PhoneScreenBody
            device={s.device}
            found={phoneOf(s)}
            loading={devices.isPending}
            failed={devicesFailed}
            sessionId={session.id}
            root={stack}
            acts={acts}
            altId={altId}
          />
        ) : null;
      case "commands":
        return <CommandsPane session={session} orgId={org.id} agentName={agent?.name ?? ""} />;
      case "files":
        return <FilesPane session={session} onOpen={onFile} shown={shown} acts={acts} />;
      case "terminal":
        return session.worktree.state === "ready" ? (
          <TerminalPane
            orgId={org.id}
            agentId={session.agentId}
            machineId={session.machineId}
            sessionId={session.id}
            keep={drawerKeep}
            focusKey={focusKey}
          />
        ) : (
          <NotReady session={session} />
        );
    }
  };

  const inSession = new Set((session.devices ?? []).map((d) => d.phoneId));
  const usable = [...phones.values()].filter((p) => p.phone.mayUse);
  return (
    <section
      ref={setPane}
      className="code-pane code-ov"
      data-narrow={narrow || undefined}
      data-compact={compact || undefined}
      data-stacked={stacked || undefined}
      aria-label={t("codeSessions.overview.label")}
    >
      <div className="code-ov__head">
        <h2 className="code-ov__title">{t("codeSessions.overview.title")}</h2>
        <span className="code-ov__acts">
          <AddPhoneMenu
            narrow={narrow}
            phones={usable}
            loading={devices.isPending}
            failed={devicesFailed}
            inSession={inSession}
            onOpen={() => setMenuOpen(true)}
            onClosed={() => setMenuOpen(false)}
            onAdd={addPhone}
            onConnect={can(org, "pair_computers") ? () => setConnecting({ step: "choose" }) : undefined}
          />
          <MoreMenu label={t("codeSessions.overview.more")}>
            <MenuItem onSelect={layout.collapseAll}>{t("codeSessions.overview.collapseAll")}</MenuItem>
            <MenuItem onSelect={layout.expandAll}>{t("codeSessions.overview.expandAll")}</MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={layout.reset}>{t("codeSessions.overview.reset")}</MenuItem>
          </MoreMenu>
        </span>
      </div>
      <div
        ref={setStack}
        className="code-ov__stack"
        data-drop-end={(drag !== null && !still && drag.before === null) || undefined}
      >
        {sections.map((s, i) => {
          const above = sections[i - 1];
          return (
            <CodeSection
              key={s.key}
              section={s}
              title={titleOf(s)}
              summary={summaryOf(s)}
              live={s.kind === "computer" && s.expanded && agent !== null && !elsewhere}
              described={s.kind === "computer" ? agent !== null && !elsewhere : phoneOf(s) !== null}
              actions={actionsOf(s, i)}
              stayMounted={s.kind === "terminal" && tabs.terminalOpen}
              draggable={!stacked}
              dragging={drag?.key === s.key}
              dropBefore={dropOn === s.key}
              handle={above ? handleFor(above, s) : undefined}
              onToggle={() => layout.toggle(s.key)}
              onMove={(by) => moved(s, layout.moveBy(s.key, by))}
              onDrag={onDrag(s.key)}
            >
              {(slots) => bodyOf(s, slots)}
            </CodeSection>
          );
        })}
      </div>
      <p className="ac-visually-hidden" role="status">
        {said.text}
        {said.n % 2 ? "\u00a0" : ""}
      </p>
      {connecting && (
        <Suspense fallback={null}>
          <ConnectDialog start={connecting} onClose={() => setConnecting(null)} />
        </Suspense>
      )}
    </section>
  );
}

/**
 * "+ Screen": the phones this person may use, each with where it is and its state; picking one shows it in the session
 * for everyone in it (ADR 0215 §18). One already there says so. With none, how to connect one.
 */
function AddPhoneMenu({
  narrow,
  phones,
  loading,
  failed,
  inSession,
  onOpen,
  onClosed,
  onAdd,
  onConnect,
}: {
  narrow: boolean;
  phones: { phone: PhoneDevice; host: string }[];
  loading: boolean;
  /** Why the devices couldn't be read; null once they were. */
  failed: Error | null;
  inSession: ReadonlySet<string>;
  /** The menu is opening: the devices are read while it is open. */
  onOpen: () => void;
  onClosed: () => void;
  onAdd: (phoneId: string) => void;
  /** Absent for who may not connect one. */
  onConnect: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const label = t("codeSessions.overview.addScreenLabel");
  return (
    <Menu
      align="end"
      label={label}
      onClosed={onClosed}
      trigger={
        <Button
          size="sm"
          variant="ghost"
          icon="plus"
          iconOnly={narrow}
          aria-label={narrow ? label : undefined}
          title={label}
          // Only the presses and keys that open the menu read the devices: a right click or another key leaves no list
          // read on and on with nothing to close it.
          onPointerDown={(e) => {
            if (e.button === 0 && !e.ctrlKey) onOpen();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") onOpen();
          }}
        >
          {t("codeSessions.overview.addScreen")}
        </Button>
      }
    >
      <MenuHeading>{t("codeSessions.overview.phones")}</MenuHeading>
      {loading ? (
        <MenuNote>{t("common.loading")}</MenuNote>
      ) : failed ? (
        <MenuNote>{errorText(t, failed)}</MenuNote>
      ) : phones.length === 0 ? (
        <>
          <MenuNote>{t("codeSessions.overview.noPhones")}</MenuNote>
          {onConnect && (
            <MenuItem icon="plus" onSelect={onConnect}>
              {t("codeSessions.overview.connectPhone")}
            </MenuItem>
          )}
        </>
      ) : (
        <>
          {phones.map(({ phone, host }) => {
            const here = inSession.has(phone.id);
            return (
              <MenuItem
                key={phone.id}
                leading={<Icon name="phone" size={16} />}
                description={t("codeSessions.summary.phone", { host, status: statusPill(t, phone.status) })}
                disabled={here}
                hint={here ? t("codeSessions.overview.inSession") : undefined}
                onSelect={() => onAdd(phone.id)}
              >
                {phone.name}
              </MenuItem>
            );
          })}
          {/* What showing one means, beside the choice (ADR 0215 §18): everyone in the session watches it. */}
          <MenuNote>{t("codeSessions.overview.sharesNote")}</MenuNote>
        </>
      )}
    </Menu>
  );
}
