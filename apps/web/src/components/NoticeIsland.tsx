import type { AppNotification } from "@agenteschat/client";
import { useApprovals, useChannels, useNotificationAction, useNotificationReply } from "@agenteschat/client";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import {
  type IslandItem,
  type IslandNotice,
  type IslandSnapshot,
  islandChannel,
  islandLead,
  noticeLine,
  titleFrom,
} from "@agenteschat/client/lib/island";
import { mediaWord } from "@agenteschat/client/lib/media";
import {
  opensConnectAi,
  opensOnComputer,
  openTarget,
  quickReply,
  waitingCardOf,
} from "@agenteschat/client/lib/notifications";
import {
  actionTone,
  Button,
  bodyTones,
  CloseButton,
  CountBadge,
  cx,
  Icon,
  Input,
  Locked,
  MorphRoom,
} from "@agenteschat/ui";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { OpenDetailsContext } from "@/components/details-link";
import { useNotificationOpener } from "@/components/NotificationOpen";
import { type Dir, Face, Headline, SystemFace } from "@/components/NotificationParts";
import { useOrg } from "@/components/org-context";
import { RequestChoices } from "@/components/RequestCard";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { usePageVisible } from "@/hooks/useWindowActive";
import { isVisibleInActivity } from "@/lib/activity-dom";
import { island } from "@/lib/island";
import { softBreaks } from "@/lib/soft-breaks";
import "./notice-island.css";

/** How often the island counts its notices' time down. */
const TICK_MS = 250;
/** The pointer rests this long on the closed island before it opens (a pass over it doesn't). */
const OPEN_DELAY_MS = 140;
/** And leaves it this long before it closes. */
const CLOSE_DELAY_MS = 280;
/** "Enviado" stays this long before the notice leaves. */
const SENT_MS = 1400;
/** Notices the open island lists; the rest are in Atividade. */
const OPEN_MAX = 4;
/** Keep the last notice drawn through the kit's exit animation. */
const LEAVE_MS = 180;

/**
 * The island (ADR 0071 §9) stays centered on the window. Hovering, clicking or using the keyboard opens the
 * notices downwards, with the answer right there. "Ver" opens the source directly without expanding the island.
 */
export function NoticeIsland() {
  const snap = useSyncExternalStore(island.subscribe, island.get, island.get);
  // Keep the last list for its exit. The empty island needs no queries, route updates or clock.
  const [last, setLast] = useState(snap.items);
  const leaving = !snap.items.length && last.length > 0;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLast([]), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  if (snap.items.length && last !== snap.items) setLast(snap.items);
  if (!last.length) return null;
  return <ShownIsland items={last} snap={snap} />;
}

function ShownIsland({ items, snap }: { items: IslandItem[]; snap: IslandSnapshot }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const opener = useOpenNotice();
  const channels = useChannels(org.id);
  const channelName = useCallback((id: string) => channels.data?.find((c) => c.id === id)?.name ?? "", [channels.data]);
  const [open, setOpen] = useState(false);
  const summaryId = useId();
  const root = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const overCall = useRouterState({
    select: (s) => s.matches.some((m) => m.routeId === "/org/$orgId/call/$channelId"),
  });
  const { lead, small, others } = islandLead(items, overCall);
  // Nothing drawn: it can neither stay open nor hear the pointer leave, which would stop its time for good.
  const none = !snap.items.length || !lead;
  useEffect(() => {
    if (!none) return;
    setOpen(false);
    clearTimeout(hover.current);
    island.pause("hover", false);
  }, [none]);

  // Under the conversation's header: its name and controls stay readable and free.
  const href = useRouterState({ select: (s) => s.location.href });
  const [headBottom, setHeadBottom] = useState<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page brings other headers to measure
  useLayoutEffect(() => {
    const heads = () =>
      [...document.querySelectorAll<HTMLElement>(".channel__header")].filter((el) => isVisibleInActivity(el));
    const measure = () => {
      const bottoms = heads().map((h) => h.getBoundingClientRect().bottom);
      setHeadBottom(bottoms.length ? Math.max(...bottoms) : null);
    };
    measure();
    // The pages' sheet too: a strip above it (an outage) moves the header without resizing it.
    const ro = new ResizeObserver(measure);
    for (const el of [...heads(), ...document.querySelectorAll(".shell__pages")]) ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [href]);

  // A small waiting notice has no more time to count down. Hover and typing pause the store itself.
  const visible = usePageVisible();
  const countdown = visible && !open && snap.items.some((item) => !item.small);
  useEffect(() => {
    if (!countdown) return;
    const timer = setInterval(() => island.tick(TICK_MS), TICK_MS);
    return () => clearInterval(timer);
  }, [countdown]);
  useEffect(
    () => () => {
      clearTimeout(hover.current);
      island.pause("hover", false);
    },
    [],
  );

  useEffect(() => {
    island.pause("open", open);
    return () => island.pause("open", false);
  }, [open]);

  // The summary and the open list replace each other. Move keyboard focus only after the new one is mounted.
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    root.current?.querySelector<HTMLElement>(open ? "section" : ".ni__pill")?.focus({ preventScroll: true });
  }, [open]);

  // Open: Esc or a click outside closes it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      // The first Escape in the reply belongs to the editor.
      if (e.target instanceof Element && e.target.closest(".ni__reply")) return;
      e.stopPropagation();
      moveFocus.current = !!root.current?.contains(document.activeElement);
      setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);

  if (!lead) return null;
  const color = agentColor(lead.n, dir);

  const enter = (event: ReactPointerEvent) => {
    if (event.pointerType === "touch") return;
    clearTimeout(hover.current);
    island.pause("hover", true);
    if (!open) hover.current = setTimeout(() => setOpen(true), OPEN_DELAY_MS);
  };
  const exit = (event: ReactPointerEvent) => {
    if (event.pointerType === "touch") return;
    clearTimeout(hover.current);
    island.pause("hover", false);
    hover.current = setTimeout(() => {
      if (!root.current?.contains(document.activeElement)) setOpen(false);
    }, CLOSE_DELAY_MS);
  };

  const all = (
    <Link
      to="/org/$orgId/notifications"
      params={{ orgId: org.id }}
      className="ac-link ac-link--muted ni__all"
      onClick={() => setOpen(false)}
    >
      {t("island.all")}
    </Link>
  );

  // In <body>, beside a side pane rather than in the page it makes inert (`useModalSheet` keeps it out of that): over a
  // thread open in the panel, "Ver" is the island's, never the panel header's under it.
  return createPortal(
    <div
      className={cx("ni-wrap", !snap.items.length && "ni-wrap--leaving")}
      style={
        {
          "--ni-head": headBottom ? `${headBottom}px` : undefined,
          "--ni-color": color ? bodyTones(color)[2] : undefined,
        } as CSSProperties
      }
    >
      {/* Resting the pointer on it opens it; the pill itself is the button (keyboard, a click). */}
      <div
        ref={root}
        className={cx("ni", open && "ni--open", !open && small && "ni--small")}
        data-esc-layer={open ? "" : undefined}
        onPointerEnter={enter}
        onPointerLeave={exit}
      >
        <MorphRoom>
          {open ? (
            <section
              aria-label={t("island.label")}
              tabIndex={-1}
              onBlur={(e) => {
                // Tabbing out should resume the timer too. A disappearing control can blur without a new target.
                if (
                  e.relatedTarget instanceof Node &&
                  !e.currentTarget.contains(e.relatedTarget) &&
                  !e.currentTarget.matches(":hover")
                )
                  setOpen(false);
              }}
            >
              <ul className="ni__list">
                {items.slice(0, OPEN_MAX).map((item) => (
                  <NoticeRow
                    key={item.n.id}
                    n={item.n}
                    dir={dir}
                    channel={islandChannel(item.n, channels.data)}
                    channelName={channelName}
                    onDismiss={() => {
                      island.dismiss(item.n.id);
                      if (item.n.waiting && !item.small) setOpen(false);
                    }}
                  />
                ))}
              </ul>
              {items.length > 1 && <div className="ni__foot">{all}</div>}
            </section>
          ) : (
            <div className="ni__bar">
              <Button
                variant="bare"
                className="ni__pill"
                aria-expanded={false}
                aria-describedby={summaryId}
                aria-label={t("island.expand")}
                onClick={(e) => {
                  clearTimeout(hover.current);
                  moveFocus.current = e.detail === 0;
                  setOpen(true);
                }}
                onKeyDown={(e) => {
                  // Esc on the closed island puts it away: the waiting ones shrink, the rest leave.
                  if (e.key === "Escape") island.putAway();
                }}
              >
                <Who n={lead.n} dir={dir} className="ni__face" />
                <span className="ni__summary" id={summaryId}>
                  <span className="ni__head">
                    <Said n={lead.n} dir={dir} channelName={channelName} />
                  </span>
                  {!small && !lead.n.elsewhere && <Line n={lead.n} className="ni__line" />}
                </span>
                {others > 0 && <CountBadge className="ni__count">+{others}</CountBadge>}
              </Button>
              {opener.canOpen(lead.n) && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ni__see"
                  aria-describedby={summaryId}
                  onPointerEnter={() => clearTimeout(hover.current)}
                  onPointerLeave={(event) => {
                    if (event.relatedTarget instanceof Node && root.current?.contains(event.relatedTarget))
                      enter(event);
                  }}
                  onClick={() => opener.open(lead.n)}
                >
                  {t("island.see")}
                  <Icon name="arrowRight" size={16} />
                </Button>
              )}
            </div>
          )}
        </MorphRoom>
      </div>
      {/* Read aloud as it arrives: who did what, and the line. */}
      <span className="ac-visually-hidden" role="status">
        {snap.items[0] && (
          <>
            <Said n={snap.items[0].n} dir={dir} channelName={channelName} />: <Line n={snap.items[0].n} />
          </>
        )}
      </span>
    </div>,
    document.body,
  );
}

function agentColor(n: AppNotification, dir: Dir) {
  const actor = n.actors[0];
  return actor?.type === "agent" ? colorOf(dir.anyAgent(actor.id)) : undefined;
}

/** Who did what, and, for another workspace's, where. */
function Said({ n, dir, channelName }: { n: IslandNotice; dir: Dir; channelName: (id: string) => string }) {
  if (n.elsewhere) return <bdi>{titleFrom(n.elsewhere.title, n.elsewhere.orgName)}</bdi>;
  return <Headline n={n} dir={dir} channelName={channelName} />;
}

/** The sender, with an agent standing directly on the overlay. */
function Who({ n, dir, className }: { n: AppNotification; dir: Dir; className?: string }) {
  if (n.actors[0])
    return (
      <Face
        actor={n.actors[0]}
        dir={dir}
        framed={false}
        state={n.waiting ? "waiting" : undefined}
        className={className}
      />
    );
  return <SystemFace n={n} className={cx("ni__sys", className)} />;
}

function Line({ n, className }: { n: IslandNotice; className?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  // A request's title in words, from the request itself (the notification keeps the tool's raw title), as the phone.
  const approvals = useApprovals(org.id);
  const request = n.kind === "approval" ? approvals.data?.find((a) => a.id === n.source.approvalId) : undefined;
  // What the right hand found is its headline: nothing under it says it again.
  const line = n.elsewhere
    ? n.elsewhere.body
    : n.kind === "team_watch" || n.kind === "budget_paused"
      ? ""
      : request
        ? approvalTitle(t, request)
        : noticeLine(n, (kind) => mediaWord(t, kind));
  return line ? <span className={className}>{softBreaks(line, "\\\\/_")}</span> : null;
}

/** Where a notice happened: whether it has a place to open, and opening it there (read, and off the island). */
function useOpenNotice() {
  const { org } = useOrg();
  const act = useNotificationAction(org.id);
  const openNotification = useNotificationOpener();
  const openDetails = useContext(OpenDetailsContext);
  const navigate = useNavigate();
  const canOpen = (n: IslandNotice) =>
    Boolean(n.elsewhere || openTarget(n) || opensOnComputer(n) || opensConnectAi(n, undefined));
  const open = (n: IslandNotice) => {
    if (n.elsewhere) {
      island.settle(n.id);
      const { orgId, notificationId } = n.elsewhere;
      // Its own inbox reads it and opens it where it happened, as a click on its push does.
      void navigate({ to: "/org/$orgId/notifications", params: { orgId }, search: { open: notificationId } });
      return;
    }
    if (!n.readAt) act.mutate({ type: "read", item: n, read: true });
    island.settle(n.id);
    // An approval opens in its dialog over the page I'm on (approve or refuse there); the rest, where it happened.
    if (n.kind === "approval" && n.source.approvalId && openDetails) {
      openDetails({ kind: "approval", id: n.source.approvalId });
      return;
    }
    openNotification(n, org.id);
  };
  return { canOpen, open };
}

/** One notice on the open island: who and what, the preview and its actions. */
function NoticeRow({
  n,
  dir,
  channel,
  channelName,
  onDismiss,
}: {
  n: IslandNotice;
  dir: Dir;
  channel: ReturnType<typeof islandChannel>;
  channelName: (id: string) => string;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const act = useNotificationAction(org.id);
  const reply = useNotificationReply(org.id);
  const opener = useOpenNotice();
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const replyButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const cancel = (keyboard: boolean) => {
    restoreFocus.current = keyboard;
    setTyping(false);
    setFailed(false);
  };

  useEffect(() => {
    island.pause(`typing:${n.id}`, typing);
    return () => island.pause(`typing:${n.id}`, false);
  }, [typing, n.id]);
  useLayoutEffect(() => {
    if (typing) input.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      replyButton.current?.focus({ preventScroll: true });
    }
  }, [typing]);

  const { target, suggestions, readOnly } = quickReply(n, Boolean(org.deletion));
  const waiting = n.waiting ? waitingCardOf(n) : null;
  const color = agentColor(n, dir);
  const tint = color && actionTone(color);
  const canOpen = opener.canOpen(n);
  // Revisar or Abrir as the main button, for a request that is opened rather than answered here.
  const opens = Boolean(waiting && waiting.action !== "answer" && canOpen);

  const read = () => {
    if (!n.readAt) act.mutate({ type: "read", item: n, read: true });
  };
  const open = () => opener.open(n);
  const answer = (text: string, choice = false) => {
    if (reply.isPending || !target || !text.trim()) return;
    setFailed(false);
    reply.mutate(
      { target, text: text.trim(), choice },
      {
        onSuccess: () => {
          read();
          setTyping(false);
          setDone(choice ? t("island.answered", { choice: text.trim() }) : t("island.sent"));
          setTimeout(() => island.settle(n.id), SENT_MS);
        },
        onError: () => setFailed(true),
      },
    );
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    answer(draft);
  };

  return (
    <li
      className="ni__item ac-mediarow"
      style={tint ? ({ "--ni-accent": tint, "--ni-on-accent": "var(--on-dark)" } as CSSProperties) : undefined}
    >
      <span className="ac-mediarow__face">
        <Who n={n} dir={dir} className="ni__face" />
      </span>
      <span className="ac-mediarow__head ni__title">
        <span>
          {n.elsewhere ? (
            <b>
              <bdi>{n.elsewhere.title}</bdi>
            </b>
          ) : (
            <Headline n={n} dir={dir} channelName={channelName} />
          )}
        </span>
        {n.elsewhere?.orgName && (
          <span className="ni__channel ac-iconline">
            <bdi>{n.elsewhere.orgName}</bdi>
          </span>
        )}
        {channel && (
          <span className="ni__channel ac-iconline">
            <Icon name={channel.visibility === "private" ? "lock" : "channel"} size={14} />
            <bdi>{channel.name}</bdi>
          </span>
        )}
      </span>
      <span className="ac-mediarow__end">
        {suggestions.length > 0 && canOpen && !typing && !done && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="expand"
            aria-label={t("island.open")}
            title={t("island.open")}
            disabled={reply.isPending}
            onClick={open}
          />
        )}
        <CloseButton label={t("island.dismiss")} onClick={onDismiss} />
      </span>
      <div className="ac-mediarow__body">
        <Line n={n} className={cx("ni__text", canOpen && !waiting && "ni__text--preview")} />
        {done ? (
          <p className="ni__done" role="status">
            <Icon name="check" size={16} />
            {done}
          </p>
        ) : (
          <>
            {readOnly && (
              <p className="ni__readonly ac-iconline" role="status">
                <Icon name="lock" size={16} />
                <span>{t("deleting.composer")}</span>
              </p>
            )}
            {typing && target ? (
              <form
                className="ni__reply"
                onSubmit={submit}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                    e.stopPropagation();
                    if (!reply.isPending) cancel(true);
                  }
                }}
              >
                <Locked when={reply.isPending}>
                  <Input
                    ref={input}
                    size="sm"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={t("island.placeholder")}
                    aria-label={t("island.reply")}
                  />
                  <Button variant="ghost" size="sm" onClick={(e) => cancel(e.detail === 0)}>
                    {t("common.cancel")}
                  </Button>
                </Locked>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  icon="send"
                  iconOnly
                  aria-label={t("island.send")}
                  loading={reply.isPending}
                  disabled={!draft.trim()}
                />
              </form>
            ) : suggestions.length > 0 && target ? (
              <RequestChoices
                choices={suggestions.map((label) => ({
                  label,
                  busy: reply.isPending && reply.variables?.text === label.trim(),
                }))}
                disabled={reply.isPending}
                onPick={(i) => {
                  const choice = suggestions[i];
                  if (choice) answer(choice, true);
                }}
                other={{ label: t("ask.otherAnswer"), ref: replyButton, onClick: () => setTyping(true) }}
              />
            ) : canOpen || target ? (
              <div className="ni__acts ac-acts">
                {canOpen && (
                  <Button
                    variant={opens ? "primary" : target ? "ghost" : "default"}
                    tint={opens ? tint : undefined}
                    size="sm"
                    onClick={open}
                  >
                    {opens && waiting?.action === "review" ? t("island.review") : t("island.open")}
                  </Button>
                )}
                {target && (
                  <Button ref={replyButton} variant="primary" tint={tint} size="sm" onClick={() => setTyping(true)}>
                    <span className="ac-iconline">
                      <Icon name="reply" />
                      {t("island.reply")}
                    </span>
                  </Button>
                )}
              </div>
            ) : null}
            {failed && (
              <p className="ni__failed" role="alert">
                {t("island.failed")}
              </p>
            )}
          </>
        )}
      </div>
    </li>
  );
}
