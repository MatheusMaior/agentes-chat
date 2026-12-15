import {
  type Message,
  type Proposal,
  useActOnTeamWeek,
  useApprovals,
  useCardProposals,
  useChannels,
  useModelLabel,
  useTeamWeekPrefs,
  useWaitingOnMe,
} from "@agenteschat/client";
import { clockAt, formatUsd, joinNames } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { teamWeekOn, teamWeekWhen } from "@agenteschat/client/lib/right-hand-prefs";
import {
  markedAtFirst,
  opensPlace,
  skipsAlone,
  type TeamWeekCard,
  type TeamWeekNames,
  type TeamWeekRow,
  type TeamWeekRowState,
  teamWeekApplyLabel,
  teamWeekCardOf,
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
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn, LayoutAnimationConfig } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import {
  Button,
  Disclosure,
  Icon,
  type IconName,
  LineIcon,
  PressScale,
  ROW_MARK,
  RowAction,
  Text,
  TOUCH,
  textLineOf,
  useReducedMotion,
} from "@/ui";
import { listRowBand, pastTwoLines } from "@/ui/list-row";
import { router } from "@/ui/navigation";
import { CHAT_CARD_EDGES } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { useFontScale } from "@/ui/text-scale";
import { leadBox } from "@/ui/type-scale";
import { ApplyProposal, ReviewWhy, UndoProposal } from "../agents/InstructionProposalCard";
import { proposalOutcome } from "../agents/logic";
import { useCardTop, useMessageCardFrame } from "../chat/look";
import { chatHref } from "../links/logic";
import { useFailed } from "../routines/hooks";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useMeId } from "../shared/hooks";
import { teamWeekControls } from "./logic";
import { openRightHandSettings } from "./SettingsScreen";

const NANO = 1_000_000_000;
const ANDROID = Platform.OS === "android";
/** An agent's face beside its rows. */
const FACE = 32;
/** A place's kind icon, where a face would be (a row about no agent). */
const KIND_ICON = 18;
/** The face and its gap: where a group's words start, so each of its marks starts there too. */
const INDENT = FACE + 10;
/** A suggestion's round mark. */
const TICK = 22;
/** How far a row's press reaches into the gaps around it: a finger's target, laid out at the words' height. */
const REACH = 6;
/** A row applied while the card shows fades into its done line (one done before it mounts just shows). */
const DONE_IN = FadeIn.duration(160);

/** One of Lodi's own fixes: a settings proposal its review applies or leaves out (ADR 0219). */
type FixRowData = Extract<TeamWeekRow, { proposalId: string }>;
const isFix = (row: TeamWeekRow): row is FixRowData => "proposalId" in row;

/**
 * Lodi's weekly card (ADR 0137 §9), as on the web. A
 * row that opens a place (approvals to decide, what waits on the reader, an agent that stopped) opens it on a tap;
 * Lodi's own fixes (a budget, a channel, a model, archiving an agent) are its review's to apply (ADR 0219), so each
 * says how that went, with Undo; every other suggestion comes marked, under its agent's face, and the card's one
 * button applies the marked ones as whoever taps. "Not now", and the day and hour, changed in Settings › Lodi. The
 * day's card (ADR 0177 §2) is led by what waits on its reader and what is stuck.
 */
export function TeamWeek({ message: m }: { message: Message }) {
  const card = m.author.type === "agent" ? teamWeekCardOf(m.meta) : null;
  // A fix done while the card shows fades into its done line; one done before it mounts just shows.
  return card ? (
    <LayoutAnimationConfig skipEntering>
      <WeekCard message={m} card={card} />
    </LayoutAnimationConfig>
  ) : null;
}

function WeekCard({ message, card }: { message: Message; card: TeamWeekCard }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const c = useColors();
  const cardTop = useCardTop();
  const frame = useMessageCardFrame();
  const edges = frame.bubble ? CHAT_CARD_EDGES.bubbles : CHAT_CARD_EDGES.lines;
  const dir = useDirectory();
  const channels = useChannels(orgId).data ?? [];
  const proposals = useCardProposals(orgId, card.proposalIds);
  const approvals = useApprovals(orgId);
  const act = useActOnTeamWeek(orgId);
  const prefs = useTeamWeekPrefs(orgId).data;
  const waiting = useWaitingOnMe(orgId);
  const admin = can(org, "administrator");
  // A weekly card kept by someone who no longer administers: the daily one is what they get now.
  const period = admin ? (card.period ?? "week") : "day";
  const failed = useFailed();
  const modelLabel = useModelLabel();
  const [applying, setApplying] = useState(false);
  // The reader's changes to the card's first marks, by row id: this card's own state, never saved.
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const locale = i18n.language;
  const names: TeamWeekNames = {
    agent: (id) => (id ? dir.anyAgent(id)?.name : undefined) ?? t("channel.unknownAgent"),
    handle: (id) => (id ? (dir.anyAgent(id)?.handle ?? null) : null),
    channel: (id) => channels.find((ch) => ch.id === id)?.name ?? "…",
    usd: (n) => formatUsd(locale, Math.round(n / NANO)),
    join: (list) => joinNames(list, t),
    since: (iso) => clockAt(locale, iso),
    model: (id) => modelLabel(id) ?? id,
  };
  const rows = card.rows.map((row) => ({
    row,
    state: teamWeekRowState(card, row, {
      proposals,
      approvals: approvals.data,
      waiting: waiting.data?.items.map((i) => i.id),
    }),
  }));
  const stateOf = new Map(rows.map((r) => [r.row.id, r.state] as const));
  // Lodi's fixes are never the reader's to apply (ADR 0219): what is open is the rest.
  // A number the reader named is read, never applied or put off with "Agora não".
  const open = rows.filter((r) => r.state === "open" && !isFix(r.row) && r.row.kind !== "kpi");
  const isMarked = (row: TeamWeekRow) => marks[row.id] ?? markedAtFirst(row);
  // What the card's one button applies: the open suggestions still marked.
  const marked = open.filter((r) => !opensPlace(r.row) && isMarked(r.row)).map((r) => r.row);
  // What waits or is stuck is opened, not applied: the head counts only what the card suggests.
  const suggested = open.filter((r) => !teamWeekRowPlace(r.row));
  // The reader's own numbers lead the card, above its counts, and stay when the rest is put away.
  const kpis = card.rows.filter((row) => row.kind === "kpi");
  const places = card.rows.filter((row) => opensPlace(row) && row.kind !== "kpi");
  const groups = teamWeekGroups(card.rows);
  const sectionKey = teamWeekSectionKey(card);
  const dismissed = !!card.dismissedAt;
  const lodi = dir.agents.find(isRightHand);
  const lodiName = lodi?.name ?? "Lodi";
  const apply = async (row: TeamWeekRow) => {
    const place = teamWeekRowPlace(row);
    if (place)
      router.push(
        (place.to === "waiting"
          ? "/activity"
          : place.to === "task"
            ? `/issues/${place.number}`
            : place.to === "board"
              ? `/board/${place.dashboardId}`
              : place.to === "agent"
                ? `/agent/${place.agentId}`
                : chatHref(place.channelId)) as never,
      );
    else if (row.kind === "approvals") {
      const next = row.approvalIds.find((id) => approvals.data?.find((a) => a.id === id)?.status === "pending");
      router.push(`/approval/${next ?? row.approvalIds[0]}` as never);
    } else
      await act.mutateAsync({
        messageId: message.id,
        act: { rowId: row.id, text: teamWeekRowMessage(t, row, names, locale) },
      });
  };
  const less = (row: TeamWeekRow) =>
    act.mutateAsync({ messageId: message.id, act: { rowId: row.id, ...teamWeekLessOf(row).act } }).catch(failed);
  const ended = (row: TeamWeekRow) => t(teamWeekEndedKey(card, row, stateOf.get(row.id) ?? "open"));
  const applyAll = async () => {
    setApplying(true);
    try {
      for (const row of marked) await apply(row);
    } catch (e) {
      failed(e);
    } finally {
      setApplying(false);
    }
  };
  return (
    // Its week ("How the team's week went, Oct 28 to Nov 3") is the message's text, above.
    <View style={cardTop}>
      {frame.face}
      <View style={[styles.card, frame.style, { paddingHorizontal: edges.x, paddingTop: edges.y }]}>
        <View style={styles.head}>
          <Text variant="cardKind">{t(teamWeekTitleKey(card))}</Text>
          {suggested.length > 0 && !dismissed ? (
            <Text variant="footnote" style={[styles.semibold, { color: c.amber }]}>
              {t("teamWeek.suggestions", { count: suggested.length })}
            </Text>
          ) : null}
        </View>
        {card.lead ? (
          <Text variant="subhead" tone="ink" style={styles.weekLead}>
            {card.lead}
          </Text>
        ) : null}
        {kpis.length > 0 ? (
          <View style={styles.kpis}>
            {kpis.map((row, i) => {
              const text = teamWeekRowText(t, locale, row, names);
              return (
                <PlaceRow
                  key={row.id}
                  divider={i > 0}
                  row={row}
                  state={stateOf.get(row.id) ?? "open"}
                  title={text.title}
                  line={text.line}
                  action={text.action}
                  doneText={teamWeekDoneText(t, row, lodiName)}
                  endedText={ended(row)}
                  onOpen={() => void apply(row).catch(failed)}
                  onLess={() => less(row)}
                  lessLabel={t(teamWeekLessOf(row).key)}
                  busy={applying || act.isPending}
                />
              );
            })}
          </View>
        ) : null}
        {dismissed ? (
          <Text variant="footnote" tone="muted" style={styles.section}>
            {t("teamWeek.dismissed")}
          </Text>
        ) : places.length + groups.length > 0 ? (
          <View style={sectionKey ? styles.section : styles.single}>
            {sectionKey ? <Text variant="cardKind">{t(sectionKey)}</Text> : null}
            {places.map((row, i) => {
              const text = teamWeekRowText(t, locale, row, names, waiting.data?.items);
              return (
                <PlaceRow
                  key={row.id}
                  divider={i > 0}
                  row={row}
                  state={stateOf.get(row.id) ?? "open"}
                  title={text.title}
                  line={text.line}
                  action={text.action}
                  doneText={teamWeekDoneText(t, row, lodiName)}
                  endedText={ended(row)}
                  onOpen={() => void apply(row).catch(failed)}
                  onLess={() => less(row)}
                  busy={applying || act.isPending}
                />
              );
            })}
            {groups.map((group, i) => (
              // A hairline between groups, as between rows that open a place; none inside a group.
              <View
                key={group.agentId ?? group.rows[0]?.id}
                style={[styles.group, places.length + i > 0 && [styles.divided, { borderTopColor: c.line2 }]]}
              >
                {group.agentId ? (
                  <View style={styles.groupHead}>
                    <AgentFace agentId={group.agentId} size={FACE} live={false} />
                    <Text variant="subhead" style={[styles.semibold, styles.fill]}>
                      {teamWeekGroupTitle(t, group, names)}
                    </Text>
                  </View>
                ) : null}
                {group.rows.map((row) => {
                  const text = teamWeekItemText(t, locale, row, names);
                  if (isFix(row))
                    return (
                      <FixRow
                        key={row.id}
                        message={message}
                        row={row}
                        state={stateOf.get(row.id) ?? "open"}
                        lead={!group.agentId}
                        title={text.title}
                        line={text.line}
                        endedText={ended(row)}
                        proposal={proposals.find((p) => p.id === row.proposalId)}
                        onLess={() => less(row)}
                        busy={applying || act.isPending}
                      />
                    );
                  return (
                    <MarkRow
                      key={row.id}
                      row={row}
                      state={stateOf.get(row.id) ?? "open"}
                      lead={!group.agentId}
                      marked={isMarked(row)}
                      title={text.title}
                      line={text.line}
                      doneText={teamWeekDoneText(t, row, lodiName)}
                      endedText={ended(row)}
                      onLess={() => less(row)}
                      applying={applying}
                      busy={applying || act.isPending}
                      onToggle={() => setMarks((m) => ({ ...m, [row.id]: !(m[row.id] ?? markedAtFirst(row)) }))}
                      onSkip={
                        skipsAlone(row)
                          ? () =>
                              act
                                .mutateAsync({ messageId: message.id, act: { rowId: row.id, skip: true } })
                                .catch(failed)
                          : undefined
                      }
                    />
                  );
                })}
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.foot}>
          {/* What the marked rows do, in one tap: gone once nothing open is left marked. */}
          {!dismissed && marked.length > 0 ? (
            <Button
              variant="primary"
              wide
              label={teamWeekApplyLabel(t, marked)}
              loading={applying}
              onPress={() => void applyAll()}
            />
          ) : null}
          <View style={styles.controls}>
            {!dismissed && open.length > 0 ? (
              <RowAction
                label={t("teamWeek.notNow")}
                disabled={applying || act.isPending}
                onPress={() => act.mutate({ messageId: message.id, act: { dismiss: true } }, { onError: failed })}
              />
            ) : null}
            {prefs ? (
              <PressScale
                fill={false}
                accessibilityRole="button"
                onPress={openRightHandSettings}
                hitSlop={{ left: 8, right: 8 }}
                style={styles.when}
                contentStyle={styles.whenContent}
              >
                <Text variant="footnote" tone="muted">
                  {teamWeekOn(prefs, period, admin) ? teamWeekWhen(t, locale, prefs, period) : t("teamWeek.off")}
                  {" · "}
                  <Text variant="footnote" tone="ink" style={styles.semibold}>
                    {t("teamWeek.change")}
                  </Text>
                </Text>
              </PressScale>
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
}

/** What leads a row about no agent, where a face would be: its kind's icon. */
const kindIcon = (row: TeamWeekRow): IconName =>
  row.kind === "kpi" ? "chart" : row.kind === "unanswered" ? "help" : row.kind === "stalled" ? "issue" : "clock";

/**
 * A row that opens where it is (approvals, what waits on the reader, an agent that stopped): one tap on the whole
 * row, a chevron at its end and no button. Once done, the check and what was done in its line's place. Exported for
 * the preview's rows (`app/preview/kit/rows`).
 *
 * Its title and its line both wrap whole, so nothing stands on their middle: the face (or the kind's icon) stands on
 * their first lines as a list's rows have it (`listRowBand`: a face's top with the title's line, an icon on its
 * middle) and the chevron on the title's line. Android's are centred on two lines and at the top past them.
 */
export function PlaceRow({
  divider,
  row,
  state,
  title,
  line,
  action,
  doneText,
  endedText,
  onOpen,
  onLess,
  lessLabel,
  busy = false,
}: {
  /** A hairline above it: every row but the section's first. */
  divider: boolean;
  row: TeamWeekRow;
  state: TeamWeekRowState;
  title: string;
  line: string;
  /** Where the tap goes ("Open conversation"), read after the row's words. */
  action: string;
  doneText: string;
  /** What it says once it ended another way than done. Absent: "Dismissed" or "No longer applies". */
  endedText?: string;
  onOpen: () => void;
  /** "Less of this", under its words: that kind of row stops coming to the reader. Absent: none. */
  onLess?: () => Promise<unknown>;
  /** Its words when not "Less of this" ("Stop tracking" for a number the reader named). */
  lessLabel?: string;
  /** Anything the card sends is on its way. */
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const agentId = "agentId" in row ? row.agentId : null;
  const fontScale = useFontScale();
  const titleLine = textLineOf("subhead", fontScale);
  const lineHeight = textLineOf("footnote", fontScale).height;
  const twoLine = titleLine.height + lineHeight;
  // Android reads how tall the words came out (a title or a line that wraps).
  const [pastTwo, setPastTwo] = useState(false);
  const measure = ANDROID
    ? { onLayout: (e: LayoutChangeEvent) => setPastTwo(pastTwoLines(e.nativeEvent.layout.height, twoLine, lineHeight)) }
    : {};
  const band = {
    maxHeight: listRowBand(os, agentId ? FACE : KIND_ICON, { title: titleLine, twoLine, lines: pastTwo ? 3 : 2 }),
  };
  const lead = (
    <View style={[styles.lead, styles.leadBand, band]}>
      {agentId ? (
        <AgentFace agentId={agentId} size={FACE} live={false} />
      ) : (
        // What waits on the reader in amber, as its number above.
        <Icon name={kindIcon(row)} size={KIND_ICON} color={row.kind === "waiting" ? c.amber : c.muted} />
      )}
    </View>
  );
  return (
    // The hairline stays out of the press, so it never scales with it.
    <View style={divider ? [styles.divided, { borderTopColor: c.line2 }] : null}>
      {state === "open" ? (
        <PressScale
          to={0.98}
          fill={false}
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${line}`}
          accessibilityHint={action}
          onPress={onOpen}
          style={styles.placeReach}
          contentStyle={styles.place}
        >
          {lead}
          <View style={styles.fill} {...measure}>
            <Text variant="subhead" style={styles.semibold}>
              {title}
            </Text>
            <Text variant="footnote" tone="muted">
              {line}
            </Text>
          </View>
          {/* iOS's chevron (Android marks none, and an empty box would still take the row's gap). */}
          {ANDROID ? null : (
            <View style={[styles.onFirst, leadBox(titleLine, ROW_MARK.disclosure)]}>
              <Disclosure color={c.faint} />
            </View>
          )}
        </PressScale>
      ) : null}
      {state === "open" && onLess ? (
        <View style={styles.placeLess}>
          <LessAction onLess={onLess} busy={busy} label={lessLabel} />
        </View>
      ) : null}
      {state === "open" ? null : (
        <View style={[styles.placeReach, styles.place]}>
          {lead}
          <View style={styles.fill} {...measure}>
            <Text variant="subhead" tone="muted" style={styles.semibold}>
              {title}
            </Text>
            {state === "done" ? (
              <Animated.View entering={reduced ? undefined : DONE_IN} style={styles.line}>
                <LineIcon name="check" size={13} color={c.ok} variant="footnote" />
                <Text variant="footnote" tone="ok" style={[styles.semibold, styles.fill]}>
                  {doneText}
                </Text>
              </Animated.View>
            ) : (
              <Text variant="footnote" tone="muted">
                {endedText ?? t(state === "gone" ? "teamWeek.gone" : "teamWeek.skipped")}
              </Text>
            )}
          </View>
        </View>
      )}
    </View>
  );
}

/** "Less of this": one tap, and rows of that kind stop coming to the reader. */
function LessAction({ onLess, busy, label }: { onLess: () => Promise<unknown>; busy: boolean; label?: string }) {
  const { t } = useTranslation();
  const [going, setGoing] = useState(false);
  return (
    <RowAction
      label={label ?? t("teamWeek.less")}
      disabled={busy || going}
      onPress={() => {
        setGoing(true);
        void onLess().finally(() => setGoing(false));
      }}
    />
  );
}

/**
 * A suggestion to mark, under its agent's face: a tap anywhere on the line marks or unmarks it. Unmarked, one that can
 * be put away for good offers Dismiss; applied, it shows what was done.
 */
function MarkRow({
  row,
  state,
  lead,
  marked,
  title,
  line,
  doneText,
  endedText,
  applying,
  busy,
  onToggle,
  onSkip,
  onLess,
}: {
  row: TeamWeekRow;
  state: TeamWeekRowState;
  /** A row about no agent: no face above it, its kind's icon before its mark. */
  lead: boolean;
  marked: boolean;
  title: string;
  line: string;
  doneText: string;
  /** What it says once it ended another way than done. */
  endedText: string;
  /** The card's button is applying the marked rows: the marks hold still meanwhile. */
  applying: boolean;
  busy: boolean;
  onToggle: () => void;
  /** Dismiss: puts this one suggestion away for good. Absent on a row that has none. */
  onSkip?: () => Promise<unknown>;
  /** "Less of this": that kind of row stops coming to the reader. */
  onLess: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const [skipping, setSkipping] = useState(false);
  // The face's column, empty under a group's face: every mark starts where the group's words do.
  const indent = (
    <View style={styles.indent}>
      {lead ? <LineIcon name={kindIcon(row)} size={18} color={c.muted} variant="subhead" /> : null}
    </View>
  );
  if (state === "open")
    return (
      <View style={styles.markRow}>
        <PressScale
          to={0.98}
          fill={false}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: marked, disabled: applying }}
          accessibilityLabel={`${title}, ${line}`}
          disabled={applying}
          onPress={onToggle}
          style={styles.fill}
          contentStyle={styles.mark}
        >
          {indent}
          <Tick look={marked ? "on" : "off"} />
          <View style={styles.words}>
            <Text variant="subhead" tone={marked ? "ink" : "muted"}>
              {title}
            </Text>
            <Text variant="footnote" tone="muted">
              {line}
            </Text>
          </View>
        </PressScale>
        {/* Beside the line, not in it: its own target, and its own button for a screen reader. */}
        <View style={styles.side}>
          {!marked && onSkip ? (
            <RowAction
              label={t("teamWeek.skip")}
              disabled={busy || skipping}
              onPress={() => {
                setSkipping(true);
                void onSkip().finally(() => setSkipping(false));
              }}
            />
          ) : null}
          <LessAction onLess={onLess} busy={busy} />
        </View>
      </View>
    );
  return (
    <View style={styles.markRow}>
      <View style={[styles.fill, styles.mark]}>
        {indent}
        <Tick look={state === "done" ? "done" : "none"} />
        <View style={styles.words}>
          <Text variant="subhead" tone="muted">
            {title}
          </Text>
          {state === "done" ? (
            <Animated.View entering={reduced ? undefined : DONE_IN}>
              <Text variant="footnote" tone="ok" style={styles.semibold}>
                {doneText}
              </Text>
            </Animated.View>
          ) : (
            <Text variant="footnote" tone="muted">
              {endedText}
            </Text>
          )}
        </View>
      </View>
    </View>
  );
}

/**
 * One of Lodi's fixes, under its agent's face: never marked, as its review applies it or leaves it out (ADR 0219).
 * "Reviewing…" for the few seconds before, then how it ended with the review's why (at most three lines), and Undo
 * while the reader may put it back, or "Make the change" on one left out: under the words, at their start, never beside
 * them, where it took half the row and wrapped the words every two or three. One put back from its receipt (an older
 * card's Undo) reads undone, with nothing left to undo.
 */
function FixRow({
  message,
  row,
  state,
  lead,
  title,
  line,
  endedText,
  proposal,
  onLess,
  busy,
}: {
  message: Message;
  row: FixRowData;
  state: TeamWeekRowState;
  /** A row about no agent: no face above it, its kind's icon before its mark. */
  lead: boolean;
  title: string;
  line: string;
  /** What it says once put away ("Dismissed", or "No more of these"). */
  endedText: string;
  proposal: Proposal | undefined;
  /** "Less of this": that kind of row stops coming to the reader. */
  onLess: () => Promise<unknown>;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const meId = useMeId();
  const reduced = useReducedMotion();
  const receipt = proposal?.undoActionId ? message.actions?.find((a) => a.id === proposal.undoActionId) : undefined;
  const back = Boolean(receipt?.undoneAt);
  const outcome = proposal ? proposalOutcome(t, proposal, meId) : null;
  // Decided by a person, or overtaken, on an older card: it reads as it always did, as on the web.
  const asBefore = Boolean(proposal) && !outcome?.reviewing && !proposal?.reviewed && proposal?.status !== "undone";
  const applied = (asBefore ? state === "done" : Boolean(outcome?.applied)) && !back;
  // Put away before its review (an older card), or not read yet: the card's own words, or the suggestion's line.
  const words =
    state === "skipped"
      ? endedText
      : back
        ? t("rightHand.card.undone")
        : asBefore
          ? t(state === "done" ? "teamWeek.applied" : "teamWeek.gone")
          : (outcome?.words ?? line);
  const why = state === "skipped" || back || asBefore ? null : outcome?.why;
  return (
    <View style={styles.markRow}>
      <View style={[styles.fill, styles.mark]}>
        <View style={styles.indent}>
          {lead ? <LineIcon name={kindIcon(row)} size={18} color={c.muted} variant="subhead" /> : null}
        </View>
        <Tick look={applied ? "done" : "none"} />
        <View style={styles.words}>
          <Text variant="subhead" tone={outcome?.reviewing ? "ink" : "muted"}>
            {title}
          </Text>
          {/* Its own view per state, so the outcome fades in where "Reviewing…" was. */}
          <Animated.View
            key={outcome?.reviewing ? "reviewing" : "ended"}
            entering={reduced || outcome?.reviewing ? undefined : DONE_IN}
          >
            <Text variant="footnote" tone={applied ? "ok" : "muted"} style={applied ? styles.semibold : null}>
              {words}
            </Text>
            <ReviewWhy why={why ?? null} />
          </Animated.View>
          {/* In the words' column, under them (`row`): the whole row's width stays theirs. */}
          {proposal?.undoable && !back && state !== "skipped" ? (
            <Animated.View entering={reduced ? undefined : DONE_IN}>
              <UndoProposal id={proposal.id} row />
            </Animated.View>
          ) : proposal?.applicable && state !== "skipped" ? (
            <ApplyProposal id={proposal.id} row />
          ) : null}
          {state === "open" ? (
            <View style={styles.fixLess}>
              <LessAction onLess={onLess} busy={busy} />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

/**
 * A suggestion's mark, round, on its title's first line: filled in ink with the check in the page's color when marked
 * (as a task's criteria), a ring when not, the check in ok once applied, and nothing once it no longer applies.
 */
function Tick({ look }: { look: "on" | "off" | "done" | "none" }) {
  const c = useColors();
  const reduced = useReducedMotion();
  return (
    <LineIcon variant="subhead" size={TICK}>
      {look === "done" ? (
        <Animated.View entering={reduced ? undefined : DONE_IN} style={styles.tick}>
          <Icon name="check" size={16} weight="bold" color={c.ok} />
        </Animated.View>
      ) : (
        <View
          style={[
            styles.tick,
            look === "on" && { backgroundColor: c.ink },
            look === "off" && { borderWidth: 1.5, borderColor: c.faint },
          ]}
        >
          {look === "on" ? <Icon name="check" size={13} weight="bold" color={c.bg} /> : null}
        </View>
      )}
    </LineIcon>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderTopLeftRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
  semibold: { fontWeight: "600" },
  section: { marginTop: 16, gap: 8 },
  single: { marginTop: 8 },
  // An icon on the first line of the words beside it.
  line: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  fill: { flex: 1, minWidth: 0 },
  // 12 above the hairline (with the section's gap) and 12 under it.
  divided: { marginTop: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  // A face (or the kind's icon) beside the words, 2 above and below as laid out: on their first lines (`leadBand`).
  placeReach: { marginVertical: -REACH },
  place: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 2 + REACH },
  lead: { width: FACE, alignItems: "center" },
  // The lead's column, down the words as far as its band, the lead in the band's middle: their first lines.
  leadBand: { alignSelf: "stretch", justifyContent: "center" },
  // On the title's line, not the words' middle.
  onFirst: { alignSelf: "flex-start" },
  group: { gap: 12 },
  // Beside a face the title centres on it.
  groupHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  // Each line's press takes half the gap above and under it: the lines' targets meet, and none moves the words.
  markRow: { flexDirection: "row", alignItems: "flex-start", marginVertical: -REACH },
  mark: { flexDirection: "row", alignItems: "flex-start", paddingVertical: REACH, minHeight: TOUCH },
  indent: { width: INDENT, paddingRight: INDENT - FACE, alignItems: "center" },
  tick: { width: TICK, height: TICK, borderRadius: TICK / 2, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0, gap: 2, marginLeft: 12 },
  // 12 from the words, and the word on the card's edge: RowAction pads its word 4 each side. Its 32 share the title's
  // middle in the line's padding. "Dismiss" and "Less of this" one over the other.
  side: { marginLeft: 8, marginRight: -4, alignItems: "flex-end" },
  // A place's "Less of this", under its words on their edge (RowAction pads its word 4).
  placeLess: { flexDirection: "row", marginLeft: INDENT - 4, marginTop: REACH },
  // A fix's "Less of this", under its words on their edge.
  fixLess: { flexDirection: "row", marginLeft: -4 },
  // The week's lead, above the numbers.
  weekLead: { marginTop: 12 },
  /** The reader's own numbers, right under the head or the lead, before the counts. */
  kpis: { marginTop: 12 },
  foot: { marginTop: 12, paddingBottom: 4, gap: 8 },
  ...teamWeekControls(os),
});
