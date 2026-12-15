import { type Message, useCardProposals, useDecideProposals } from "@agenteschat/client";
import {
  type RuleChoiceCard,
  ruleChoiceDecision,
  ruleChoicePicked,
  ruleChoiceQuestion,
} from "@agenteschat/client/lib/action-cards";
import { joinNames } from "@agenteschat/client/lib/format";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Text } from "@/ui";
import { ASK_FACE, type AskAnswer, AskButtons, AskCard, AskFoot } from "../chat/asks";
import { parseInline } from "../chat/logic";
import { Spans } from "../chat/MessageSpans";
import { useFailed } from "../routines/hooks";
import { AgentFace } from "../shared/Face";
import { useDirectory, useMeId, useWhen } from "../shared/hooks";

/**
 * The right hand's card of a rule for every agent, or of agents' instructions that disagree (with what each
 * agent's say), as on the web: a question with a button per choice for the person it is for,
 * nothing applied before they pick. Picked, how it ended and Undo.
 */
export function RuleChoiceView({ message: m, card }: { message: Message; card: RuleChoiceCard }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const when = useWhen();
  const failed = useFailed();
  const rows = useCardProposals(orgId, card.proposalIds);
  const decide = useDecideProposals(orgId);
  if (rows.length < card.proposalIds.length) return null;
  const nameOf = (id: string) => dir.anyAgent(id)?.name ?? t("channel.unknownAgent");
  const names = (ids: string[]) => joinNames(ids.map(nameOf), t);
  const wordsOf = (c: RuleChoiceCard["choices"][number]) =>
    c.key === "all"
      ? t("rightHand.rules.applyAll")
      : c.key === "just"
        ? t("rightHand.rules.justAgent", { agent: names(c.agentIds) })
        : c.label;
  const conflict = card.choices.some((c) => c.key === "line");
  const pending = rows.some((p) => p.status === "pending");
  const picked = card.choices[ruleChoicePicked(card, rows)];
  const pick = (c: RuleChoiceCard["choices"][number]) =>
    decide.mutate(ruleChoiceDecision(card, c), { onError: failed });

  let answer: AskAnswer | null = null;
  if (!pending) {
    const applied = rows.filter((p) => picked?.accept.includes(p.id));
    const undone = applied.length > 0 && applied.every((p) => p.status === "undone");
    const outcome = !picked
      ? t("proposals.stale")
      : picked.key === "all"
        ? t("rightHand.rules.appliedAll")
        : picked.key === "just"
          ? t("rightHand.rules.keptFor", { agent: names(picked.agentIds) })
          : t("rightHand.rules.picked", { label: picked.label });
    const at = rows
      .map((p) => p.undoneAt ?? p.decidedAt)
      .filter(Boolean)
      .sort()
      .at(-1);
    answer = {
      done: !!picked && picked.accept.length > 0 && !undone,
      words: undone ? `${outcome} · ${t("rightHand.card.undone")}` : outcome,
      time: at ? when.short(at) : undefined,
      actions:
        applied.length > 0 && applied.every((p) => p.undoable) ? (
          <Button
            variant="text"
            size="card"
            label={t("rightHand.card.undo")}
            loading={decide.isPending}
            onPress={() => decide.mutate({ undo: applied.map((p) => p.id) }, { onError: failed })}
          />
        ) : null,
    };
  }
  const mine = card.forUserId === meId;
  // A rule for every agent is the card's one main action; versions that disagree weigh the same, keys of one look as a
  // question's choices, none of them the one strong button (as the web's, ADR 0273, addendum's second round).
  const button = (c: RuleChoiceCard["choices"][number]) => (
    <Button
      key={`${c.key}:${c.line}`}
      variant={c.key === "all" ? "primary" : "ghost"}
      size="ask"
      muted
      wrap
      label={wordsOf(c)}
      disabled={decide.isPending}
      onPress={() => pick(c)}
    />
  );
  const all = card.choices.find((c) => c.key === "all");
  const decision = mine ? (
    <AskButtons
      request
      primary={all ? button(all) : null}
      secondary={card.choices.filter((c) => c !== all).map(button)}
    />
  ) : null;
  return (
    <AskCard
      id={card.proposalIds[0] as string}
      kind="question"
      agentId={m.author.id ?? ""}
      waitsFor={pending && mine ? "you" : null}
      answer={answer}
      marked={conflict}
      lead={ruleChoiceQuestion(t, m, card, names(card.choices.flatMap((c) => c.agentIds)))}
      body={
        conflict ? (
          <View style={styles.lines}>
            {card.choices.map((c) => (
              <View key={c.line}>
                <View style={styles.who}>
                  {c.agentIds.map((id) => (
                    <View key={id} style={styles.agent}>
                      <AgentFace agentId={id} size={ASK_FACE} live={false} />
                      <Text variant="cardTitle" style={styles.name}>
                        {nameOf(id)}
                      </Text>
                    </View>
                  ))}
                </View>
                <Text variant="footnote" tone="muted">
                  <Spans inline={parseInline(c.line)} />
                </Text>
              </View>
            ))}
          </View>
        ) : undefined
      }
      foot={decision ? <AskFoot>{decision}</AskFoot> : undefined}
    />
  );
}

const styles = StyleSheet.create({
  lines: { gap: 12 },
  who: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4, marginBottom: 4 },
  agent: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%" },
  name: { flexShrink: 1 },
});
