import type { Widget, WidgetKind, WidgetStatus, WidgetWait } from "@agenteschat/client";
import {
  customWidgetWords,
  useDesktopStatus,
  useWidgetLacksAi,
  widgetCardStatus,
  widgetFailureText,
  widgetLastRunText,
  widgetStepActivity,
  widgetWaitFix,
  widgetWaiting,
  widgetWaitText,
} from "@agenteschat/client";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { relativeTime } from "@agenteschat/client/lib/format";
import { maySetAgentAi, noAiLockedLine, planKeyIntent } from "@agenteschat/client/lib/no-ai";
import { Button, Icon, type WidgetWords } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type MouseEvent, type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { usePlanHold } from "@/components/ai/plan-hold";
import { useOpenComputer } from "@/components/computer/open";
import { useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useWhoThinks } from "@/components/who-thinks-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useCustomHandlers } from "./custom-actions";

/** The open reading always uses the same chart and action layout, regardless of its footprint on the board. */
export const OPEN_WIDGET_SIZE = { w: 4, h: 4 } as const;

/** The widget's agent as a board shows it: its name and its color (sky when it is gone). */
export function useWidgetAgent(agentId: string) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.anyAgent(agentId);
  return { agent, name: agent?.name ?? t("channel.unknownAgent"), color: colorOf(agent) };
}

/**
 * The words a few kinds draw with (`WidgetWords`): a funnel's "12% went on", the ends of the days' key, a custom
 * widget's time left and its checklist's count.
 */
export function useWidgetWords(): WidgetWords {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      went: (pct: string) => t("widgets.kindWords.went", { pct }),
      fewer: t("widgets.kindWords.fewer"),
      more: t("widgets.kindWords.more"),
      custom: customWidgetWords(t),
    }),
    [t],
  );
}

/** A capped card's words (ADR 0135 §23): "See more", and what it says of the rows past the card's foot. */
export function useBoardLabels() {
  const { t } = useTranslation();
  return useMemo(
    () => ({ seeMore: t("widgets.seeMore"), hidden: (count: number) => t("widgets.seeMoreHidden", { count }) }),
    [t],
  );
}

/**
 * What a widget's card shows of its agent and its state, on a board and in its panel alike (ADR 0135): the status it
 * draws (an update asked now counts as updating), the agent's face and name for the foot, when its data was
 * read, what the agent is doing while it works, after a failure the agent's word on it with the way out
 * (`useFailureSaid`), and in the foot's place what its update waits on (`WidgetFoot`). Its look and, on a custom
 * widget, what its buttons do (ADR 0324).
 */
export function useWidgetCardParts(
  widget: Widget,
  {
    now,
    resolving = false,
    onResolve,
    onAllow,
  }: {
    now: number;
    resolving?: boolean;
    onResolve?: (() => void) | undefined;
    /** Opens what "Allow" would let its agent use (`AllowWidgetDialog`), in Resolve's place when that is all it lacks. */
    onAllow?: (() => void) | undefined;
  },
) {
  const { t, i18n } = useTranslation();
  const { name, color } = useWidgetAgent(widget.agentId);
  const words = useWidgetWords();
  const waiting = resolving ? null : widgetWaiting(widget, now);
  const shown = widgetCardStatus(widget, now);
  // An update asked now: the card works at once (a failure's Resolve too).
  const status: WidgetStatus = resolving && (shown === "ok" || shown === "failed") ? "updating" : shown;
  const failure = useFailureSaid(widget, name, { failed: !waiting && !resolving, onResolve, onAllow });
  const custom = useCustomHandlers(widget);
  return {
    name,
    color,
    look: widget.look ?? null,
    custom,
    status,
    agent: {
      // At work on it (making or updating it), its face wears its aura.
      face: (
        <AgentAvatar
          agentId={widget.agentId}
          name={name}
          size="xs"
          framed
          running={status === "building" || status === "updating"}
        />
      ),
      portrait: (dark: boolean) => (
        <AgentAvatar
          agentId={widget.agentId}
          name={name}
          size="fill"
          framed={false}
          state="idle"
          ground={dark ? "dark" : "light"}
        />
      ),
      peek: <AgentAvatar agentId={widget.agentId} name={name} size="sm" framed={false} />,
      name,
    },
    when: widget.refreshedAt ? relativeTime(t, i18n.language, widget.refreshedAt, new Date(now)) : undefined,
    step: widgetStepActivity(t, widget.step) ?? undefined,
    working: { building: t("widgets.doing.building"), updating: t("widgets.doing.updating") },
    words,
    footer:
      waiting || (widget.lastRun && status === "ok") ? (
        <WidgetFoot widget={widget} name={name} now={now} resolving={resolving} onResolve={onResolve} />
      ) : undefined,
    failure,
  };
}

/**
 * A failed widget's word in its agent's balloon (ADR 0135 §22), short as the phone's: "I couldn't update this" (or
 * that it needs an AI), never the reason's paragraph; the reason on hover (never built yet for the lack of an AI, that
 * it builds by itself once there is one, `useBuildOnceAi`; with no way to connect one here, who can) and in the
 * panel's history; beside the balloon, the way out: Connect while its agent has no AI (`useWidgetLacksAi`,
 * `useWidgetAiWay`), never Resolve then; Allow when all it lacks is this person's word on a tool (`failure.allow`);
 * else Resolve (an update asked now) for whoever may. Undefined unless it failed (`failed`: not while a refresh waits
 * or one was just asked).
 */
function useFailureSaid(
  widget: Widget,
  name: string,
  {
    failed,
    onResolve,
    onAllow,
  }: { failed: boolean; onResolve?: (() => void) | undefined; onAllow?: (() => void) | undefined },
): { line: string; detail: string; action?: ReactNode } | undefined {
  const { t } = useTranslation();
  const { org } = useOrg();
  const needsAi = useWidgetLacksAi(org.id, widget);
  const shown = failed && widget.status === "failed";
  const way = useWidgetAiWay(shown && needsAi ? widget.agentId : null, widget.failure?.detail ?? null);
  if (!shown) return undefined;
  const words = [failureText(t, widget.failure, name)];
  if (needsAi && !widget.spec) words.push(t("widgets.needsAi.body", { name }));
  if (way && "locked" in way) words.push(way.locked);
  const line = t(needsAi ? "widgets.failure.saidNoAi" : "widgets.failure.said");
  const detail = words.join(" ");
  const allow = !needsAi && widget.failure?.allow?.length ? onAllow : undefined;
  const press = needsAi ? (way && "connect" in way ? way.connect : undefined) : (allow ?? onResolve);
  if (!press) return { line, detail };
  return {
    line,
    detail,
    action: (
      <button
        type="button"
        className="wg__resolve"
        onClick={(e) => {
          e.stopPropagation();
          press();
        }}
      >
        {t(needsAi ? "connectAi.title.any" : allow ? "widgets.failure.allow.action" : "widgets.failure.resolve")}
      </button>
    ),
  };
}

/** What a widget is called until its agent names it: its kind ("Number", "Bars"…), or "New widget" (ADR 0135). */
export function neutralWidgetTitle(t: TFunction, kind: WidgetKind | null): string {
  return kind ? t(`widgets.kinds.${kind}`) : t("widgets.untitled");
}

/**
 * A widget's title as boards and its panel show it. The agent names it on its first build; until then (or when an
 * older widget still holds the start of what was asked) the neutral name, never the raw ask (ADR 0135).
 */
export function widgetTitle(t: TFunction, w: Pick<Widget, "title" | "prompt" | "spec" | "kind" | "format">): string {
  const title = w.title.trim();
  const ask = w.prompt.trim();
  if (title && (w.spec || !ask || !ask.startsWith(title))) return w.title;
  return neutralWidgetTitle(t, w.kind ?? (w.format === "auto" ? null : w.format));
}

/** Why a widget stopped updating, in the reader's words (`widgetFailureText`). */
export const failureText = widgetFailureText;

/**
 * What a widget waiting for an AI offers the viewer (the board, its panel, its notice, New widget's test): Connect to
 * whoever may set its agent's AI (for the right hand the workspace's, which a build falls back to when the AI of
 * whoever made the widget can't think; on a plan that can't take it, `reason` a plan line, a key: `planKeyIntent`),
 * else who can. Nothing on a billing hold (an AI comes after the plan, which the hold's own banner says).
 */
export function useWidgetAiWay(
  agentId: string | null | undefined,
  reason?: string | null,
): { connect: () => void } | { locked: string } | null {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const connect = useConnectAi();
  const held = usePlanHold() !== null;
  const agent = agentId ? dir.agentById.get(agentId) : undefined;
  if (!agent || !connect || held) return null;
  if (maySetAgentAi(agent, me.user.id, org))
    return { connect: () => connect.open({ agentId: agent.id, ...planKeyIntent(agent, reason) }) };
  return { locked: noAiLockedLine(t, agent, dir.ownerName(agent)) };
}

/**
 * A widget's foot in place of its agent's line (ADR 0135), when its run waits: what for, with Continue now on a pause
 * near the limit (greyed for anyone but Continuar agora's people) or what ends the wait sooner (`WaitFix`). Nothing
 * otherwise: the card's own foot says who and what, and a failure is its agent's word in its balloon
 * (`useFailureSaid`).
 */
export function WidgetFoot({
  widget,
  name,
  now,
  onResolve,
  resolving = false,
}: {
  widget: Widget;
  name: string;
  now: number;
  /** Continue now on a pause: an update asked now (only for whoever may). */
  onResolve?: (() => void) | undefined;
  /** An update asked now is on its way. */
  resolving?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const waiting = resolving ? null : widgetWaiting(widget, now);
  if (waiting)
    return (
      <span className="wg__wait ac-iconline" role="status">
        <Icon name="pause" size={14} />
        <span>
          {widgetWaitText(t, i18n.language, waiting, name, new Date(now))}{" "}
          {waiting.code !== "usage_pause" ? (
            <WaitFix agentId={widget.agentId} wait={waiting} />
          ) : onResolve ? (
            <button
              type="button"
              className="wg__resolve"
              disabled={!waiting.canContinue}
              title={t(
                !waiting.canContinue
                  ? "usageCard.forbidden"
                  : waiting.source === "budget"
                    ? "usageCard.hintBudget"
                    : "usageCard.hint",
              )}
              onClick={(e) => {
                e.stopPropagation();
                onResolve();
              }}
            >
              {t("usageCard.continue")}
            </button>
          ) : null}
        </span>
      </span>
    );
  // Its latest slot didn't redo it (still in line, or passed and why): said in place, so a widget that stops updating
  // never only looks old.
  const last = resolving ? null : widget.lastRun;
  if (last && widget.status === "ok")
    return (
      <span className="wg__wait ac-iconline" role="status">
        <Icon name={last.status === "queued" ? "clock" : "pause"} size={14} />
        <span>
          {widgetLastRunText(t, last)} · {relativeTime(t, i18n.language, last.at, new Date(now))}
        </span>
      </span>
    );
  return null;
}

/**
 * What ends a widget's wait sooner, beside its words, for who may do it (`widgetWaitFix`): the agent's budget on
 * its page, its "Who thinks" or its computer opened in place for whoever may watch it.
 */
function WaitFix({ agentId, wait }: { agentId: string; wait: WidgetWait }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const openComputer = useOpenComputer();
  const thinks = useWhoThinks();
  const agent = dir.anyAgent(agentId);
  // Its owner: the person, or whoever holds the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const owner = !!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id));
  const fix = widgetWaitFix(wait, { admin: managesAgent(agent), owner });
  const watches = useDesktopStatus(org.id, agentId, { enabled: fix === "openComputer" }).isSuccess;
  const stop = (e: MouseEvent) => e.stopPropagation();
  if (fix === "openComputer")
    return watches ? (
      <button
        type="button"
        className="wg__resolve"
        onClick={(e) => {
          stop(e);
          openComputer(agentId);
        }}
      >
        {t("queue.openComputer")}
      </button>
    ) : null;
  if (!fix) return null;
  if (fix === "changeModel")
    return (
      <Button
        variant="bare"
        className="wg__resolve"
        onClick={(e) => {
          stop(e);
          thinks?.open(agentId);
        }}
      >
        {t("usageCard.changeModel")}
      </Button>
    );
  return (
    <Link
      to="/org/$orgId/agents/$agentId"
      params={{ orgId: org.id, agentId }}
      search={{ tab: "settings", sec: "budget" }}
      className="wg__resolve"
      onClick={stop}
    >
      {t(`usageCard.${fix}`)}
    </Link>
  );
}

/**
 * A board's actions in a page header (ADR 0135), Início's or a board's: "Organize" (pressed while organizing, then
 * "Done") and "+ Widget", the header's small buttons, as Share.
 */
export function BoardActions({
  arranging,
  onArrange,
  onAdd,
}: {
  arranging: boolean;
  /** Absent: no Organize (an empty board has nothing to move). */
  onArrange?: () => void;
  /** Absent: no "+" (Home showing a board the person only sees). */
  onAdd?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {onArrange && (
        <Button
          size="sm"
          variant={arranging ? "primary" : "default"}
          icon={arranging ? "check" : "grid"}
          aria-pressed={arranging}
          onClick={onArrange}
        >
          {arranging ? t("widgets.organize.done") : t("widgets.organize.start")}
        </Button>
      )}
      {onAdd && (
        <Button
          size="sm"
          icon="plus"
          aria-label={t("widgets.add.label")}
          title={t("widgets.add.label")}
          onClick={onAdd}
        >
          {t("widgets.add.short")}
        </Button>
      )}
    </>
  );
}
