import {
  type DecidedBy,
  type Message,
  type MessageReceipt,
  receiptView,
  useAiStatus,
  useApi,
  useReactions,
  useSteerState,
} from "@agenteschat/client";
import { listNames } from "@agenteschat/client/lib/activity";
import { managesAgent } from "@agenteschat/client/lib/audience";
import {
  failedRunFix,
  filesTextOnlyOf,
  PLAN_NO_ACCESS,
  planLinkOf,
  runErrorText,
  runFailureLine,
} from "@agenteschat/client/lib/errors";
import { sentAtLine } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { mayConnectAi, noAiReceiptLine, plansNotYoursOf } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { deciderOf, everyoneLineOf } from "@agenteschat/client/lib/routing";
import { helpUrl } from "@agenteschat/client/lib/server";
import * as WebBrowser from "expo-web-browser";
import { memo, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import {
  Button,
  FacePile,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  type IconName,
  InfoHint,
  Pressable,
  Text,
  useReducedMotion,
  useToast,
} from "@/ui";
import { openAgentView } from "../agents/AgentProfileScreen";
import { openAgentAi, openAgentModel } from "../ai/AgentAiScreen";
import { openConnectAi } from "../ai/NoAiCard";
import { Note, OpenPage, usePlanHold } from "../ai/parts";
import { ReportProblemButton } from "../report/ReportProblemButton";
import { AgentFace, Face } from "../shared/Face";
import { useColors, useOrgId } from "../shared/hooks";
import { ownsIn } from "../shared/owner";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import {
  FACES,
  keptLine,
  markLabel,
  markOf,
  phaseKey,
  type ReceiptLine,
  type ReceiptMarkView,
  receiptLine,
  receiptRows,
  receiptShows,
} from "./agent-receipts";
import { requestComposerText } from "./composer-request";
import { useQuietInset } from "./look";
import { useRowDirectory, useRowMeId } from "./row-data";
import { useRowEnv } from "./row-env";

/** Under a reply whose picture or PDF reached its AI as text only: "Trocar modelo", for who may change the agent. */
export function FilesTextOnlyFix({ message: m }: { message: Message }) {
  const { t } = useRowEnv();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const agentId = m.author.id;
  const fix = agentId
    ? failedRunFix(filesTextOnlyOf(m.meta), {
        keys: false,
        admin: managesAgent(dir.agentById.get(agentId)),
        // Its owner, or one who holds the role that answers for it (ADR 0085, addendum of 2026-11-21).
        owner: ownsIn(dir.memberById, meId, dir.agentById.get(agentId)),
      })
    : null;
  if (fix !== "changeModel" || !agentId) return null;
  return (
    <View style={styles.fix}>
      <Button variant="secondary" size="sm" label={t("usageCard.changeModel")} onPress={() => openAgentAi(agentId)} />
    </View>
  );
}

/** The same key, model and report actions stay available when the job's report owns recovery. */
export function FailureActions({
  failedAgent,
  code,
  params,
  runId,
}: {
  failedAgent: string;
  code: string | undefined;
  params?: Record<string, unknown>;
  runId: string | undefined;
}) {
  const { t } = useRowEnv();
  const { orgId, org } = useOrg();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const held = usePlanHold(orgId, org) !== null;
  const fix = failedRunFix(
    code,
    {
      keys: can(org, "manage_credentials") && !held,
      admin: managesAgent(dir.agentById.get(failedAgent)),
      owner: ownsIn(dir.memberById, meId, dir.agentById.get(failedAgent)),
    },
    params,
  );
  return (
    <>
      {fix ? (
        <Button
          variant="secondary"
          size="sm"
          label={t(fix === "useKey" ? "noAi.rightHand.useKey" : `usageCard.${fix}`)}
          onPress={() =>
            fix === "useKey"
              ? openConnectAi({ agentId: failedAgent, intent: "api_key" })
              : fix === "changeModel"
                ? openAgentModel(failedAgent)
                : fix === "chooseTools"
                  ? openAgentView(failedAgent, "access")
                  : openAgentAi(failedAgent)
          }
        />
      ) : null}
      {runId ? <ReportProblemButton place="run" context={{ runId }} /> : null}
    </>
  );
}

/**
 * Under a person's latest message, for what asks something of you (./agent-receipts.ts says what): the agents'
 * receipt as one quiet line. A tap opens the sheet with each agent and its state, and the line's action: send it
 * again after a failure, or connect an AI. The rest of a receipt is a mark beside the message (`ReceiptMark`).
 */
export const AgentReceiptLine = memo(function AgentReceiptLine({
  message: m,
  receipt,
  mine,
  connectInline,
  onRetry,
}: {
  message: Message;
  receipt: MessageReceipt | undefined;
  mine: boolean;
  /** "Conectar" on the line itself (not while the banner above the box offers it already). */
  connectInline: boolean;
  /** Its promise settles when the retry did what it could (the line shows it is trying until then). */
  onRetry: (m: Message) => Promise<unknown> | undefined;
}) {
  const { t, language } = useRowEnv();
  const { orgId, org } = useOrg();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const c = useColors();
  const reduced = useReducedMotion();
  const sheet = useSheet();
  const steer = useSteerState(orgId, m.channelId, m.id);
  const inset = useQuietInset();
  const [retrying, setRetrying] = useState(false);
  const held = usePlanHold(orgId, org) !== null;
  const line = held ? keptLine(receiptLine(receipt)) : receiptLine(receipt);
  const aiStatus = useAiStatus(orgId, line?.words?.key === "noAi.receipt").data;
  if (!receiptShows(line, Boolean(steer))) return null;
  const name = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  const say = (w: ReceiptLine["label"]) =>
    t(w.key, { count: w.agents.length, names: listNames(t, w.agents.map(name)) });
  const only = line.faces.length === 1 && line.more === 0 ? line.faces[0] : undefined;
  const noAi = line.words?.key === "noAi.receipt";
  // Every plan here serves only someone else: the agent's card has the way out, so the line only says whose.
  const notYours = noAi ? plansNotYoursOf(aiStatus, only) : null;
  // What is really in the way, when its run said (a plan it has that can't think now, its CLI missing…).
  const noAiLine = noAi && only ? noAiReceiptLine(receipt?.failures?.[only]) : null;
  const noAiText = notYours
    ? t("noAi.notYours.receipt", notYours)
    : noAiLine && only
      ? t(noAiLine.key, { ...agentGrammar(name(only)), model: noAiLine.model })
      : null;
  const label = noAiText ?? say(line.label);
  // One agent failed: why, in place of only saying that it did (the web's line on its failed run).
  const failedAgent =
    line.words?.key === "receipts.failed" && line.words.agents.length === 1 ? line.words.agents[0] : null;
  const failure = failedAgent ? receipt?.failures?.[failedAgent] : undefined;
  const why = failedAgent && failure ? runFailureLine(t, name(failedAgent), failure, language) : null;
  // Retry sends my words again: only under my own message. Connect: for who can connect one.
  const action =
    line.action === "retry"
      ? mine
        ? "retry"
        : null
      : line.action === "connect" &&
          (notYours || noAiLine?.connect === false || !mayConnectAi(only ? dir.agentById.get(only) : null, meId, org))
        ? null
        : line.action;
  // For the one agent the line speaks of, at the step the message asked for; answered once it can think.
  const connect = () =>
    openConnectAi({
      from: m.id,
      ...(receipt?.noAi?.intent ? { intent: receipt.noAi.intent } : {}),
      ...(receipt?.noAi?.provider ? { provider: receipt.noAi.provider } : {}),
      ...(only ? { agentId: only } : {}),
    });
  const retry = () => {
    setRetrying(true);
    void Promise.resolve(onRetry(m)).finally(() => setRetrying(false));
  };
  const act = action === "retry" ? retry : action === "connect" ? connect : null;
  const hasAgents = receiptRows(receipt).length > 0;
  const openSheet = () =>
    sheet.open(
      <ReceiptsSheet
        message={m}
        receipt={receipt}
        action={action}
        onAction={() => {
          sheet.close();
          act?.();
        }}
      />,
    );
  const plain = (
    <Animated.View
      key={line.mark}
      entering={reduced ? undefined : FadeIn.duration(200)}
      style={[styles.line, mine ? styles.end : [styles.start, { paddingLeft: inset }]]}
      accessibilityLiveRegion="polite"
    >
      <Pressable
        onPress={hasAgents ? openSheet : undefined}
        disabled={!hasAgents}
        accessibilityRole={hasAgents ? "button" : "text"}
        accessibilityLabel={label}
        // A 20-point line: 12 above and below gives it the 44-point target.
        hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        {line.faces.length > 0 ? (
          <FacePile size={16} ground={c.bg} more={line.more}>
            {line.faces.map((id) => (
              <AgentFace key={id} agentId={id} size={16} live={false} framed={false} />
            ))}
          </FacePile>
        ) : null}
        <Mark mark={line.mark} color={c.muted} />
        {line.words ? (
          <Text
            variant="caption"
            tone={line.alert ? "danger" : "muted"}
            numberOfLines={why ? undefined : 2}
            style={styles.words}
          >
            {why ?? noAiText ?? say(line.words)}
          </Text>
        ) : null}
      </Pressable>
      {planLinkOf(failure) ? (
        <Button
          variant="secondary"
          size="sm"
          label={t("receipts.openProviderLink")}
          onPress={() => void WebBrowser.openBrowserAsync(planLinkOf(failure) as string)}
        />
      ) : null}
      {act && (action !== "connect" || connectInline) ? (
        <Button
          variant="ghost"
          size="sm"
          label={action === "retry" ? t(retrying ? "receipts.retrying" : "receipts.retry") : t("connectAi.title.any")}
          loading={action === "retry" && retrying}
          onPress={act}
        />
      ) : null}
      {failedAgent ? (
        <FailureActions
          failedAgent={failedAgent}
          code={failure?.code}
          params={failure?.params}
          runId={receipt?.runOf?.[failedAgent]}
        />
      ) : null}
      {mine && !held && receipt?.noAi && receipt.server?.kept ? <KeptAnswer messageId={m.id} /> : null}
    </Animated.View>
  );
  return plain;
});

/**
 * Under a person's mention of everyone that one agent answered for all, or that asked nothing of the agents: one
 * quiet line, "5 agentes viram · Ada respondeu por todos", with why behind its ⓘ (as on the web).
 */
export const EveryoneLine = memo(function EveryoneLine({
  message: m,
  receipt,
  mine,
}: {
  message: Message;
  receipt: MessageReceipt | undefined;
  mine: boolean;
}) {
  const { t } = useRowEnv();
  const c = useColors();
  const dir = useRowDirectory();
  const inset = useQuietInset();
  const name = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  const line = everyoneLineOf(t, m.meta, receiptView(receipt), { agent: name });
  if (!line) return null;
  return (
    <View style={[styles.line, mine ? styles.end : [styles.start, { paddingLeft: inset }]]}>
      <InfoHint name={t("common.about", { label: t("receipts.everyone.who") })} text={line.hint} variant="caption">
        <View style={styles.row}>
          <FacePile size={16} ground={c.bg}>
            {line.faces.slice(0, FACES).map((id) => (
              <AgentFace key={id} agentId={id} size={16} live={false} framed={false} />
            ))}
          </FacePile>
          <Text variant="caption" tone="muted" style={styles.words}>
            {line.text}
          </Text>
        </View>
      </InfoHint>
    </View>
  );
});

/** What this run of the app already asked to be answered (`KeptAnswer`). */
const keptAsked = new Set<string>();

/**
 * A channel message kept on a hold, once the plan and an AI are here: its author opening the conversation routes it,
 * as on the web. Until then the line above says what's left.
 */
function KeptAnswer({ messageId }: { messageId: string }) {
  const api = useApi();
  const orgId = useOrgId();
  const ready = useAiStatus(orgId).data?.any === true;
  useEffect(() => {
    if (!ready || keptAsked.has(messageId)) return;
    keptAsked.add(messageId);
    api.chat.answerNow(orgId, messageId).catch(() => undefined);
  }, [api, orgId, ready, messageId]);
  return null;
}

/**
 * A person's message's receipt in a line its row already has, never one of its own (`markOf`): after the time under
 * my turn, or at the end of a turn's name line. Faces and our small marks; the words are its label, and a tap says
 * them: the agents' sheet, or a note from the top.
 */
export const ReceiptMark = memo(function ReceiptMark({
  message: m,
  mine,
  receipt,
  seenBy,
  ink,
}: {
  message: Message;
  /** My own message: it also wears what became of it in a task at work. */
  mine: boolean;
  /** The agents' receipt this mark shows, if any (the latest person's message's). */
  receipt?: MessageReceipt;
  /** A DM between people: who read this message, my latest. */
  seenBy?: string;
  /** Over a solid bubble: the mark's color in place of the page's. */
  ink?: string;
}) {
  // Only what decides whether there is a mark is read here: most rows wear none, and the mark's own reads (the
  // words, the sheet, the toast, the directory) mount with one (`ShownMark`).
  const orgId = useOrgId();
  const steer = useSteerState(orgId, m.channelId, mine ? m.id : "");
  const view = markOf(steer, seenBy, receipt);
  if (!view) return null;
  return <ShownMark message={m} view={view} receipt={receipt} {...(ink ? { ink } : {})} />;
});

/** The mark `ReceiptMark` found: faces and our small marks; a tap says its words (the agents' sheet, or a note). */
function ShownMark({
  message: m,
  view,
  receipt,
  ink,
}: {
  message: Message;
  view: ReceiptMarkView;
  receipt?: MessageReceipt | undefined;
  ink?: string;
}) {
  const { t } = useRowEnv();
  const dir = useRowDirectory();
  const c = useColors();
  const tint = ink ?? c.muted;
  const reduced = useReducedMotion();
  const sheet = useSheet();
  const toast = useToast();
  const label = markLabel(t, view, {
    agent: (id) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent"),
    person: (id) => dir.nameOf({ type: "person", id }) || t("mobile.chat.someone"),
  });
  // The agents' sheet when there are agents to list (none yet while the author's plan picks), else the words.
  const say = () =>
    view.kind === "agents" && receiptRows(receipt).length > 0
      ? sheet.open(<ReceiptsSheet message={m} receipt={receipt} action={null} onAction={() => sheet.close()} />)
      : toast({ title: label, ...(view.kind === "steer" ? { agentId: view.agentId } : {}) });
  return (
    <Animated.View
      // Each new mark swaps in.
      key={view.kind === "steer" ? view.state : view.kind === "agents" ? view.mark : view.kind}
      entering={reduced ? undefined : FadeIn.duration(200)}
      accessibilityLiveRegion="polite"
    >
      <Pressable
        onPress={say}
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={14}
        style={({ pressed }) => [styles.mark, pressed && styles.pressed]}
      >
        {view.kind === "seen" ? (
          <Face who={{ type: "person", id: view.personId }} size={16} live={false} />
        ) : view.kind === "steer" ? (
          // Beside the time, a 12 mark: two checks once the agent read it, one once it got it (one that waits for
          // the next pause has no mark: `markOf`); who read it is in the words a tap shows, never a face crowding
          // the line.
          view.state === "read" || view.state === "resolved" ? (
            <Icon name="checks" size={12} color={tint} />
          ) : view.state === "now" || view.state === "delivered" ? (
            <Icon name="check" size={12} color={tint} />
          ) : (
            <Icon name="pause" size={12} color={tint} />
          )
        ) : view.mark === "none" && view.agentId ? (
          <Icon name="checks" size={12} color={tint} />
        ) : (
          <Mark mark={view.mark} color={tint} />
        )}
      </Pressable>
    </Animated.View>
  );
}

function Mark({ mark, color }: { mark: ReceiptLine["mark"]; color: string }) {
  if (mark === "none") return null;
  return <Icon name={mark} size={12} color={color} />;
}

/** The web's icon for what a rule follows: the reply, the one person with the agent, the thread. */
const RULE_ICON: Record<Exclude<Extract<DecidedBy, { step: "rule" }>["rule"], "alone">, IconName> = {
  reply: "replyTo",
  only_agent: "person",
  follow_up: "reply",
  default: "check",
};

/**
 * "Agentes": each agent the message reached and where it is with it (an agent's reaction is its answer), the rule
 * that picked them, and the line's action. When no agent will answer, or every one it was for passed, it says so and offers "Mencionar um agente": a tap puts its
 * @handle in the box. When nothing could pick, why, and how agents are picked.
 */
function ReceiptsSheet({
  message: m,
  receipt,
  action,
  onAction,
}: {
  message: Message;
  receipt: MessageReceipt | undefined;
  action: "retry" | "connect" | null;
  onAction: () => void;
}) {
  const { t, language } = useRowEnv();
  const { orgId, org } = useOrg();
  const dir = useRowDirectory();
  const sheet = useSheet();
  const held = usePlanHold(orgId, org) !== null;
  const reactions = useReactions(orgId, m.id, false).data ?? m.reactions;
  const rows = receiptRows(
    receipt,
    (reactions ?? []).flatMap((r) => r.agentIds ?? []),
  );
  const view = receiptView(receipt);
  // Nobody will answer, or every agent it was for ended without answering: a person can call one.
  const nobody = view.status?.kind === "nobody" || view.status?.kind === "passed";
  const callable = nobody
    ? rows.flatMap(({ agentId }) => {
        const handle = dir.agentById.get(agentId)?.handle;
        return handle ? [{ agentId, handle }] : [];
      })
    : [];
  const name = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  const by = deciderOf(t, view, { agent: name });
  const mentionNeeded = view.status?.kind === "nobody" && view.status.mentionNeeded === true;
  // A refused plan's line says the short reason: its provider's full words are here.
  const planRefusal = Object.values(receipt?.failures ?? {}).find((f) => f.code === PLAN_NO_ACCESS);
  return (
    <>
      <SheetTitle title={t("receipts.popoverTitle")} />
      <GroupedList>
        {rows.map((r) => (
          <GroupedRow
            key={r.agentId}
            leading={<AgentFace agentId={r.agentId} size={30} live={false} />}
            label={name(r.agentId)}
            sub={t(phaseKey(r.phase, held))}
          />
        ))}
      </GroupedList>
      {by ? <Note icon={RULE_ICON[by.rule]}>{by.text}</Note> : null}
      {nobody ? (
        <Note icon="checks">
          {view.status?.kind === "passed"
            ? t("receipts.passed", { count: rows.length })
            : t(mentionNeeded ? "receipts.mentionNeeded" : "receipts.nobody")}
        </Note>
      ) : null}
      {callable.length > 0 ? (
        // The header and its rows as one block of the sheet (its gap goes between blocks).
        <View>
          <GroupedHeader>{t("channel.callAgent")}</GroupedHeader>
          <GroupedList>
            {callable.map((c) => (
              <GroupedRow
                key={c.agentId}
                leading={<AgentFace agentId={c.agentId} size={30} live={false} />}
                label={name(c.agentId)}
                sub={`@${c.handle}`}
                onPress={() => {
                  requestComposerText(m.channelId, `@${c.handle} `);
                  sheet.close();
                }}
              />
            ))}
          </GroupedList>
        </View>
      ) : null}
      {mentionNeeded ? (
        <>
          <Note icon="info">{t("receipts.mentionNeededHint")}</Note>
          <OpenPage href={helpUrl("who-answers", language)} label={t("routing.how")} />
        </>
      ) : null}
      {planRefusal ? <Note icon="info">{runErrorText(t, planRefusal.code, planRefusal.params)}</Note> : null}
      <Note icon="clock">{sentAtLine(t, language, m.createdAt)}</Note>
      {action ? (
        <Button
          variant={action === "connect" ? "primary" : "secondary"}
          wide
          label={action === "retry" ? t("receipts.retry") : t("connectAi.title.any")}
          onPress={onAction}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // Right under the message, on its side: mine at the right edge (as "Visto"), anyone else's under the text. Its
  // buttons go under words that leave them no room: beside a failure's full reason they squeezed it to a word a line.
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4, minHeight: 20 },
  end: { alignSelf: "flex-end", paddingRight: 16, paddingLeft: 64 },
  start: { alignSelf: "flex-start", paddingRight: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
  words: { flexShrink: 1 },
  // A face (16) and a mark (12, the caption's size) at most: the time's line under my turn and a name line's end
  // hold it.
  mark: { flexDirection: "row", alignItems: "center", gap: 4, height: 16 },
  pressed: { opacity: 0.6 },
  fix: { alignItems: "flex-start" },
});
