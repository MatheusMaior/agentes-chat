import {
  keys,
  type Message,
  type Proposal,
  useApplyProposal,
  useCardProposals,
  useDecideProposals,
  useModelLabel,
  useUndoProposal,
} from "@agenteschat/client";
import { upperFirst } from "@agenteschat/client/lib/format";
import {
  accessLines,
  addedWords,
  appLabel,
  type ChangedLine,
  cardHead,
  changeSentence,
  firstChange,
  messageProposalCards,
  proposalSections,
  proposalTarget,
  proposalTitle,
  proposerOf,
  settingLineText,
} from "@agenteschat/client/lib/proposals";
import { useQueryClient } from "@tanstack/react-query";
import { type ComponentRef, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Chip, DiffView, Icon, MESSAGE_CARD_X, RowAction, Text, useTheme } from "@/ui";
import { boldRuns } from "../chat/actions";
import { AskStub, useDockedHere, useInDock } from "../chat/ask-dock-parts";
import { type AskAnswer, AskButtons, AskCard, AskFoot, useAskStore } from "../chat/asks";
import { useRowGrows } from "../chat/ClippedMessage";
import { parseInline } from "../chat/logic";
import { useCardTop, useMessageCardFrame } from "../chat/look";
import { Spans } from "../chat/MessageSpans";
import { MessageText } from "../chat/MessageText";
import { IconTile } from "../connectors/ConnectorIcon";
import { useFailed } from "../routines/hooks";
import { Face } from "../shared/Face";
import { useDirectory, useMeId, useWhen } from "../shared/hooks";
import { changeBubbleWords, changesText, proposalOutcome } from "./logic";

const NO_IDS: readonly string[] = [];

/** The proposal cards an agent's message carries (`meta.memoryUpdates`, or an older `meta.proposalId`). */
export function InstructionProposals({ message: m }: { message: Message }) {
  return (
    <>
      {messageProposalCards(m.meta).map((ids) => (
        <InstructionProposalCard key={ids.join(",")} ids={ids} />
      ))}
    </>
  );
}

/**
 * What an agent made or proposed in a conversation (ADR 0092 §5, ADR 0219), as on the web: one of its bubbles, in its
 * words, in every state. The history of agents' improvements reads the same rows as cards (`ProposalRowsCard`).
 */
export function InstructionProposalCard({ ids }: { ids: string[] }) {
  const { orgId } = useOrg();
  const rows = useCardProposals(orgId, ids);
  return rows.length > 0 ? <ChangeInChat rows={rows} /> : null;
}

/**
 * A change's rows in a conversation: one bubble for those already settled, one question for those the viewer may make.
 * In the dock over the composer (`AskDock`) only the question: what is settled stays in its message.
 */
export function ChangeInChat({ rows }: { rows: Proposal[] }) {
  const inDock = useInDock();
  const ask = rows.filter((p) => p.applicable);
  const rest = rows.filter((p) => !p.applicable);
  return (
    <>
      {rest.length > 0 && !inDock ? <ChangeBubble rows={rest} /> : null}
      {ask.length > 0 ? <ChangeBubble rows={ask} /> : null}
    </>
  );
}

/**
 * The agent's bubble for one change or several said once: its sentence ("Fixed the skill <b>reports</b>", "Should I
 * change the apps of <b>Ada</b>?"), what changes under it (the new words in two lines at most, the new role, the apps),
 * then one line: the request's button when the viewer may make it, how it stands, "See the change" and Undo. A line
 * per row only when the rows ended apart, or when each changes a setting of its own. While it waits for the viewer's
 * click it is a request like any other: the line over the composer says so once it scrolls away (`ChangeProbe` tells
 * the conversation), and where requests dock over the composer it is a request's card there, a stub in its place.
 */
function ChangeBubble({ rows }: { rows: Proposal[] }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const meId = useMeId();
  const failed = useFailed();
  const decide = useDecideProposals(orgId);
  const undo = useDecideProposals(orgId);
  const card = useMessageCardFrame();
  const top = useCardTop();
  const [open, setOpen] = useState(false);
  const grows = useRowGrows();
  const agentName = (id: string) => dir.anyAgent(id)?.name || t("channel.unknownAgent");
  const {
    states,
    asking,
    made,
    undone,
    deleting,
    each,
    state,
    rows: rowSaid,
  } = changeBubbleWords(t, i18n.language, rows, meId);
  const runs = boldRuns(changeSentence(t, i18n.language, rows, agentName, asking ? "ask" : made ? "made" : "proposed"));
  const texts = proposalSections(rows).flatMap((g) => (g.kind === "text" ? [g] : []));
  const words = addedWords(texts[0]?.lines);
  const settings = rows.filter((p) => !changesText(p));
  const undoable = rows.filter((p) => p.undoable);
  const kinds = new Set(rows.map((p) => p.target.type)).size;
  const rowName = (p: Proposal) =>
    kinds > 1
      ? upperFirst(proposalTarget(t, p, agentName, org ?? ""), i18n.language)
      : p.target.type === "skill"
        ? p.target.name
        : agentName(p.agentId);
  const undoThese = (ids: string[]) => undo.mutate({ undo: ids }, { onError: failed });
  const seeing = texts.length > 0;
  const undoing = !each && undoable.length > 0;
  const tone = undone ? "muted" : "ink";
  const first = rows[0] as Proposal;
  const store = useAskStore();
  const inDock = useInDock();
  const askIds = asking ? rows.map((p) => p.id) : NO_IDS;
  const dockedHere = useDockedHere(store, askIds, asking && !inDock && store !== null);
  const slot = useRef<ComponentRef<typeof View>>(null);
  // Waiting for the viewer in its message, it tells the conversation where it is (in the dock its card does).
  useLayoutEffect(() => {
    const view = slot.current;
    if (!store || !view || !asking || inDock || dockedHere) return;
    return store.register(first.id, view);
  }, [store, first.id, asking, inDock, dockedHere]);
  const make = () =>
    decide.mutate({ accept: rows.map((p) => p.id) }, { onSuccess: () => store?.settle(first.id), onError: failed });
  // Dismiss beside it, as on the web: a change nobody wants never stays waiting on them.
  const dismiss = () =>
    decide.mutate({ refuse: rows.map((p) => p.id) }, { onSuccess: () => store?.settle(first.id), onError: failed });
  const makeLabel = t(deleting ? "rightHand.remove.deleteNow" : "proposals.makeChange");
  const sentence = (
    <Text variant="small" tone={tone}>
      {runs.map((r, i) =>
        r.bold ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's runs never move
          <Text key={i} variant="small" tone={tone} style={styles.bold}>
            {r.text}
          </Text>
        ) : (
          r.text
        ),
      )}
    </Text>
  );
  // What changes, under the sentence: the new words, the settings' values, or a line per row.
  const changes = (
    <>
      {words ? (
        <Text variant="footnote" tone="muted" numberOfLines={2} style={words.gone ? styles.struck : undefined}>
          <Spans inline={parseInline(words.text)} />
        </Text>
      ) : null}
      {deleting ? (
        <Text variant="footnote" tone="muted">
          {t("rightHand.remove.deleteHelp")}
        </Text>
      ) : null}
      {!each && !deleting
        ? settings.map((p) => (
            <View key={p.id} style={p.target.type === "agent_access" ? styles.set : undefined}>
              <SettingChange p={p} />
            </View>
          ))
        : null}
      {each ? (
        <View style={styles.rows}>
          {rows.map((p, i) => (
            <View key={p.id}>
              <View style={styles.rowLine}>
                <Text variant="footnote" tone="muted" style={styles.rowWords}>
                  <Text variant="footnote" tone="ink" style={styles.bold}>
                    {rowName(p)}
                  </Text>
                  {rowSaid[i] ? (
                    <>
                      {" · "}
                      <Text variant="footnote" tone={states[i] === "made" ? "ok" : "muted"}>
                        {rowSaid[i]}
                      </Text>
                    </>
                  ) : null}
                  {p.undoable ? " ·" : null}
                </Text>
                {p.undoable ? (
                  <RowAction label={t("proposals.undo")} disabled={undo.isPending} onPress={() => undoThese([p.id])} />
                ) : null}
              </View>
              {!changesText(p) && !deleting ? <SettingChange p={p} /> : null}
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
  const diff = open ? (
    <View style={styles.diff}>
      <Diffs lines={texts.map((g) => g.lines)} />
    </View>
  ) : null;
  if (dockedHere && store) return <AskStub store={store} ids={askIds} />;
  if (inDock)
    // Over the composer, a request's card as every other there: the agent's face and "Proposes a change" over the
    // sentence and what changes, its one button last.
    return (
      <AskCard
        id={first.id}
        dockIds={askIds}
        kind="proposal"
        agentId={proposerOf(first)}
        waitsFor="you"
        lead=""
        body={
          <View>
            {sentence}
            {changes}
            {seeing ? (
              <View style={[styles.foot, styles.onEdge]}>
                <RowAction label={t("ask.seeChange")} onPress={() => setOpen(!open)} />
              </View>
            ) : null}
            {diff}
          </View>
        }
        foot={
          <AskFoot>
            <AskButtons
              request
              primary={
                <Button
                  variant="primary"
                  size="ask"
                  label={makeLabel}
                  loading={decide.isPending && Boolean(decide.variables?.accept)}
                  disabled={decide.isPending}
                  onPress={make}
                />
              }
              secondary={
                <Button
                  variant="secondary"
                  size="ask"
                  label={t("rightHand.card.dismiss")}
                  loading={decide.isPending && Boolean(decide.variables?.refuse)}
                  disabled={decide.isPending}
                  onPress={dismiss}
                />
              }
            />
          </AskFoot>
        }
      />
    );
  return (
    <View ref={slot} collapsable={false} style={top}>
      <View style={[styles.bubble, card.style]}>
        {sentence}
        {changes}
        {asking || state || seeing || undoing ? (
          // Led by an action's words, the line starts on the sentence's edge (RowAction pads its word 4 each side).
          <View style={[styles.foot, asking ? styles.asks : null, !asking && !state ? styles.onEdge : null]}>
            {asking ? (
              <Button
                variant="primary"
                size="ask"
                label={makeLabel}
                loading={decide.isPending && Boolean(decide.variables?.accept)}
                disabled={decide.isPending}
                onPress={make}
              />
            ) : null}
            {asking ? (
              <RowAction label={t("rightHand.card.dismiss")} disabled={decide.isPending} onPress={dismiss} />
            ) : null}
            {state ? (
              <Text variant="footnote" tone="muted" style={styles.state}>
                {state}
              </Text>
            ) : null}
            {seeing ? (
              <RowAction
                label={t("ask.seeChange")}
                onPress={() => {
                  grows?.(!open);
                  setOpen(!open);
                }}
              />
            ) : null}
            {undoing ? (
              <RowAction
                label={t("proposals.undo")}
                disabled={undo.isPending}
                onPress={() => undoThese(undoable.map((p) => p.id))}
              />
            ) : null}
          </View>
        ) : null}
        {diff}
      </View>
    </View>
  );
}

/** The card for rows already read (the history of agents' improvements reads them all at once, not one per card). */
export function ProposalRowsCard({ id, rows }: { id: string; rows: Proposal[] }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory();
  const when = useWhen();
  const { colors } = useTheme();
  const meId = useMeId();
  const [first] = rows;
  if (!first) return null;
  const agentName = (agentId: string) => dir.anyAgent(agentId)?.name || t("channel.unknownAgent");
  const orgName = org?.name ?? "";
  const head = cardHead(t, rows, agentName(proposerOf(first)), agentName, org ?? orgName);
  const runs = boldRuns(t(head.key, head.values) as string);
  const many = rows.length > 1;
  const reviewing = rows.some((p) => proposalOutcome(t, p, meId).reviewing);
  const rowList = (list: Proposal[]) => (
    <>
      {list.map((p) => {
        const name = p.target.type === "org_context" ? orgName : agentName(p.agentId);
        const outcome = proposalOutcome(t, p, meId);
        return (
          <View key={p.id} style={styles.row}>
            <View style={styles.line}>
              {p.target.type === "org_context" ? (
                <Icon name="members" size={24} color={colors.ink2} />
              ) : (
                <Face who={{ type: "agent", id: p.agentId }} size={24} live={false} />
              )}
            </View>
            <View style={styles.fill}>
              <View style={styles.line}>
                <Text variant="body" style={styles.bold} numberOfLines={1}>
                  {name}
                </Text>
              </View>
              <SettingChange p={p} />
              <Text variant="footnote" tone="muted">
                {outcome.words}
              </Text>
              <ReviewWhy why={outcome.why} />
              {/* Under the words, at their start: never beside them (`row`). */}
              {p.undoable ? <UndoProposal id={p.id} row /> : p.applicable ? <ApplyProposal id={p.id} row /> : null}
            </View>
          </View>
        );
      })}
    </>
  );
  const groups = proposalSections(rows);
  const texts = groups.flatMap((g) => (g.kind === "text" && g.lines.length > 0 ? [g] : []));
  const firstLine = firstChange(texts[0]?.lines);
  const change =
    texts.length > 0 ? { label: t("ask.seeChange"), content: <Diffs lines={texts.map((g) => g.lines)} /> } : null;
  const only = many ? undefined : first;
  // One row: how it ended where a request's decision would be, the review's why under it, and Undo. Several: each row
  // says it on its own line, and the card's foot stays empty.
  const single = only ? proposalOutcome(t, only, meId) : null;
  const answer: AskAnswer | null =
    only && single && !single.reviewing
      ? {
          done: single.applied,
          words: single.words,
          time: single.at ? when.short(single.at) : undefined,
          note: single.why,
          actions: only.undoable ? (
            <UndoProposal id={only.id} />
          ) : only.applicable ? (
            <ApplyProposal id={only.id} />
          ) : null,
        }
      : null;
  return (
    <AskCard
      id={id}
      kind="proposal"
      agentId={proposerOf(first)}
      waitsFor={reviewing ? t("mobile.proposals.reviewing") : null}
      answer={answer}
      ended={many && !reviewing}
      lead={only ? proposalTitle(t, only, org ?? orgName, agentName) : runs.map((r) => r.text).join("")}
      well={
        only
          ? {
              tile: <IconTile name={only.target.type === "agent_access" ? "bolt" : "file"} size={20} bare />,
              // Written to follow "propõe ·", lowercase in most languages: a title starts with a capital.
              title: upperFirst(proposalTarget(t, only, agentName, org ?? orgName), i18n.language),
              detail:
                only.target.type === "agent_role"
                  ? t("proposals.roleLine", { from: only.before, to: only.after })
                  : firstLine?.text,
              more: change,
            }
          : firstLine
            ? { tile: <IconTile name="file" size={20} bare />, title: firstLine.text, more: change }
            : null
      }
      body={
        only ? (
          only.target.type === "agent_access" ? (
            <SettingChange p={only} />
          ) : undefined
        ) : (
          rowList(groups.flatMap((g) => g.rows))
        )
      }
    />
  );
}

/**
 * A row's review line under how it ended, at most `WHY_LINES` lines: the whole of it shows with the change alone (its
 * card in Agent improvements, where the line is the card's note).
 */
export const WHY_LINES = 3;

export function ReviewWhy({ why }: { why: string | null }) {
  return why ? (
    <Text variant="footnote" tone="faint" numberOfLines={WHY_LINES}>
      {why}
    </Text>
  ) : null;
}

/**
 * Undo on a change that was applied (ADR 0219), by whoever may make it: the row comes back undone, and the agents are
 * read again (what it put back). `row`: the word under a row's words, at their start (`styles.under`); else the card's
 * words.
 */
export function UndoProposal({ id, row = false }: { id: string; row?: boolean }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const qc = useQueryClient();
  const failed = useFailed();
  const undo = useUndoProposal(orgId);
  const onPress = () =>
    undo.mutate(id, {
      onSuccess: () => void qc.invalidateQueries({ queryKey: keys.agents(orgId) }),
      onError: failed,
    });
  return row ? (
    <View style={styles.under}>
      <RowAction strong label={t("teamWeek.undo")} disabled={undo.isPending} onPress={onPress} />
    </View>
  ) : (
    <Button variant="text" size="card" label={t("rightHand.card.undo")} loading={undo.isPending} onPress={onPress} />
  );
}

/**
 * "Make the change" on one not made yet, by whoever may make it: made as them, the row then reads applied by them. `row`: the word under a row's words, at their start (`styles.under`); else the card's words.
 */
export function ApplyProposal({ id, row = false }: { id: string; row?: boolean }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const failed = useFailed();
  const apply = useApplyProposal(orgId);
  const onPress = () => apply.mutate(id, { onError: failed });
  return row ? (
    <View style={styles.under}>
      <RowAction strong label={t("proposals.makeChange")} disabled={apply.isPending} onPress={onPress} />
    </View>
  ) : (
    <Button variant="text" size="card" label={t("proposals.makeChange")} loading={apply.isPending} onPress={onPress} />
  );
}

/** What "See the change" opens: each change once. */
function Diffs({ lines }: { lines: ChangedLine[][] }) {
  return (
    <>
      {lines.map((l) => (
        <ProseDiff key={l.map((x) => x.text).join("\n")} lines={l} />
      ))}
    </>
  );
}

/** A change to instructions or the context as the web draws it: Markdown blocks, added on green, removed on red. */
function ProseDiff({ lines }: { lines: ChangedLine[] }) {
  const { t } = useTranslation();
  return (
    <DiffView
      prose
      lines={lines}
      render={(text, kind) => <MessageText body={text} small muted={kind === "del"} selectable={false} />}
      folded={(count) => t("proposals.sameLines", { count })}
    />
  );
}

/** What a row that is no text changes: "Função: Dev → Revisora", a setting's values, or a chip per app on or off. */
function SettingChange({ p }: { p: Proposal }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const modelLabel = useModelLabel();
  if (p.target.type === "agent_role")
    return (
      <Text variant="footnote" tone="muted">
        {t("proposals.roleLine", { from: p.before, to: p.after })}
      </Text>
    );
  if (p.target.type === "agent_settings")
    return (p.settings ?? []).map((l) => {
      const line = settingLineText(t, i18n.language, l, {
        model: (id) => modelLabel(id) ?? id,
        person: (id) => dir.memberById.get(id)?.name,
        channel: () => undefined,
        role: () => undefined,
      });
      return (
        <Text key={`${l.field}:${line.field}`} variant="footnote" tone="muted">
          {`${line.field}: ${line.from} → ${line.to}`}
        </Text>
      );
    });
  if (p.target.type !== "agent_access") return null;
  return (
    <View style={styles.chips}>
      {accessLines(p.access).map((l) => (
        <Chip
          key={l.id}
          icon={l.on ? "plus" : "x"}
          label={t(l.on ? "proposals.accessOn" : "proposals.accessOff", { app: appLabel(t, l) })}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  /** A row's first line: the face and the name sit centered on it. */
  line: { minHeight: 28, justifyContent: "center" },
  fill: { flex: 1, minWidth: 0, gap: 4 },
  bold: { fontWeight: "600" },
  /** The agent's bubble of a change: the message card's frame (`useMessageCardFrame`), so the bubbles' own shape. */
  bubble: { alignSelf: "flex-start", maxWidth: "100%", paddingVertical: 12, paddingHorizontal: MESSAGE_CARD_X },
  /** The apps turned on and off stand clear of the sentence. */
  set: { marginTop: 8 },
  rows: { marginTop: 4 },
  /** "Atlas · Applied by Ada · Undo": as tall as the action's row, so every row is. */
  rowLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", minHeight: 32 },
  rowWords: { flexShrink: 1 },
  /** The quiet line: the request's button, how it stands, "See the change" and Undo, wrapping on a narrow phone. */
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, marginTop: 4 },
  /** A request's decision: the button clear of the words, the next action 8 from it (`AskButtons`). */
  asks: { marginTop: 12, columnGap: 8 },
  /** Led by an action's words: their ink on the sentence's edge. */
  onEdge: { marginLeft: -4 },
  state: { flexShrink: 1 },
  diff: { marginTop: 8 },
  struck: { textDecorationLine: "line-through" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  /**
   * A row's action under its words, at their start: its word's ink on their edge (RowAction pads the word 4 each side).
   * Beside them it took half the row, and a long why wrapped every two or three words.
   */
  under: { alignSelf: "flex-start", marginLeft: -4 },
});
