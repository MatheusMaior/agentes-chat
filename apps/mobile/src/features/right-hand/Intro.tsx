import {
  type Agent,
  type AgentStyle,
  useAiStatus,
  useComputerSetup,
  useMessages,
  useSetAgentStyle,
  useTeamAnswered,
} from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { aiStateOf, noAiCardShown } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import {
  introCards,
  introLeadKey,
  isRightHand,
  offersTeamSetup,
  welcomeOpen,
} from "@agenteschat/client/lib/right-hand";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { WAVE_SECONDS } from "@agenteschat/ui/agent/stickers";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { Easing, FadeIn, FadeInUp, useReducedMotion } from "react-native-reanimated";
import { StickerCanvas } from "@/agent/StickerCanvas";
import { useOrg } from "@/providers/org";
import { WorkspaceSky } from "@/sky/Sky";
import { Button, type IconName, LineIcon, Text } from "@/ui";
import { openConnectAi } from "../ai/NoAiCard";
import { usePlanHold } from "../ai/parts";
import { AskButtons, AskFoot, AskNote } from "../chat/asks";
import { MESSAGE_STICKER } from "../chat/media";
import { useFailed } from "../routines/hooks";
import { AgentFace, OpensAgent } from "../shared/Face";
import { useColors, useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { useSurface } from "../shared/parts";
import { usePresenceOf } from "../status/hooks";
import { FirstRunCard, useFirstRun } from "./FirstRun";
import { useSendAnswer } from "./TeamCard";

/**
 * The top of the right hand's DM (ADR 0137), drawn by the app and never stored, so it costs nothing and works before
 * any AI is connected, as on the web: its greeting, then, for the workspace's owners, the first-run checklist (ADR
 * 0155 §6). Anyone else gets one card at a time (`introCards`): a waiting pill with "Connect" (tinted) while there is
 * no AI, then how agents talk to them (ADR 0147); the owner gets that question once the checklist is complete and the
 * team answered them once, so it never stands beside the first task. With no card left, a line to build the team with
 * it, at any time; a personal workspace's words speak of one person's agents (ADR 0159). Someone it greeted when
 * they joined gets Connect alone until they answer (`welcomeOpen`): its stored greeting right below asks the one
 * question. On the person's first visit (`waveFrom`, when its wave started), its waving sticker under the greeting,
 * drawn as a sticker message is and decorative.
 */
export function RightHandIntro({ agent, channelId, waveFrom }: { agent: Agent; channelId: string; waveFrom?: number }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const status = useAiStatus(orgId);
  const team = dir.agents.filter((a) => !isRightHand(a));
  const held = usePlanHold(orgId, org) !== null;
  const lead = introLeadKey(held, team.length > 0);
  const setup = useComputerSetup(orgId);
  const checklist = useFirstRun(agent).state;
  // A hold is known with the edition: until then no card, so Connect doesn't flash before the checklist.
  const noAi = aiStateOf(status.data, agent.id) === "no_ai";
  const aiKnown = Boolean(status.data) && !setup.isPending;
  const createsAgents = can(org, "create_agents");
  // Picked here: its card stays where it was, answered, instead of leaving the moment the workspace has a style.
  const [styled, setStyled] = useState<AgentStyle | null>(null);
  const messages = useMessages(orgId, channelId).data;
  // Its stored greeting of someone who joined asks what they look after: until they answer, nothing else here asks.
  const welcomed = welcomeOpen(messages, org?.role === "owner");
  const cards = introCards({
    noAi: noAi && aiKnown,
    aiKnown,
    askStyle: org?.agentStyle === null,
    held,
    noAiCard: messages?.some((m) => noAiCardShown(m.meta)),
    checklist,
    answered: useTeamAnswered(orgId, team),
    welcomed,
  });
  const send = useSendAnswer(channelId);
  // Its face at the top of the conversation lives only while it works: a still one costs nothing as the list moves.
  const working = usePresenceOf().agent(agent.id)?.presence === "working";
  return (
    <View style={styles.intro}>
      {/* The first visit: the sign-in's sky goes on at the top of the conversation and the right hand wakes on its
          horizon, so arriving reads as one moment, not a new screen (the face leads, the sky is decoration). */}
      {waveFrom !== undefined ? (
        <View style={styles.arrival} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Animated.View entering={reduced ? undefined : FadeIn.duration(400)} style={StyleSheet.absoluteFill}>
            <WorkspaceSky fadeTop={0.35} fade={0.6} style={StyleSheet.absoluteFill} />
          </Animated.View>
          <Animated.View
            entering={
              reduced
                ? undefined
                : FadeInUp.duration(420)
                    .delay(120)
                    .easing(Easing.bezier(0.23, 1, 0.32, 1))
            }
          >
            <AgentFace agentId={agent.id} size={72} framed={false} expression="happy" />
          </Animated.View>
        </View>
      ) : null}
      <View style={styles.head}>
        <OpensAgent agentId={agent.id}>
          <AgentFace agentId={agent.id} size={36} live={working} />
        </OpensAgent>
        <Text variant="body" style={[styles.bold, styles.shrink]}>
          {agent.name}
        </Text>
      </View>
      <View style={styles.text}>
        <Text variant="body" style={styles.bold}>
          {t(modeKey(org, "rightHand.intro.greeting"), agentGrammar(agent.name))}
        </Text>
        <Text variant="body" tone="ink2">
          {t("rightHand.intro.who")}
        </Text>
        {lead ? (
          <Text variant="body" tone="ink2">
            {t(modeKey(org, lead))}
          </Text>
        ) : null}
        {waveFrom !== undefined ? (
          <View style={styles.sticker} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <StickerCanvas
              look={agentLook(agent)}
              mood="wave"
              size={MESSAGE_STICKER}
              seed={agent.id}
              live
              playFor={WAVE_SECONDS}
              from={waveFrom}
            />
          </View>
        ) : null}
        {cards.includes("connect") && (
          <AskNote
            agentId={agent.id}
            title={t(modeKey(org, "rightHand.intro.connect.title"))}
            hint={t(modeKey(org, "rightHand.intro.connect.hint"))}
            text={t("rightHand.intro.connect.text")}
            foot={
              <AskFoot>
                <AskButtons
                  primary={
                    <Button
                      variant="primary"
                      size="card"
                      wide
                      label={t("rightHand.intro.connect.action")}
                      onPress={() => openConnectAi({ agentId: agent.id })}
                    />
                  }
                />
              </AskFoot>
            }
          />
        )}
        <FirstRunCard agent={agent} channelId={channelId} />
        {(cards.includes("style") || styled) && <StyleCard picked={styled} onPicked={setStyled} />}
        {offersTeamSetup({
          noAi,
          aiKnown,
          createsAgents,
          hasTeam: team.length > 0,
          cards,
          held,
          checklist,
          welcomed,
        }) ? (
          <View style={styles.again}>
            <Button
              variant="secondary"
              size="card"
              wide
              label={t(modeKey(org, "rightHand.intro.again.action"))}
              onPress={() => send(t(modeKey(org, "rightHand.intro.again.message")))}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * "Como prefere que eu fale com você?": two answers, saved for every agent here. Once the person picks (`picked`),
 * the same card says what they answered where the answers were.
 */
function StyleCard({ picked, onPicked }: { picked: AgentStyle | null; onPicked: (style: AgentStyle) => void }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const c = useColors();
  const failed = useFailed();
  const save = useSetAgentStyle(orgId);
  const pick = (style: AgentStyle) => save.mutate(style, { onSuccess: () => onPicked(style), onError: failed });
  return (
    <IntroCard icon="chat" title={t("rightHand.intro.style.question")} text={t("rightHand.intro.style.text")}>
      {picked ? (
        <View style={styles.cardHead}>
          <LineIcon name="check" size={14} color={c.ok} variant="footnote" />
          <Text variant="footnote" tone="ink2" style={styles.fill}>
            {t("mobile.chat.question.answeredByYou", { answer: t(`rightHand.intro.style.${picked}`) })}
          </Text>
        </View>
      ) : (
        <>
          <Button
            variant="primary"
            size="card"
            wide
            label={t("rightHand.intro.style.simple")}
            disabled={save.isPending}
            onPress={() => pick("simple")}
          />
          <Button
            variant="secondary"
            size="card"
            wide
            label={t("rightHand.intro.style.technical")}
            disabled={save.isPending}
            onPress={() => pick("technical")}
          />
        </>
      )}
    </IntroCard>
  );
}

function IntroCard({
  icon,
  title,
  text,
  children,
}: {
  icon: IconName;
  title: string;
  text?: string;
  children: ReactNode;
}) {
  const c = useColors();
  const surface = useSurface();
  return (
    <View style={[styles.card, surface]}>
      <View style={styles.cardHead}>
        <LineIcon name={icon} size={15} color={c.ink2} variant="subhead" />
        <Text variant="subhead" style={[styles.bold, styles.fill]}>
          {title}
        </Text>
      </View>
      {text ? (
        <Text variant="small" tone="muted">
          {text}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  intro: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8, gap: 6 },
  // The arrival's band: full width past the intro's margin, the face's feet on its lower third.
  arrival: {
    height: 160,
    marginHorizontal: -16,
    marginTop: -16,
    marginBottom: 8,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 16,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  text: { gap: 8 },
  bold: { fontWeight: "600" },
  sticker: { width: MESSAGE_STICKER, height: MESSAGE_STICKER, marginTop: 4 },
  fill: { flex: 1, minWidth: 0 },
  // A long name wraps beside the face instead of running past the screen's edge.
  shrink: { flexShrink: 1 },
  card: { marginTop: 6, borderRadius: 20, padding: 14, gap: 10 },
  // A question that wraps keeps its icon on its first line.
  cardHead: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  again: { gap: 8 },
});
