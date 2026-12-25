import {
  type Agent,
  type AppNotification,
  type Message,
  useAskToTalk,
  useCallsAgentsHere,
  useDecideTalkAsk,
  useTalkAsks,
  useWidenAudience,
} from "@agenteschat/client";
import { audienceWith, unavailableNotice } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { lockedMentions, type TalkLine, talkLinesOf, talkRefusal } from "@agenteschat/client/lib/talk-asks";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, LineIcon, liquidHere, ROW_CARD_INSET, RowAction, Text, useTheme, useToast } from "@/ui";
import { ComposerBackdrop } from "@/ui/Composer";
import { composerGlass } from "@/ui/field-surface";
import { useOrgId } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";
import { useCardTop, useMessageCardFrame } from "./look";
import { usePlanShare } from "./PlanOwnerOnly";
import { useWidenAsk } from "./ReachLines";
import { useRowDirectory, useRowMeId } from "./row-data";

/**
 * "Pedir para falar" under a person's message, as on the web (`talkLinesOf`): to its author, why an agent it named stays
 * quiet and the way to ask; to whoever looks after that agent, the ask to decide in place. Nobody else sees a thing.
 * `end`: under my own bubble, on the right.
 */
export function TalkAskLines({ message, end = false }: { message: Message; end?: boolean }) {
  const orgId = useOrgId();
  const { org } = useOrg();
  const me = useRowMeId();
  const dir = useRowDirectory();
  const cardTop = useCardTop();
  const asks = useTalkAsks(orgId, message.channelId).data;
  const refusal = talkRefusal(can(org ?? undefined, "talk_to_agents"), useCallsAgentsHere(orgId, message.channelId));
  const lines = me && org ? talkLinesOf(message, me, dir.agentById, asks, refusal) : [];
  if (lines.length === 0) return null;
  return (
    <View style={[styles.list, cardTop, end && styles.end]}>
      {lines.map((line) => (
        <TalkRow key={`${line.kind}:${line.agentId}`} line={line} message={message} />
      ))}
    </View>
  );
}

function TalkRow({ line, message }: { line: TalkLine; message: Message }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const card = useMessageCardFrame();
  const orgId = useOrgId();
  const dir = useRowDirectory();
  const toast = useToast();
  const ask = useAskToTalk(orgId, message.channelId);
  const agent = dir.agentById.get(line.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const share = usePlanShare(line.kind === "plan" ? agent : undefined, { resend: true });
  if ((line.kind === "decide" || line.kind === "plan") && !agent) return null;
  if (line.kind === "plan" && !share) return null;
  const decide = line.kind === "decide" && agent ? <DecideActions agent={agent} ask={line.ask} /> : null;
  const person =
    line.kind === "decide" ? (dir.memberById.get(line.ask.requesterUserId)?.name ?? t("channel.unknownPerson")) : "";
  const sentence =
    line.kind === "plan"
      ? (share?.text ?? "")
      : line.kind === "decide"
        ? t("talkAsk.requestTitle", { person, name })
        : line.kind === "refused"
          ? unavailableNotice(t, line, agent, () => undefined)
          : line.kind === "locked"
            ? t("talkAsk.locked", { name })
            : line.kind === "denied"
              ? t("talkAsk.denied", { name })
              : line.ask.sentTo.length === 1
                ? t("talkAsk.sent", { name, person: dir.memberById.get(line.ask.sentTo[0] ?? "")?.name ?? name })
                : t("talkAsk.sentTeam", { name });
  return (
    <View style={[styles.one, card.style]} accessibilityLiveRegion="polite">
      <View style={styles.head}>
        <LineIcon name={line.kind === "sent" ? "check" : "lock"} size={15} color={colors.muted} variant="small" />
        <View style={styles.words}>
          <Text
            variant="small"
            tone={line.kind === "decide" ? "ink" : "ink2"}
            style={line.kind === "decide" && styles.bold}
          >
            {sentence}
          </Text>
          {line.kind === "decide" ? (
            <Text variant="footnote" tone="faint" style={styles.detail}>
              {t("common.joinSentences", { a: t("talkAsk.requestSub"), b: t("talkAsk.onlyYou", { name }) })}
            </Text>
          ) : null}
        </View>
      </View>
      {share && share.actions.length > 0 ? (
        <View style={[styles.act, styles.acts]}>
          {share.actions.map((a) => (
            <RowAction key={a.label} label={a.label} strong={a.primary} disabled={share.busy} onPress={a.onPress} />
          ))}
        </View>
      ) : null}
      {line.kind === "locked" ? (
        <View style={styles.act}>
          <RowAction
            label={t("talkAsk.ask")}
            strong
            disabled={ask.isPending}
            onPress={() => {
              tapHaptic();
              ask.mutate(
                { messageId: message.id, agentId: line.agentId },
                { onError: (error) => toast({ title: errorText(t, error), icon: "x" }) },
              );
            }}
          />
        </View>
      ) : null}
      {decide}
    </View>
  );
}

/**
 * Deciding an ask, under the message and in Atividade: "Responder esta vez" lets this one message through, "Deixar
 * sempre" first adds the person to the agent's "Quem pode falar" (with the questions every widening asks).
 */
function useTalkDecision(agent: Agent, ask: { id: string; requesterUserId: string; channelId: string }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const decide = useDecideTalkAsk(orgId, ask.channelId);
  const widen = useWidenAudience(orgId, agent.id);
  const widenAsk = useWidenAsk(agent);
  const fail = (error: unknown) => toast({ title: errorText(t, error), icon: "x" });
  const run = (decision: "once" | "always" | "denied") => {
    tapHaptic();
    decide.mutate({ askId: ask.id, decision }, { onError: fail });
  };
  const always = () => {
    const audience = audienceWith(agent, ask.requesterUserId);
    if (!audience) return run("always");
    tapHaptic();
    widen
      .saveAsync(audience, widenAsk(audience))
      .then((saved) => saved && decide.mutate({ askId: ask.id, decision: "always" }, { onError: fail }))
      .catch(fail);
  };
  return { run, always, busy: decide.isPending || widen.busy };
}

function DecideActions({
  agent,
  ask,
}: {
  agent: Agent;
  ask: { id: string; requesterUserId: string; channelId: string };
}) {
  const { t } = useTranslation();
  const { run, always, busy } = useTalkDecision(agent, ask);
  return (
    <View style={[styles.act, styles.acts]}>
      <RowAction label={t("talkAsk.once")} strong disabled={busy} onPress={() => run("once")} />
      <RowAction label={t("talkAsk.always")} strong disabled={busy} onPress={always} />
      <RowAction label={t("talkAsk.notNow")} disabled={busy} onPress={() => run("denied")} />
    </View>
  );
}

/** `talk_request` in Atividade: the same three answers as under the message. */
export function TalkRequestActions({ n }: { n: AppNotification }) {
  const dir = useRowDirectory();
  const agent = dir.agentById.get(n.source.agentId ?? "");
  const { requestId, channelId } = n.source;
  const requester = n.actors[0]?.type === "user" ? n.actors[0].id : undefined;
  if (n.kind !== "talk_request" || n.doneAt || !agent || !requestId || !channelId || !requester) return null;
  return <RequestButtons agent={agent} ask={{ id: requestId, requesterUserId: requester, channelId }} />;
}

function RequestButtons({
  agent,
  ask,
}: {
  agent: Agent;
  ask: { id: string; requesterUserId: string; channelId: string };
}) {
  const { t } = useTranslation();
  const { run, always, busy } = useTalkDecision(agent, ask);
  return (
    <View style={styles.buttons}>
      <Button variant="primary" size="sm" label={t("talkAsk.once")} disabled={busy} onPress={() => run("once")} />
      <Button variant="secondary" size="sm" label={t("talkAsk.always")} disabled={busy} onPress={always} />
      <Button variant="ghost" size="sm" label={t("talkAsk.notNow")} disabled={busy} onPress={() => run("denied")} />
    </View>
  );
}

/** The agents the draft names that don't answer me (none when my roles don't talk to agents at all). */
export function lockedIn(text: string, agents: readonly Agent[], talks: boolean): Agent[] {
  return talks ? lockedMentions(text, agents) : [];
}

/** Over the field while the draft names agents that don't answer me: said before sending, one line each. */
export function TalkComposerHint({ agents }: { agents: readonly Agent[] }) {
  const glass = composerGlass(liquidHere, useTheme());
  if (agents.length === 0) return null;
  return (
    <View style={[styles.hint, glass && styles.glassHint]} accessibilityLiveRegion="polite">
      {glass ? <ComposerBackdrop radius={16} /> : null}
      {agents.map((a) => (
        <HintLine key={a.id} agent={a} />
      ))}
    </View>
  );
}

/** One agent's line: its plan's, with the way out (`usePlanShare`), else that I may ask after sending. */
function HintLine({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const share = usePlanShare(agent);
  return (
    <View style={styles.hintRow}>
      <LineIcon name="lock" size={13} color={colors.muted} variant="footnote" />
      <View style={styles.grow}>
        <Text variant="footnote" tone="muted">
          {share ? share.text : t("talkAsk.composer", { name: agent.name })}
        </Text>
        {share && share.actions.length > 0 ? (
          <View style={styles.acts}>
            {share.actions.map((a) => (
              <RowAction key={a.label} label={a.label} strong={a.primary} disabled={share.busy} onPress={a.onPress} />
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 8 },
  end: { alignSelf: "flex-end", alignItems: "flex-end" },
  // As the reach rows beside it (ReachLines.tsx): the icon on the words' first line, the actions under them.
  one: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: 4,
    paddingVertical: 12,
    ...ROW_CARD_INSET,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 14,
  },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  words: { flexShrink: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  detail: { marginTop: 2 },
  // The text column: the icon's 15 and the 8 after it.
  act: { paddingLeft: 15 + 8, alignItems: "flex-start" },
  acts: { flexDirection: "row", flexWrap: "wrap", columnGap: 16 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  hint: { gap: 4, paddingBottom: 6 },
  glassHint: { paddingHorizontal: 12, paddingVertical: 8, marginBottom: 4 },
  hintRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  grow: { flex: 1, minWidth: 0 },
});
