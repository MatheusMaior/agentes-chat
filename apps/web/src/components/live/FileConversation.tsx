import type { Agent, Artifact, TalkKind } from "@agenteschat/client";
import { keys, useFileUnread, useThreadMessages } from "@agenteschat/client";
import { mayAsk } from "@agenteschat/client/lib/audience";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { badgeCount } from "@agenteschat/client/lib/unread";
import { Button, CountBadge, CountChip, cx } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { type GripDock, PanelGrip } from "@/components/PanelGrip";
import { SidePanel } from "@/components/SidePanel";
import { useDirectory } from "@/hooks/useDirectory";
import { nearerEsc } from "@/hooks/useEscClose";
import { STORAGE_KEYS } from "@/lib/storage";
import { ChannelSkeleton } from "@/pages/ChannelPage";
import { ThreadPage } from "@/pages/ThreadPage";
import { useChannelEvents } from "@/realtime/context";
import "@/components/threads/threads.css";
import "@/pages/issues.css";

/*
 * A live file's own conversation (ADR 0199), the task's (ADR 0145) beside a file: "Conversa 4" in the page's header
 * opens it, the app's thread panel shows it, and the file's page keeps its width for it so it never covers the file.
 */

/** From this width the conversation is a column beside the file; under it, it opens over the page like a task's. */
export const LIVE_TALK_DOCKED = "(min-width: 1100px)";

/**
 * Whether the conversation is open. Closed when the file opens, so the file has the whole width, unless it is for the
 * person (`forMe`: they came from one of its messages, or it has a mention of them): then it opens by itself, and
 * stays open until closed, even once that mention is read.
 */
export function useFileTalkColumn(forMe: boolean) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  useEffect(() => {
    if (forMe) setChosen((c) => c ?? true);
  }, [forMe]);
  const open = chosen ?? forMe;
  const toggle = useCallback(() => setChosen(!open), [open]);
  const show = useCallback(() => setChosen(true), []);
  const close = useCallback(() => setChosen(false), []);
  return { open, toggle, show, close };
}

/**
 * "Conversa 4" in the file's header: opens or closes the conversation. A reply I
 * haven't read there lights it like an unread channel; a mention of me adds its red number. `compact` (a narrow
 * header): its glyph and count without the word.
 */
export function FileConversationButton({
  artifact,
  open,
  compact = false,
  onToggle,
}: {
  artifact: Artifact;
  open: boolean;
  compact?: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { unread, mentions } = useFileUnread(org.id, artifact.id);
  const count = artifact.conversation?.count ?? 0;
  return (
    <Button
      size="sm"
      variant={open ? "default" : "ghost"}
      icon="message"
      aria-pressed={open}
      aria-label={count > 0 ? t("live.conversation.toggle", { count }) : t("live.conversation.button")}
      // Narrow and nothing to count: the glyph alone, square.
      iconOnly={compact && count === 0 && mentions === 0}
      title={compact ? t("live.conversation.button") : undefined}
      className={cx("task-talk__toggle", compact && "lf-talk-toggle--glyph")}
      data-unread={unread > 0 || undefined}
      onClick={onToggle}
    >
      {!compact && t("live.conversation.button")}
      {count > 0 && <CountChip size="sm">{count}</CountChip>}
      {mentions > 0 && (
        <CountBadge
          className="task-talk__mentions"
          role="img"
          aria-label={t("shell.unreadMentions", { count: mentions })}
        >
          {badgeCount(mentions)}
        </CountBadge>
      )}
    </Button>
  );
}

/** What in the conversation changes "Conversa N": a message, an agent starting or ending its turn. */
const TALK_EVENTS: ReadonlySet<string> = new Set(["message.created", "agent.thinking", "agent.run", "run.finished"]);
/** A burst of them (an agent's steps) reads the file once. */
const TALK_REFRESH_MS = 1000;

/**
 * While the file's page is open, "Conversa N" stays true with the conversation closed (ADR 0199 §6): its channel's
 * events read the file's summary (`Artifact.conversation`) again, once per burst.
 */
export function useFileTalkLive(artifactId: string, channelId: string | null | undefined) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useChannelEvents(channelId ?? "", Boolean(channelId), (event) => {
    if (!TALK_EVENTS.has(event.type) || timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void qc.invalidateQueries({ queryKey: keys.artifact(org.id, artifactId), exact: true });
    }, TALK_REFRESH_MS);
  });
}

/**
 * The conversation itself: the thread panel at its root (`useFileConversation` makes it on first use; the skeleton
 * until then). Docked, it hangs from the work area at the page's right (the page keeps that width:
 * `.lf-page[data-talk]`), never over the file, and Esc closes it only from inside it, so the editor keeps its own Esc.
 * Not docked, it is the task's panel over the page.
 */
export function FileConversationPanel({
  kind,
  rootId,
  docked,
  inline = false,
  focusMessageId,
  onClose,
}: {
  kind: TalkKind;
  rootId: string | null;
  docked: boolean;
  /** The file opened from a conversation (`FilePanel`): its own conversation is a column inside it, with a handle. */
  inline?: boolean;
  focusMessageId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // Inside the file (`inline`): the box it is a column of, which its handle sizes.
  const [host, setHost] = useState<HTMLElement | null>(null);
  const placeGrip = useCallback((el: HTMLElement | null) => setHost(el?.parentElement ?? null), []);
  const label = t(`live.conversation.title.${kind}` as "live.conversation.title.file");
  const body = rootId ? (
    <ThreadPage threadId={rootId} focusMessageId={focusMessageId} onClose={onClose} escInside={docked || inline} />
  ) : (
    <ChannelSkeleton thread panel />
  );
  // First, before the composer's own keys, as a panel's Esc is (`useEscClose`), but only from inside it.
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || nearerEsc(e.nativeEvent)) return;
    e.preventDefault();
    onClose();
  };
  if (inline) {
    return (
      <>
        {host && <TalkGrip work={host} className="lf-talk-grip--inline" />}
        <aside ref={placeGrip} className="lf-talk-inline" aria-label={label} onKeyDownCapture={onKey}>
          {body}
        </aside>
      </>
    );
  }
  if (!docked) {
    return (
      <SidePanel label={label} onClose={onClose}>
        {body}
      </SidePanel>
    );
  }
  // Hung from the work area (the page's own box runs an entrance that would hold a fixed panel inside it).
  const work = document.querySelector<HTMLElement>(".shell__work");
  return createPortal(
    <>
      {work && <TalkGrip work={work} />}
      <aside className="thread-panel lf-talk" aria-label={label} onKeyDownCapture={onKey}>
        {body}
      </aside>
    </>,
    work ?? document.body,
  );
}

/** The docked conversation's narrowest width, and its widest (and never more than half the window). */
export const TALK_MIN = 340;
export const TALK_MAX = 720;
const talkMax = () => Math.max(TALK_MIN, Math.min(TALK_MAX, Math.round(window.innerWidth / 2)));

/**
 * A file's conversation docked beside it: the page's, the viewer's beside a picture, a video or a PDF, or the column
 * inside a file opened from a conversation.
 */
const TALK_DOCK: GripDock = {
  prop: "--lf-talk-w",
  key: STORAGE_KEYS.liveTalkWidth,
  panel: ":scope > .lf-talk, :scope > .viewer-talk, :scope > .lf-talk-inline",
  min: TALK_MIN,
  max: talkMax,
  fallback: () => null,
};

/**
 * The handle on the docked conversation's left edge (`PanelGrip`, ADR 0199), set on `work`: the page's work area,
 * whose right padding keeps the page clear of it, the viewer's body beside a picture, a video or a PDF (ADR 0208), or
 * the body of a file opened from a conversation, whose column follows it. `className` places it there.
 */
export function TalkGrip({ work, className }: { work: HTMLElement; className?: string }) {
  const { t } = useTranslation();
  return (
    <PanelGrip
      work={work}
      dock={TALK_DOCK}
      label={t("live.conversation.resize")}
      hint={t("live.conversation.resizeHint")}
      className={className}
    />
  );
}

/**
 * The file's agent (ADR 0199), whom "Pedir ao Atlas" calls: the one that made it, else the last agent that spoke in
 * its conversation, else the workspace's right hand; only one this person may ask. Null: none.
 */
export function useFileAgent(artifact: Pick<Artifact, "createdBy" | "conversation"> | null | undefined): Agent | null {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const talk = artifact?.conversation ?? null;
  const messages = useThreadMessages(org.id, talk?.channelId, talk?.rootId ?? "");
  const askable = (id: string | null | undefined) => {
    const agent = id ? dir.agentById.get(id) : undefined;
    return agent && !agent.former && mayAsk(org, agent) ? agent : null;
  };
  if (!artifact) return null;
  if (artifact.createdBy.type === "agent") {
    const maker = askable(artifact.createdBy.id);
    if (maker) return maker;
  }
  const spoke = [...(messages.data ?? [])].reverse().find((m) => m.author.type === "agent" && askable(m.author.id));
  if (spoke) return askable(spoke.author.id);
  const wrote = [...(talk?.participants ?? [])].reverse().find((p) => p.type === "agent" && askable(p.id));
  if (wrote) return askable(wrote.id);
  return askable(rightHandOf(dir.agents)?.id) ?? dir.agents.find((a) => askable(a.id)) ?? null;
}
