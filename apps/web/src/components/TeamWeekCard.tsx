import type { Message, Proposal } from "@agenteschat/client";
import {
  keys,
  useActOnTeamWeek,
  useAgentActions,
  useApprovals,
  useCardProposals,
  useChannels,
  useModelLabel,
  useSetTeamWeekPrefs,
  useTeamWeekPrefs,
  useWaitingOnMe,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt, formatUsd, joinNames } from "@agenteschat/client/lib/format";
import { serverBody } from "@agenteschat/client/lib/message-body";
import { can } from "@agenteschat/client/lib/permissions";
import { reviewWords } from "@agenteschat/client/lib/proposals";
import { isRightHand, RIGHT_HAND_DEFAULT } from "@agenteschat/client/lib/right-hand";
import { type TeamWeekPeriod, teamWeekOn, teamWeekWhen } from "@agenteschat/client/lib/right-hand-prefs";
import {
  markedAtFirst,
  opensPlace,
  skipsAlone,
  type TeamWeekCard,
  type TeamWeekNames,
  type TeamWeekPlace,
  type TeamWeekRow,
  type TeamWeekRowState,
  teamWeekApplyLabel,
  teamWeekDoneText,
  teamWeekEndedKey,
  teamWeekGroups,
  teamWeekGroupTitle,
  teamWeekItemText,
  teamWeekLessOf,
  teamWeekRowMessage,
  teamWeekRowPlace,
  teamWeekRowState,
  teamWeekRowText,
  teamWeekSectionKey,
  teamWeekTitleKey,
} from "@agenteschat/client/lib/team-week";
import { Button, Checkbox, cx, Icon, type IconName, MessageLookContext, Popover } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useContext, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { isReviewing, ProposalAction, proposalOutcome } from "@/components/ChatCards";
import { useOrg } from "@/components/org-context";
import { RequestFoot, WaitMark } from "@/components/RequestCard";
import { RequestDockProvider } from "@/components/RequestDock";
import { CardApproval } from "@/components/RightHandApprovalsCard";
import { TeamWeekSchedule } from "@/components/TeamWeekSchedule";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import "./team-week.css";

const NANO = 1_000_000_000;

/** The names a row's words need, from the reader's directory. */
export function useTeamWeekNames(): TeamWeekNames {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id).data ?? [];
  const modelLabel = useModelLabel();
  return {
    agent: (id) => (id ? dir.anyAgent(id)?.name : undefined) ?? t("channel.unknownAgent"),
    handle: (id) => (id ? (dir.anyAgent(id)?.handle ?? null) : null),
    channel: (id) => channels.find((c) => c.id === id)?.name ?? "…",
    usd: (n) => formatUsd(i18n.language, Math.round(n / NANO)),
    join: (names) => joinNames(names, t),
    since: (iso) => clockAt(i18n.language, iso),
    model: (id) => modelLabel(id) ?? id,
  };
}

/**
 * Lodi's weekly card (ADR 0137 §9) in the admin's DM. A row that opens a
 * place (approvals, what waits on its reader, an agent that stopped) is one tap with a chevron. A fix to an agent's
 * settings is the agents' own to weigh and apply (ADR 0219): its row says how it ended, with Undo. Every other row is a
 * suggestion, marked as the card shows and grouped under its agent's face; the footer's one button applies the marked
 * ones, each as whoever clicks through its own card's path (a routine, a message), and the day and hour sit at its
 * end. The day's card (ADR 0177 §2) is the same, led by what waits on its reader and what is stuck.
 */
export function TeamWeekCardView({ message, card }: { message: Message; card: TeamWeekCard }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const bubbles = useContext(MessageLookContext)?.style === "bubbles";
  const dir = useDirectory(org.id);
  const names = useTeamWeekNames();
  const proposals = useCardProposals(org.id, card.proposalIds);
  const approvals = useApprovals(org.id);
  const act = useActOnTeamWeek(org.id);
  const waiting = useWaitingOnMe(org.id);
  const navigate = useNavigate();
  const toast = useToast();
  const [applying, setApplying] = useState(false);
  // Only the marks the reader changed, never saved: every other row keeps the mark it showed with.
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const locale = i18n.language;
  const lodi = dir.agents.find(isRightHand);
  const live = { proposals, approvals: approvals.data, waiting: waiting.data?.items.map((i) => i.id) };
  const states = new Map(card.rows.map((row) => [row.id, teamWeekRowState(card, row, live)]));
  const stateOf = (row: TeamWeekRow) => states.get(row.id) ?? "open";
  const isMarked = (row: TeamWeekRow) => marks[row.id] ?? markedAtFirst(row);
  // A fix to an agent's settings is a proposal the agents weigh and apply (ADR 0219): nothing for the reader to mark.
  const isChange = (row: TeamWeekRow) => "proposalId" in row;
  // A number the reader named is read, never applied or put off with "Agora não".
  const open = card.rows.filter((row) => stateOf(row) === "open" && !isChange(row) && row.kind !== "kpi");
  // What waits or is stuck is opened, not applied: the head counts only what the card suggests.
  const suggested = open.filter((row) => !teamWeekRowPlace(row));
  const marked = open.filter((row) => !opensPlace(row) && isMarked(row));
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  const doneText = (row: TeamWeekRow) => teamWeekDoneText(t, row, lodi?.name ?? RIGHT_HAND_DEFAULT.name);
  const params = { orgId: org.id };
  const go = (place: TeamWeekPlace) =>
    place.to === "waiting"
      ? navigate({ to: "/org/$orgId/waiting", params })
      : place.to === "task"
        ? navigate({ to: "/org/$orgId/issues/$number", params: { ...params, number: String(place.number) } })
        : place.to === "board"
          ? navigate({
              to: "/org/$orgId/dashboards/$dashboardId",
              params: { ...params, dashboardId: place.dashboardId },
            })
          : place.to === "agent"
            ? navigate({ to: "/org/$orgId/agents/$agentId", params: { ...params, agentId: place.agentId } })
            : place.to === "dm"
              ? navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { ...params, agentId: place.agentId } })
              : navigate({ to: "/org/$orgId/c/$channelId", params: { ...params, channelId: place.channelId } });
  const apply = (row: TeamWeekRow) =>
    act.mutateAsync({
      messageId: message.id,
      act: { rowId: row.id, text: teamWeekRowMessage(t, row, names, locale) },
    });
  const applyMarked = async () => {
    setApplying(true);
    try {
      for (const row of marked) await apply(row);
    } catch (e) {
      failed(e);
    } finally {
      setApplying(false);
    }
  };
  const skip = (row: TeamWeekRow) =>
    act.mutateAsync({ messageId: message.id, act: { rowId: row.id, skip: true } }).catch(failed);
  const less = (row: TeamWeekRow) =>
    act.mutateAsync({ messageId: message.id, act: { rowId: row.id, ...teamWeekLessOf(row).act } }).catch(failed);
  const ended = (row: TeamWeekRow, state: TeamWeekRowState) => t(teamWeekEndedKey(card, row, state));
  const dismissed = !!card.dismissedAt;
  // The reader's own numbers lead the card, above its counts, and stay when the rest is put away.
  const kpis = card.rows.filter((row) => row.kind === "kpi");
  const rows = card.rows.filter((row) => row.kind !== "kpi");
  const sectionKey = teamWeekSectionKey(card);
  const placeRow = (row: TeamWeekRow) => {
    const text = teamWeekRowText(t, locale, row, names, waiting.data?.items);
    const place = teamWeekRowPlace(row);
    return (
      <PlaceRow
        key={row.id}
        row={row}
        state={stateOf(row)}
        title={text.title}
        line={text.line}
        doneText={doneText(row)}
        endedText={ended(row, stateOf(row))}
        onOpen={() => {
          if (place) void go(place);
        }}
        onLess={() => less(row)}
        lessLabel={t(teamWeekLessOf(row).key)}
        busy={applying || act.isPending}
      />
    );
  };
  return (
    // A direct sibling of the message's words so the chat joins their corners and sizes the card.
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div
      className={cx("tw rq ac-msgcard", bubbles && "rq--bubble ac-msgcard--bubble")}
      role="group"
      aria-label={t(teamWeekTitleKey(card))}
    >
      <div className="rq__head ac-tailrow">
        {/* The message's own words, with its dates. */}
        <span className="rq__top-words">{serverBody(t, message.body, message.meta ?? undefined, locale)}</span>
        {suggested.length > 0 && !dismissed && (
          <span className="rq__state ac-tail">
            <WaitMark />
            {t("teamWeek.suggestions", { count: suggested.length })}
          </span>
        )}
      </div>
      {card.lead && <p className="tw__lead">{card.lead}</p>}
      {kpis.length > 0 && <div className="tw__list tw__kpis">{kpis.map(placeRow)}</div>}
      {dismissed ? (
        <p className="tw__dismissed">{t("teamWeek.dismissed")}</p>
      ) : (
        rows.length > 0 && (
          <section className="tw__sec">
            {sectionKey && <h4 className="tw__sec-t">{t(sectionKey)}</h4>}
            <div className="tw__list">
              {rows.filter(opensPlace).map(placeRow)}
              {teamWeekGroups(rows).map((group) => (
                <MarkGroup
                  key={group.agentId ?? group.rows[0]?.id}
                  agentId={group.agentId}
                  title={teamWeekGroupTitle(t, group, names)}
                >
                  {group.rows.map((row) => {
                    const text = teamWeekItemText(t, locale, row, names);
                    const item = (
                      <MarkRow
                        key={row.id}
                        message={message}
                        state={stateOf(row)}
                        title={text.title}
                        line={text.line}
                        marked={isMarked(row)}
                        onMark={(on) => setMarks((m) => ({ ...m, [row.id]: on }))}
                        change={isChange(row)}
                        proposal={proposals.find((p) => "proposalId" in row && p.id === row.proposalId)}
                        doneText={doneText(row)}
                        endedText={ended(row, stateOf(row))}
                        onSkip={skipsAlone(row) ? () => skip(row) : undefined}
                        onLess={() => less(row)}
                        applying={applying}
                        busy={applying || act.isPending}
                      />
                    );
                    // A row about no agent has no face over it: the kind's icon in the face's place.
                    return group.agentId ? (
                      item
                    ) : (
                      <div key={row.id} className="tw__alone">
                        <KindIcon row={row} />
                        {item}
                      </div>
                    );
                  })}
                </MarkGroup>
              ))}
            </div>
          </section>
        )
      )}
      <RequestFoot>
        {!dismissed && marked.length > 0 && (
          <Button
            size="sm"
            variant="primary"
            loading={applying}
            disabled={act.isPending}
            onClick={() => void applyMarked()}
          >
            {teamWeekApplyLabel(t, marked)}
          </Button>
        )}
        {!dismissed && open.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={applying}
            loading={act.isPending}
            onClick={() => act.mutate({ messageId: message.id, act: { dismiss: true } }, { onError: failed })}
          >
            {t("teamWeek.notNow")}
          </Button>
        )}
        <span className="rq__end ac-tail tw__when">
          <TeamWeekWhen period={card.period ?? "week"} />
        </span>
      </RequestFoot>
    </div>
  );
}

const kindIcon = (row: TeamWeekRow): IconName =>
  row.kind === "kpi"
    ? "chart"
    : row.kind === "unanswered" || row.kind === "waiting"
      ? "question"
      : row.kind === "stalled"
        ? "issues"
        : row.kind === "howto"
          ? "book"
          : "routines";

/** The kind's icon where a row about no agent has no face: loose, in the face's room. */
function KindIcon({ row }: { row: TeamWeekRow }) {
  return (
    <span className="tw__kind" data-kind={row.kind} aria-hidden="true">
      <Icon name={kindIcon(row)} size={16} />
    </span>
  );
}

/**
 * A row that opens a place: the face (or the kind's icon), the title and its line beside it, a chevron; the whole row
 * is the button. Approvals open under it, as the conversation draws them; the rest go where they wait. Done, it says so
 * in the line and opens nothing.
 */
function PlaceRow({
  row,
  state,
  title,
  line,
  doneText,
  endedText,
  onOpen,
  onLess,
  lessLabel,
  busy,
}: {
  row: TeamWeekRow;
  state: TeamWeekRowState;
  title: string;
  line: string;
  doneText: string;
  /** What it says once it ended another way than done. */
  endedText: string;
  onOpen: () => void;
  /** "Less of this": that kind of row stops coming to the reader ("Stop tracking" for a number they named). */
  onLess: () => Promise<unknown>;
  lessLabel: string;
  /** Anything the card sends is on its way. */
  busy: boolean;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const [showing, setShowing] = useState(false);
  const list = useId();
  const agentId = "agentId" in row ? row.agentId : null;
  const lead = agentId ? (
    <AgentAvatar agentId={agentId} name={dir.anyAgent(agentId)?.name ?? ""} size="sm" />
  ) : (
    <KindIcon row={row} />
  );
  if (state !== "open")
    return (
      <div className="tw__go" data-ended="">
        {lead}
        <span className="tw__text">
          <span className="tw__title">{title}</span>
          {state === "done" ? (
            <span className="tw__line ac-iconline" data-ok="">
              <Icon name="check" size={14} />
              <span>{doneText}</span>
            </span>
          ) : (
            <span className="tw__line">{endedText}</span>
          )}
        </span>
      </div>
    );
  const asks = row.kind === "approvals" ? row.approvalIds : null;
  return (
    <>
      <div className="tw__place">
        <Button
          variant="bare"
          className="tw__go"
          aria-expanded={asks ? showing : undefined}
          aria-controls={asks && showing ? list : undefined}
          onClick={asks ? () => setShowing((v) => !v) : onOpen}
        >
          {lead}
          <span className="tw__text">
            <span className="tw__title">{title}</span>
            <span className="tw__line">{line}</span>
          </span>
          <Icon name="chevronRight" size={16} className="tw__chev" />
        </Button>
        <span className="tw__ends">
          <LessButton onLess={onLess} busy={busy} label={lessLabel} />
        </span>
      </div>
      {asks && showing && (
        // Opened under the row that counts them, in the week's summary: none of them docks over the composer.
        <RequestDockProvider value={null}>
          <div id={list} className="tw__approvals">
            {asks.map((id) => (
              <CardApproval key={id} id={id} />
            ))}
          </div>
        </RequestDockProvider>
      )}
    </>
  );
}

/** One agent's suggestions under its face and what to call them; a row about no agent stands alone, with no head. */
function MarkGroup({
  agentId,
  title,
  children,
}: {
  agentId: string | null;
  title: string | null;
  children: ReactNode;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const head = useId();
  if (!agentId || !title) return <div className="tw__group">{children}</div>;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group of checkboxes inside a card, not a form's fieldset
    <div className="tw__group" role="group" aria-labelledby={head}>
      <div className="tw__head">
        <AgentAvatar agentId={agentId} name={dir.anyAgent(agentId)?.name ?? ""} size="sm" />
        <span id={head} className="tw__head-t">
          {title}
        </span>
      </div>
      {children}
    </div>
  );
}

/**
 * One suggestion: its round check, then its title over its line, the whole line its label. Unmarked, one the reader
 * can put away for good says "Dismiss" at its end. Ended, the check (or its room) and how it ended, with Undo
 * while its receipt allows. A fix the agents weigh and apply (`change`, ADR 0219) has no check: "Reviewing…", then
 * how it ended and why, with Undo while it may be put back.
 */
function MarkRow({
  message,
  state,
  title,
  line,
  marked,
  onMark,
  change,
  proposal,
  doneText,
  endedText,
  onSkip,
  onLess,
  applying,
  busy,
}: {
  message: Message;
  state: TeamWeekRowState;
  title: string;
  line: string;
  marked: boolean;
  onMark: (on: boolean) => void;
  /** A proposal the agents weigh and apply, never marked. */
  change: boolean;
  proposal: Proposal | undefined;
  doneText: string;
  /** What it says once it ended another way than done. */
  endedText: string;
  /** "Dismiss": puts this one suggestion away for good. Absent on a row that has none. */
  onSkip?: () => Promise<unknown>;
  /** "Less of this": that kind of row stops coming to the reader. */
  onLess: () => Promise<unknown>;
  /** The footer's button is applying the marked rows: the marks hold still meanwhile. */
  applying: boolean;
  /** Anything the card sends is on its way: "Dismiss" waits for it. */
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const actions = useAgentActions(org.id, message.channelId);
  const qc = useQueryClient();
  const toast = useToast();
  const [skipping, setSkipping] = useState(false);
  const id = useId();
  // Weighed by the agents, or put back since (a row a person applied keeps its receipt's Undo, below). Its why is at
  // most three lines and its action goes under the words (`data-stack`): beside them, a long why squeezed the words.
  if (change && (!proposal || isReviewing(proposal) || proposal.reviewed || proposal.status === "undone")) {
    const applied = proposal?.status === "accepted" && !proposal.stale;
    const why = proposal ? reviewWords(t, proposal) : null;
    return (
      <div className="tw__item" data-stack="" data-ended={proposal && !isReviewing(proposal) ? "" : undefined}>
        <div className="tw__mark">
          <span className="tw__ok">{applied && <Icon name="check" size={16} />}</span>
          <span className="tw__text">
            <span className="tw__title">{title}</span>
            <span className="tw__line" data-ok={applied || undefined}>
              {proposal ? proposalOutcome(t, proposal, me.user.id) : t("proposals.reviewing")}
            </span>
            {why && (
              <span className="tw__line tw__why" title={why}>
                {why}
              </span>
            )}
          </span>
        </div>
        <span className="tw__ends">
          {proposal && <ProposalAction p={proposal} variant="link" />}
          {state === "open" && <LessButton onLess={onLess} busy={busy} />}
        </span>
      </div>
    );
  }
  if (state === "open")
    return (
      <div className="tw__item" data-off={marked ? undefined : ""}>
        <label htmlFor={id} className="tw__mark">
          <Checkbox
            id={id}
            className="tw__check"
            checked={marked}
            onCheckedChange={onMark}
            disabled={applying}
            aria-label={title}
            aria-describedby={`${id}-line`}
          />
          <span className="tw__text">
            <span className="tw__title">{title}</span>
            <span id={`${id}-line`} className="tw__line">
              {line}
            </span>
          </span>
        </label>
        <span className="tw__ends">
          {!marked && onSkip && (
            <Button
              variant="link"
              loading={skipping}
              disabled={busy}
              onClick={() => {
                setSkipping(true);
                void onSkip().finally(() => setSkipping(false));
              }}
            >
              {t("teamWeek.skip")}
            </Button>
          )}
          <LessButton onLess={onLess} busy={busy} />
        </span>
      </div>
    );
  const receipt = proposal?.undoActionId ? message.actions?.find((a) => a.id === proposal.undoActionId) : undefined;
  const undoable =
    receipt && !receipt.undoneAt && receipt.undoableUntil && Date.parse(receipt.undoableUntil) > Date.now();
  return (
    <div className="tw__item" data-ended="">
      <div className="tw__mark">
        <span className="tw__ok">{state === "done" && <Icon name="check" size={16} />}</span>
        <span className="tw__text">
          <span className="tw__title">{title}</span>
          {state === "done" ? (
            <span className="tw__line" data-ok="">
              {receipt?.undoneAt ? t("rightHand.card.undone") : doneText}
            </span>
          ) : (
            <span className="tw__line">{endedText}</span>
          )}
        </span>
      </div>
      {undoable && (
        <Button
          variant="link"
          className="tw__end"
          loading={actions.undo.isPending}
          onClick={() =>
            actions.undo.mutate(receipt.id, {
              onSuccess: () => void qc.invalidateQueries({ queryKey: keys.agents(org.id) }),
              onError: (e) => toast.show(errorText(t, e), "error"),
            })
          }
        >
          {t("teamWeek.undo")}
        </Button>
      )}
    </div>
  );
}

/** "Less of this" at a row's end: one tap, and rows of that kind stop coming to the reader. */
function LessButton({ onLess, busy, label }: { onLess: () => Promise<unknown>; busy: boolean; label?: string }) {
  const { t } = useTranslation();
  const [going, setGoing] = useState(false);
  return (
    <Button
      variant="link"
      wrap
      loading={going}
      disabled={busy}
      onClick={() => {
        setGoing(true);
        void onLess().finally(() => setGoing(false));
      }}
    >
      {label ?? t("teamWeek.less")}
    </Button>
  );
}

/** "Every Friday at 5:00 PM · Change": when the card it sits on comes to its reader, changed in place, or stopped. */
export function TeamWeekWhen({ period }: { period: TeamWeekPeriod }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const prefs = useTeamWeekPrefs(org.id).data;
  const set = useSetTeamWeekPrefs(org.id);
  const toast = useToast();
  const admin = can(org, "administrator");
  if (!prefs) return null;
  const save = (patch: Parameters<typeof set.mutate>[0]) =>
    set.mutate(patch, { onError: (e) => toast.show(errorText(t, e), "error") });
  const locale = i18n.language;
  // A weekly card kept by someone who no longer administers: the daily one is what they get now.
  const mine = admin ? period : "day";
  return (
    <>
      <span>{teamWeekOn(prefs, mine, admin) ? teamWeekWhen(t, locale, prefs, mine) : t("teamWeek.off")}</span>
      {" · "}
      <Popover
        label={t("teamWeek.schedule.title")}
        side="top"
        align="end"
        trigger={
          <Button variant="link" className="tw__change">
            {t("teamWeek.change")}
          </Button>
        }
      >
        <div className="tw__schedule">
          <TeamWeekSchedule
            period={mine}
            prefs={prefs}
            admin={admin}
            locale={locale}
            busy={set.isPending}
            onChange={save}
          />
        </div>
      </Popover>
    </>
  );
}
