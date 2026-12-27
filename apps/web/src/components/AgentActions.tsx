import type { AgentAction, Message } from "@agenteschat/client";
import {
  ApiError,
  useAgentActions,
  useApi,
  useAskUndo,
  useCardProposalRows,
  useSetChatPrefs,
} from "@agenteschat/client";
import {
  actionErrorKey,
  hookToCopy,
  isScheduled,
  type ReceiptRow,
  receiptLines,
  receiptPieces,
  receiptRows,
  receiptTip,
  receiptUnder,
  removalIcon,
  unaskedPeople,
} from "@agenteschat/client/lib/actions";
import { managesAgent, managesRoutinesOf } from "@agenteschat/client/lib/audience";
import { relativeTime, setFor, toYmd } from "@agenteschat/client/lib/format";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { receiptProposalId } from "@agenteschat/client/lib/shown-receipts";
import { Button, cx, HOVERLESS, Icon, type IconName, Popover, useMatchMedia } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOpenAgentPanel } from "@/components/agent-panel-context";
import { useChannelActions } from "@/components/channel-actions";
import { useInPlace } from "@/components/InPlace";
import { useDirectory } from "@/hooks/useDirectory";
import { copyText } from "@/lib/context-menu";
import { inPlaceClick } from "@/lib/navigate";
import { fromApiRule, ruleSentence } from "@/lib/recurrence";
import { useToast } from "@/lib/toast";
import { ChangeInChat } from "./ChangeLine";
import { DetailsLink } from "./details-link";
import { useOrg } from "./org-context";
import "./agent-actions.css";

export const RECEIPT_ICONS: Record<AgentAction["kind"], IconName> = {
  "issue.created": "issues",
  "issue.updated": "issues",
  "issue.assigned": "person",
  "memory.saved": "book",
  "memory.updated": "book",
  "memory.forgotten": "book",
  "routine.created": "routines",
  "routine.updated": "routines",
  "routine.deleted": "routines",
  "channel.agent_added": "channel",
  "channel.lead_changed": "channel",
  "channel.created": "channel",
  "wiki.page_created": "page",
  "wiki.page_edited": "page",
  "thread.renamed": "thread",
  "thread.closed": "thread",
  "skill.created": "book",
  "skill.updated": "book",
  "skill.scope_changed": "book",
  "agent.settings_changed": "settings",
  "pr.merged": "repo",
  "approval.unasked": "check",
  "workspace.changed": "settings",
};

/** A kind a newer server sends that this build doesn't know yet gets the plain check. */
const iconOf = ({ actions: [a], refs }: ReceiptRow): IconName =>
  !refs && a?.kind === "issue.updated" && Array.isArray(a.params.fields) && a.params.fields.join() === "priority"
    ? "flag"
    : ((a && (removalIcon(a) ?? RECEIPT_ICONS[a.kind])) ?? "check");

/** A memory's words in its row, opening that memory: a link in the sentence's own weight. */
const WORDS_LINK = { className: "ag-rc__target ag-rc__target--words", plain: true } as const;

function errorMessage(t: TFunction, error: unknown) {
  const generic = t("agentActions.errors.generic");
  return error instanceof ApiError ? t(actionErrorKey(error.code), { defaultValue: generic }) : generic;
}

/**
 * All the visible changes in a reply share one card (ADR 0037). A single change needs no heading. A change of an
 * agent's setup the person may read (`agent.settings_changed`, its proposal behind it) is the agent's change bubble
 * instead, the one way it reads wherever it shows (ADR 0092, amendment of 2026-12-08): made at once or by its review,
 * from a card or from this receipt. Who may not read that change keeps its row, its sentence alone.
 */
export function AgentActionReceipts({ message, list }: { message: Message; list: AgentAction[] }) {
  const { org } = useOrg();
  const ids = list.flatMap((a) => receiptProposalId(a) ?? []);
  const { rows: changes, settled } = useCardProposalRows(org.id, ids);
  const drawn = new Set(changes.map((p) => p.id));
  // Neither, until the server answers whose change it is: a row turning into a bubble would move the conversation.
  const receipts = list.filter((a) => {
    const id = receiptProposalId(a);
    return !id || (settled && !drawn.has(id));
  });
  return (
    <>
      {receipts.length > 0 && <ReceiptsCard message={message} list={receipts} />}
      {changes.length > 0 && <ChangeInChat rows={changes} />}
    </>
  );
}

function ReceiptsCard({ message, list }: { message: Message; list: AgentAction[] }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);

  const byName = (a: AgentAction) =>
    a.undoneByUserId === me.user.id
      ? t("agentActions.you")
      : (dir.memberById.get(a.undoneByUserId ?? "")?.name ?? t("agentActions.someone"));
  const rows = receiptRows(list, t, me.user.id);
  const single = list.length === 1;
  const row = (r: ReceiptRow) => {
    const a = r.actions[0] as AgentAction;
    return (
      <Receipt
        key={a.id}
        row={r}
        single={single}
        undoneBy={a.undoneAt ? byName(a) : null}
        label={label}
        message={message}
      />
    );
  };

  const agentName = dir.agentById.get(message.author.id ?? "")?.name ?? dir.authorName(message.author);
  const label = t("agentActions.group", { name: agentName });
  const first = list.reduce((min, a) => (a.createdAt < min ? a.createdAt : min), list[0]?.createdAt ?? "");
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div
      className={cx("ag-rcs ag-rcs--changes ac-msgcard ac-msgcard--bubble", !single && "ag-rcg")}
      role="group"
      aria-label={label}
    >
      {!single && (
        <div className="ag-rcg__hd">
          <span>
            <b>{t("agentActions.changes", { count: list.length })}</b> · {relativeTime(t, i18n.language, first)}
          </span>
        </div>
      )}
      {rows.map(row)}
    </div>
  );
}

function Receipt({
  row,
  single,
  undoneBy,
  label,
  message,
}: {
  row: ReceiptRow;
  single: boolean;
  undoneBy: string | null;
  /** The receipts' name ("Mudanças de Ada"), the list's on a touch screen. */
  label: string;
  message: Message;
}) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  // A screen with no hover shows no tip: a tap on the words lists each change whole instead.
  const touch = useMatchMedia(HOVERLESS);
  const [listed, setListed] = useState(false);
  const a = row.actions[0] as AgentAction;
  // A routine's schedule from its rule, in the person's language (the server's words are English).
  const words: Parameters<typeof receiptPieces>[3] = {
    schedule: (rule) => ruleSentence(t, i18n.language, fromApiRule(rule, toYmd(new Date())), new Date()),
    when: (iso) => setFor(t, i18n.language, iso),
  };
  const struck = Boolean(a.undoneAt);
  const lines = receiptUnder(row, t, undoneBy);
  const under = [lines.files, lines.own, lines.undone].filter((line): line is string => line !== null);
  const sentence = (
    <span
      className="ag-rc__sentence"
      // A row of one change says it whole on screen: only a row of several has a tip, each of them whole.
      title={touch || row.actions.length < 2 ? undefined : receiptTip(row, t, me.user.id, words)}
      // On a screen with no hover the words are the list's button: reached with Tab, opened with Enter or Space.
      {...(touch
        ? {
            role: "button",
            tabIndex: 0,
            onKeyDown: (e: KeyboardEvent) => {
              // A link inside the words keeps its own Enter.
              if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
              e.preventDefault();
              setListed(true);
            },
          }
        : {})}
    >
      {receiptPieces(row, t, me.user.id, words).map((p, i) =>
        p.opens ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, in order
          <ReceiptTarget key={i} action={p.opens} {...(p.bold ? null : WORDS_LINK)}>
            {p.text}
          </ReceiptTarget>
        ) : p.bold ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: same
          <b key={i}>{p.text}</b>
        ) : (
          p.text
        ),
      )}
    </span>
  );
  return (
    <div className={cx(single ? "ag-rc" : "ag-rcg__it", struck && "is-undone")}>
      {single ? (
        <span className="ag-rc__ic" aria-hidden="true">
          <Icon name={iconOf(row)} size={16} />
        </span>
      ) : (
        <Icon name={iconOf(row)} size={14} className="ag-rcg__ic" />
      )}
      <span className="ag-rc__tx">
        {touch ? (
          <Popover
            label={label}
            trigger={sentence}
            side="top"
            align="start"
            className="ag-rcpop-card"
            open={listed}
            onOpenChange={setListed}
          >
            <div className="ac-popover__title">{label}</div>
            {receiptLines(row, t, me.user.id, words).map((l) => (
              // What a line opens (a task's dialog, the memory beside the conversation) takes the list's place.
              // biome-ignore lint/a11y/useKeyWithClickEvents: the link inside is the keyboard's way, this only closes the list
              // biome-ignore lint/a11y/noStaticElementInteractions: same
              <div key={l.action.id} className="ac-popover__row ag-rcpop" onClick={() => setListed(false)}>
                <ReceiptTarget
                  action={l.action}
                  className="ag-rcpop__words"
                  plain
                  cue={<Icon name="chevronRight" size={14} className="ag-rcpop__cue" />}
                >
                  <span className="ag-rcpop__text">{l.text}</span>
                </ReceiptTarget>
                {l.files && <span className="ag-rcpop__by">{l.files}</span>}
              </div>
            ))}
            {[lines.own, lines.undone]
              .flatMap((line) => (line ? [line] : []))
              .map((line) => (
                <div key={line} className="ac-popover__row ag-rcpop">
                  <span className="ag-rcpop__by">{line}</span>
                </div>
              ))}
          </Popover>
        ) : (
          sentence
        )}
        {under.map((line) => (
          <span key={line} className="ag-rc__by">
            {line}
          </span>
        ))}
        {!row.refs && <CopyHookButton action={a} />}
        {!row.refs && <UnaskedActions action={a} message={message} />}
        {!row.refs && (a.params.ended === true || isScheduled(a)) && !a.undoneAt && (
          <UndoRoutine action={a} message={message} />
        )}
      </span>
    </div>
  );
}

/**
 * An approval the agent's own rules send to the people who set it to never ask, done at once (`approval.unasked`):
 * for them, Undo (a reply asking the agent to put it back) and "Ask me next time" (such approvals come as a card).
 */
function UnaskedActions({ action: a, message }: { action: AgentAction; message: Message }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const undo = useAskUndo(org.id);
  const prefs = useSetChatPrefs(org.id);
  if (!unaskedPeople(a).includes(me.user.id)) return null;
  const cards = org.chatPrefs?.approvalCards === true;
  const failed = (error: unknown) => toast.show(errorMessage(t, error), "error");
  const summary = typeof a.params.summary === "string" ? a.params.summary : (a.target.title ?? "");
  // Inline under the sentence, as Desfazer always is (rule 18): words and links in one line that wraps whole.
  return (
    <span className="ag-rc__by">
      {undo.isSuccess ? (
        t("agentActions.approval.undoSent")
      ) : (
        <Button
          variant="link"
          className="ag-rc__act"
          disabled={undo.isPending}
          onClick={() =>
            undo.mutate({ message, body: t("agentActions.approval.undoMessage", { summary }) }, { onError: failed })
          }
        >
          {t("agentActions.approval.undo")}
        </Button>
      )}{" "}
      <span aria-hidden="true">·</span> {cards && `${t("agentActions.approval.askNextOn")} `}
      <Button
        variant="link"
        className="ag-rc__act"
        disabled={prefs.isPending}
        onClick={() => prefs.mutate({ approvalCards: !cards }, { onError: failed })}
      >
        {t(cards ? "agentActions.approval.dontAsk" : "agentActions.approval.askNext")}
      </Button>
    </span>
  );
}

/**
 * A routine its agent ended, its goal met, turned on again in one press, or an action set for its time taken back until
 * it goes out: by who may undo it, while Undo lasts.
 */
function UndoRoutine({ action: a, message }: { action: AgentAction; message: Message }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const { undo } = useAgentActions(org.id, message.channelId);
  const agent = useDirectory(org.id).agentById.get(a.agentId);
  const may = a.requestedByUserId === me.user.id || agent?.owns === true || managesAgent(agent);
  if (!may || Date.parse(a.undoableUntil) <= Date.now()) return null;
  return (
    <span className="ag-rc__by">
      <Button
        variant="link"
        className="ag-rc__act"
        loading={undo.isPending}
        onClick={() => undo.mutate(a.id, { onError: (error) => toast.show(errorMessage(t, error), "error") })}
      >
        {t("agentActions.approval.undo")}
      </Button>
    </span>
  );
}

/**
 * A webhook routine the agent just made: its address, a secret kept out of the message text, is copied from here by
 * who may manage the routine (the person who asked, who sets up that agent's routines; the server checks again).
 */
function CopyHookButton({ action: a }: { action: AgentAction }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const agent = useDirectory(org.id).agentById.get(a.agentId);
  const routineId = hookToCopy(a, { userId: me.user.id, managesRoutines: managesRoutinesOf(agent) });
  if (!routineId) return null;
  const copy = async () => {
    setBusy(true);
    try {
      const hook = await api.routines.hook(org.id, routineId);
      await copyText(hook.url, () => toast.show(t("routines.webhookCopied")));
    } catch (error) {
      toast.show(errorMessage(t, error), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="ag-rc__extra">
      <button type="button" className="ag-rc__btn" disabled={busy} onClick={() => void copy()}>
        <Icon name="copy" size={14} />
        {t("agentActions.copyWebhook")}
      </button>
    </span>
  );
}

/**
 * The bold target in the sentence opens the thing itself, where it is fixed or removed: the issue, the routine, the
 * wiki page, the channel, the thread, the memory, the skill. In a conversation the task and the routine open in their
 * dialog over it, the thread and the memory in the panel beside it; the link still goes to their page (a new tab, a
 * middle click).
 */
function ReceiptTarget({
  action: a,
  children,
  className = "ag-rc__target",
  plain = false,
  cue,
}: {
  action: AgentAction;
  children?: ReactNode;
  className?: string;
  /** With nothing to open, the words as they are (a change's whole sentence), not in bold. */
  plain?: boolean;
  /** After the words, only when they open something (the list's chevron). */
  cue?: ReactNode;
}) {
  const { org } = useOrg();
  const orgId = org.id;
  const inPlace = useInPlace();
  // The right hand's page has no Memória: its memory opens as its own page.
  const rightHand = isRightHand(useDirectory(orgId).agentById.get(a.agentId));
  const openPanel = useOpenAgentPanel();
  const openThread = useChannelActions()?.openThread;
  const tg = a.target;
  if (tg.type === "issue" && tg.number != null) {
    const number = tg.number;
    return (
      <Link
        to="/org/$orgId/issues/$number"
        params={{ orgId, number: String(number) }}
        className={className}
        onClick={inPlace ? (e) => inPlaceClick(e, () => inPlace.issue(number)) : undefined}
      >
        {children}
        {cue}
      </Link>
    );
  }
  if (tg.type === "routine")
    return (
      <DetailsLink item={{ kind: "routine", id: tg.id }} className={className}>
        {children}
        {cue}
      </DetailsLink>
    );
  if (tg.type === "wiki_page" && (tg.slug || typeof a.params.slug === "string"))
    return (
      <Link
        to="/org/$orgId/wiki/$slug"
        params={{ orgId, slug: tg.slug ?? String(a.params.slug) }}
        className={className}
      >
        {children}
        {cue}
      </Link>
    );
  if (tg.type === "channel")
    return (
      <Link to="/org/$orgId/c/$channelId" params={{ orgId, channelId: tg.id }} className={className}>
        {children}
        {cue}
      </Link>
    );
  if (tg.type === "thread")
    return (
      <Link
        to="/org/$orgId/threads/$threadId"
        params={{ orgId, threadId: tg.id }}
        className={className}
        onClick={openThread ? (e) => inPlaceClick(e, () => openThread(tg.id)) : undefined}
      >
        {children}
        {cue}
      </Link>
    );
  if (tg.type === "skill")
    return (
      <Link to="/org/$orgId/skills/$skillId" params={{ orgId, skillId: tg.id }} className={className}>
        {children}
        {cue}
      </Link>
    );
  if (tg.type === "memory")
    return (
      <Link
        to="/org/$orgId/agents/$agentId/memory"
        params={{ orgId, agentId: a.agentId }}
        search={{ item: tg.id }}
        className={className}
        onClick={
          openPanel && !rightHand ? (e) => inPlaceClick(e, () => openPanel(a.agentId, "memory", tg.id)) : undefined
        }
      >
        {children}
        {cue}
      </Link>
    );
  return plain ? <span className={className}>{children}</span> : <b>{children}</b>;
}
