import {
  type CodeSession,
  type CodeSessionOrigin,
  keys,
  useApi,
  useChannelMembers,
  useCloseCodeSession,
  useCodeSession,
  useNewCodeConversation,
  useRetryCodeSession,
  useThreadInfo,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { can } from "@agenteschat/client/lib/permissions";
import { planMeterText, usageShown } from "@agenteschat/client/lib/plan-usage";
import {
  AvatarStack,
  Button,
  CloseButton,
  Dialog,
  DialogFooter,
  EventPill,
  EventPillMore,
  focusAtEnd,
  Icon,
  MenuItem,
  MoreMenu,
  mayTakeFocus,
  Notice,
  Popover,
  planLine,
  ResizeHandle,
  useMatchMedia,
} from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { ModelPickerButton } from "@/components/ai/ModelPicker";
import { AppStoreLink } from "@/components/app-store-context";
import { ScreenPanelContext } from "@/components/browser/screen-panel";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { usePageTitle } from "@/lib/page-title";
import { useToast } from "@/lib/toast";
import { ChannelPage, ChannelSkeleton } from "@/pages/ChannelPage";
import { CodeFileTab } from "./CodeFileTab";
import { GitDiff } from "./CodeGit";
import { CodeMediaTab } from "./CodeMediaTab";
import { CodeOverview } from "./CodePanel";
import { CodePlanCard } from "./CodePlan";
import { CodeDockSky } from "./CodeSky";
import {
  type CodeSessionTabs,
  captureTabId,
  isCaptureTab,
  isTerminalTab,
  OVERVIEW_TAB,
  STACKED,
  TALK_TAB,
  terminalTabKeep,
  useCodeLayout,
  useSessionPanel,
} from "./layout";
import { conversationKey, conversationName, isConversationKey, SessionTabs } from "./SessionTabs";
import { TerminalPane } from "./TerminalPane";

/**
 * One code session (ADR 0215): its conversations with its agent under the session's header (its name), each the
 * chat's own thread screen (tool rows, steering, stop, approvals), and the overview beside them. Under the header,
 * tabs: the conversations, each file opened from Files (an editor), each diff opened from Changes, each terminal and
 * each phone capture; the ones off screen stay as they are (what was typed, a shell's output), and a conversation off
 * screen reads nothing as read. The gutter between the columns drags (double click puts it back). The screens are the
 * overview's: the conversations' browser, desktop and phone cards are a line that brings one into view
 * (`SessionPanel`), and it does so as the agent starts using one. A narrow window has no room for two columns: there
 * the overview is a tab, which a line's click opens and an agent at work never does.
 */
export function CodeSessionView({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const session = useCodeSession(org.id, sessionId);
  // "Corrigir o login · Código · Acme".
  usePageTitle([session.data?.title, t("codeSessions.title")]);
  if (session.isPending) return <ChannelSkeleton thread panel />;
  if (!session.data)
    return (
      <div className="code-session code-session--missing">
        <p className="code-empty">{session.error ? errorText(t, session.error) : t("codeSessions.view.gone")}</p>
      </div>
    );
  // Each session has its own tabs, panes and guard: another one opened from the list starts them afresh.
  return <SessionPage key={session.data.id} session={session.data} />;
}

function SessionPage({ session: s }: { session: CodeSession }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const layout = useCodeLayout(s);
  const tabs = layout.tabs;

  // The session panel (ADR 0215 §18): one object for the page's life, so a line that brings a screen into view once
  // per run never does it again on a new render.
  const panel = useSessionPanel(layout);

  // Leaving with a file not saved asks first (a reload or closing the window: the browser's own question). Opening a
  // thread or an agent's page changes only the search, which asks nothing. Closing the session lets it go.
  const dirty = tabs.dirty.size;
  const unsaved = useRef(false);
  const leaving = useRef(false);
  unsaved.current = dirty > 0;
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => !leaving.current && unsaved.current && current.pathname !== next.pathname,
    enableBeforeUnload: () => !leaving.current && unsaved.current,
    withResolver: true,
  });

  // Its conversations (ADR 0215 §16): the main one, then the others by number.
  const others = (s.conversations ?? []).filter((c) => c.n > 1 && !c.closed).sort((a, b) => a.n - b.n);
  const conversations = [
    { key: TALK_TAB, rootId: s.rootId, n: 1 },
    ...others.map((c) => ({ key: conversationKey(c.rootId), rootId: c.rootId, n: c.n })),
  ];
  const stacked = useMatchMedia(STACKED);
  const shown =
    conversations.some((c) => c.key === tabs.active) ||
    tabs.open.includes(tabs.active) ||
    (stacked && tabs.active === OVERVIEW_TAB)
      ? tabs.active
      : TALK_TAB;
  // A conversation's pane mounts the first time it is shown, then stays, hidden, with what was typed in it.
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([TALK_TAB]));
  if (isConversationKey(shown) && !visited.has(shown)) setVisited(new Set([...visited, shown]));

  // "+ Conversation": its tab opens, and its box takes the cursor once its pane has one (its thread is read first).
  const created = useNewCodeConversation(org.id, s.id);
  const [focusOn, setFocusOn] = useState<string | null>(null);
  const newConversation = () =>
    created.mutate(undefined, {
      onSuccess: ({ rootId }) => {
        tabs.show(conversationKey(rootId));
        setFocusOn(conversationKey(rootId));
      },
      onError: (error) => toast.show(errorText(t, error), "error"),
    });
  const talkPane = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusOn) return;
    let frame = 0;
    const until = Date.now() + 5000;
    const look = () => {
      const box = talkPane.current?.querySelector<HTMLTextAreaElement>(
        `[data-conversation="${focusOn}"] .ac-composer textarea`,
      );
      if (box && !box.disabled) {
        if (mayTakeFocus()) focusAtEnd(box);
        setFocusOn(null);
      } else if (Date.now() < until) frame = requestAnimationFrame(look);
      else setFocusOn(null);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [focusOn]);

  return (
    <div className="code-session" style={{ "--code-talk": `${layout.talk.size}px` } as CSSProperties}>
      <ScreenPanelContext.Provider value={panel}>
        <div className="code-panes" data-overview={shown === OVERVIEW_TAB || undefined}>
          <section className="code-pane code-pane--talk" ref={talkPane}>
            <CodeHeader
              session={s}
              dirty={dirty}
              onClosed={() => {
                leaving.current = true;
                tabs.forget();
              }}
            />
            <SessionTabs
              session={s}
              tabs={tabs}
              overview={stacked}
              onNewConversation={s.conversations ? newConversation : undefined}
            />
            {s.worktree.state === "failed" && <FailedBar session={s} />}
            {conversations
              .filter((c) => visited.has(c.key))
              .map((c) => (
                <div key={c.key} className="code-tabview" data-conversation={c.key} hidden={shown !== c.key}>
                  {/* The plan and where the session came from belong to its main conversation. */}
                  {c.key === TALK_TAB && <CodePlanCard session={s} />}
                  <CodeConversation session={s} rootId={c.rootId} n={c.n} away={shown !== c.key} />
                </div>
              ))}
            {tabs.open.map((key) => (
              <div key={key} className="code-tabview" hidden={shown !== key}>
                <TabBody session={s} tabs={tabs} tabKey={key} shown={shown === key} />
              </div>
            ))}
          </section>
          <ResizeHandle
            axis="x"
            variant="gutter"
            className="code-gutter"
            value={layout.talk.size}
            min={layout.talk.min}
            max={layout.talk.max}
            onResize={layout.talk.set}
            onCommit={layout.talk.commit}
            onReset={layout.talk.reset}
            label={t("codeSessions.view.resize")}
          />
          <CodeOverview session={s} layout={layout} />
        </div>
      </ScreenPanelContext.Provider>
      <Dialog
        open={blocker.status === "blocked"}
        onOpenChange={(o) => !o && blocker.reset?.()}
        title={t("codeSessions.leave.title")}
        description={t("codeSessions.leave.text", { count: dirty })}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => blocker.reset?.()}>{t("codeSessions.files.keepEditing")}</Button>
          <Button variant="danger" onClick={() => blocker.proceed?.()}>
            {t("codeSessions.files.discard")}
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}

/** What a tab after the conversations shows: a diff, a terminal, a phone's capture or a file's editor. */
function TabBody({
  session: s,
  tabs,
  tabKey: key,
  shown,
}: {
  session: CodeSession;
  tabs: CodeSessionTabs;
  tabKey: string;
  shown: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const diff = tabs.diffs.get(key);
  if (diff) return <GitDiff session={s} opened={diff} onOpenFile={tabs.openFile} />;
  if (isTerminalTab(key))
    return (
      <>
        <TerminalPane
          orgId={org.id}
          agentId={s.agentId}
          machineId={s.machineId}
          sessionId={s.id}
          focused={shown}
          keep={terminalTabKeep(key)}
        />
        {/* As under the conversation's composer: what the agent thinks with and its plan's limits, which are the
            ones its CLI typed here uses. */}
        <div className="code-termfoot">
          <AgentStatus session={s} />
        </div>
      </>
    );
  if (isCaptureTab(key)) {
    const media = tabs.media[captureTabId(key)];
    return media ? <CodeMediaTab media={media} /> : <p className="code-empty">{t("files.previewFailed")}</p>;
  }
  // A key of the page's own (a colon first) that lost what it showed: nothing, until it closes.
  if (key.startsWith(":")) return null;
  return (
    <CodeFileTab
      session={s}
      path={key}
      active={shown}
      asking={tabs.asking === key}
      onDirty={(on) => tabs.setDirty(key, on)}
      onClose={() => tabs.close(key, true)}
      onStay={() => tabs.stay()}
    />
  );
}

/**
 * One of the session's conversations (ADR 0215 §16): the thread at its root, as the chat draws a task's conversation
 * (no header of its own). Off screen (`away`) it marks nothing read and keeps its notices, so a reply there still
 * reaches the person.
 */
function CodeConversation({
  session,
  rootId,
  n,
  away,
}: {
  session: CodeSession;
  rootId: string;
  /** Its number: 1 for the main one. */
  n: number;
  away: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const info = useThreadInfo(org.id, rootId);
  const thread = info.data;
  if (!thread) return <ChannelSkeleton thread panel />;
  return (
    <ChannelPage
      channelId={thread.channelId}
      thread={thread}
      fallback={{
        id: thread.channelId,
        name: thread.channelName,
        topic: "",
        visibility: "private",
        isMember: true,
        createdAt: thread.createdAt,
      }}
      chrome={{
        // The page's header is the session's own, above the conversation.
        header: () => null,
        composerLabel: t("codeSessions.view.composer"),
        composerNote: <ComposerNote session={session} n={n} />,
        composerSky: <CodeDockSky />,
        ...(n === 1 && session.from ? { top: <CodeOrigin from={session.from} /> } : {}),
        panel: true,
        openThread: false,
        task: true,
        away,
      }}
    />
  );
}

/**
 * Under a conversation's composer: its agent's status line or, while another conversation or a task changes the
 * worktree's files (ADR 0215 §15), that this one only reads until that is done.
 */
/** The conversation that changes the files now, by its name (its number when the session's read doesn't have it). */
const writerName = (t: TFunction, session: CodeSession, n: number) => {
  const c = session.conversations?.find((x) => x.n === n);
  return c ? conversationName(t, c) : t("codeSessions.tabs.conversationN", { n });
};

function ComposerNote({ session, n }: { session: CodeSession; n: number }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const writer = session.writer;
  if (!writer || (writer.kind === "conversation" && writer.n === n)) return <AgentStatus session={session} />;
  // The sentence names its agent: nothing until the directory knows it, as with the status line.
  const agent = dir.agentById.get(session.agentId)?.name;
  if (!agent) return null;
  // Plain words, where the composer's other hints start (the status line sits 8 in, under the composer's buttons).
  return (
    <>
      {writer.kind === "task"
        ? t("codeSessions.writer.task", { title: writer.title, agent })
        : writer.n === 1
          ? t("codeSessions.writer.main", { agent })
          : t("codeSessions.writer.other", { name: writerName(t, session, writer.n), agent })}
    </>
  );
}

/**
 * Where the session came from (a suggestion in a conversation, ADR 0215 §11): one line at its top, with the way back
 * to that message. Only for whoever can open that conversation (the server leaves it out for anyone else).
 */
function CodeOrigin({ from }: { from: CodeSessionOrigin }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  return (
    <EventPill
      className="cn-pill"
      mark={<Icon name="message" size={14} />}
      actions={
        <EventPillMore
          open={false}
          onClick={() =>
            void navigate({
              href: messagePath(org.id, { id: from.messageId, channelId: from.channelId, threadId: from.threadId }),
            })
          }
        >
          {t("codeSessions.from.see")}
        </EventPillMore>
      }
    >
      {from.kind === "dm"
        ? t("codeSessions.from.dm", agentGrammar(from.name))
        : t("codeSessions.from.channel", { name: from.name })}
    </EventPill>
  );
}

/**
 * Under the session's composer, as a coding CLI's status line: what its agent thinks with (changed in place, with the
 * DM's own picker) and how much of its plan's limits it has used.
 */
function AgentStatus({ session }: { session: CodeSession }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(session.agentId);
  if (!agent) return null;
  const plan = usageShown(agent.brain, 0).plan;
  const meter = plan ? planLine(plan.usage, planMeterText(t, i18n.language)) : null;
  return (
    <span className="code-status">
      <ModelPickerButton
        agent={agent}
        size="status"
        after={
          meter?.line ? (
            <span
              className="code-status__limit"
              data-level={meter.level}
              title={[meter.title, meter.alert].filter(Boolean).join(" · ")}
            >
              {meter.line}
            </span>
          ) : null
        }
      />
    </span>
  );
}

/**
 * Who is in the session, as faces beside the git button (its agent first, then who opened it): a list where whoever
 * opened it, or an admin, takes someone out, and anyone else leaves. Bringing someone in is an @ in the conversation.
 */
function SessionPeople({ session }: { session: CodeSession }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const actors = useActors();
  const members = useChannelMembers(org.id, session.channelId);
  const [open, setOpen] = useState(false);
  // Whoever an @ brought in joins as the conversation moves: read again when it does, and when the list opens.
  const refetch = members.refetch;
  useEffect(() => {
    if (session.lastAt) void refetch();
  }, [session.lastAt, refetch]);
  const rank = (m: { type: string; id: string }) =>
    m.type === "agent" && m.id === session.agentId ? 0 : m.id === session.createdBy ? 1 : 2;
  const people = [...(members.data ?? [])]
    .filter((m) => m.type === "agent" || m.type === "person")
    .map((m) => ({ type: m.type as "agent" | "person", id: m.id }))
    .sort((a, b) => rank(a) - rank(b));
  const manages = session.createdBy === me.user.id || can(org, "manage_channels");
  const remove = useMutation({
    mutationFn: (m: { type: "agent" | "person"; id: string }) =>
      api.chat.removeMember(org.id, session.channelId, m.type === "agent" ? { agentId: m.id } : { userId: m.id }),
    onSuccess: (_, m) => {
      void qc.invalidateQueries({ queryKey: keys.channelMembers(org.id, session.channelId) });
      void qc.invalidateQueries({ queryKey: keys.roster(org.id, session.channelId) });
      // Out of it myself: the session isn't mine to see any more.
      if (m.type === "person" && m.id === me.user.id) {
        setOpen(false);
        void navigate({ to: "/org/$orgId/code", params: { orgId: org.id } });
      }
    },
    onError: (error) => toast.show(errorText(t, error), "error"),
  });
  if (people.length === 0) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) void refetch();
      }}
      side="bottom"
      align="end"
      label={t("codeSessions.who.label")}
      className="code-whopop"
      trigger={
        <button type="button" className="code-who" aria-label={t("codeSessions.who.open", { count: people.length })}>
          <AvatarStack>{people.slice(0, 3).map((p) => actors.avatar(p, "sm"))}</AvatarStack>
          {people.length > 3 && <span className="code-who__n tabular">+{people.length - 3}</span>}
        </button>
      }
    >
      <p className="ac-popover__title">{t("codeSessions.who.label")}</p>
      {people.map((p) => {
        const core = rank(p) < 2;
        const self = p.type === "person" && p.id === me.user.id;
        const name = actors.name(p);
        return (
          <div key={`${p.type}:${p.id}`} className="ac-popover__row code-whopop__row">
            {actors.avatar(p, "sm")}
            <span className="code-whopop__name">{name}</span>
            {core ? (
              <span className="ac-popover__row-status">
                {rank(p) === 0 ? t("codeSessions.who.agent") : t("codeSessions.who.opener")}
              </span>
            ) : self ? (
              <Button
                size="sm"
                variant="ghost"
                className="code-whopop__act"
                loading={remove.isPending && remove.variables?.id === p.id}
                onClick={() => remove.mutate(p)}
              >
                {t("codeSessions.who.leave")}
              </Button>
            ) : (
              manages && (
                <CloseButton
                  label={t("codeSessions.who.remove", { name })}
                  className="code-whopop__act"
                  loading={remove.isPending && remove.variables?.id === p.id}
                  onClick={() => remove.mutate(p)}
                />
              )
            )}
          </div>
        );
      })}
      <p className="code-whopop__note">{t("codeSessions.who.invite")}</p>
    </Popover>
  );
}

/**
 * The session's header: its name, who is in it and its menu. Its state is the list's and the line over the composer's,
 * its branch the overview's: said once each, not here again. Closing it with files not saved asks first (ADR 0215
 * §17), and its hint says whether the computer keeps what wasn't committed.
 */
function CodeHeader({
  session,
  dirty,
  onClosed,
}: {
  session: CodeSession;
  /** Open files with changes not saved. */
  dirty: number;
  /** It closed: the page lets the person go, and forgets the session's tabs. */
  onClosed: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const toast = useToast();
  const close = useCloseCodeSession(org.id);
  const [asking, setAsking] = useState(false);
  const closeNow = () =>
    close.mutate(session.id, {
      onSuccess: () => {
        onClosed();
        void navigate({ to: "/org/$orgId/code", params: { orgId: org.id } });
      },
      onError: (error) => {
        setAsking(false);
        toast.show(errorText(t, error), "error");
      },
    });
  return (
    <header className="code-head">
      <h1 className="code-head__t" title={session.title}>
        {session.title}
      </h1>
      <div className="code-head__r">
        <SessionPeople session={session} />
        <MoreMenu label={t("codeSessions.view.more")}>
          {session.pr?.url && (
            <MenuItem icon="external" onSelect={() => window.open(session.pr?.url ?? "", "_blank", "noopener")}>
              {t("codeSessions.view.openPr", { number: session.pr.number })}
            </MenuItem>
          )}
          <MenuItem
            icon="archive"
            danger
            description={t(session.savesOnClose ? "codeSessions.view.closeHintKeeps" : "codeSessions.view.closeHint")}
            onSelect={() => (dirty > 0 ? setAsking(true) : closeNow())}
          >
            {t("codeSessions.view.close")}
          </MenuItem>
        </MoreMenu>
      </div>
      <Dialog
        open={asking}
        onOpenChange={(o) => !o && !close.isPending && setAsking(false)}
        title={t("codeSessions.view.closeDirtyTitle")}
        description={t("codeSessions.view.closeDirty", { count: dirty })}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button disabled={close.isPending} onClick={() => setAsking(false)}>
            {t("codeSessions.files.keepEditing")}
          </Button>
          <Button variant="danger" loading={close.isPending} onClick={closeNow}>
            {t("codeSessions.view.close")}
          </Button>
        </DialogFooter>
      </Dialog>
    </header>
  );
}

/** The worktree couldn't be made: why, and "Try again". */
function FailedBar({ session }: { session: CodeSession }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const retry = useRetryCodeSession(org.id, session.id);
  const noAccess = session.worktree.errorCode === "github_access";
  return (
    <Notice
      tone="danger"
      icon="alert"
      className="code-failed"
      title={t("codeSessions.view.failed")}
      action={
        <span className="ac-acts">
          {noAccess && (
            <Button size="sm" asChild>
              <AppStoreLink>{t("mail.routine.openConnectors")}</AppStoreLink>
            </Button>
          )}
          <Button size="sm" loading={retry.isPending} onClick={() => retry.mutate()}>
            {t("codeSessions.view.retry")}
          </Button>
        </span>
      }
    >
      {noAccess ? t("codeSessions.view.githubAccess") : session.worktree.error}
    </Notice>
  );
}
