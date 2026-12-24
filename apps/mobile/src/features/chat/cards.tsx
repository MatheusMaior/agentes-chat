import {
  type AgentQuestion,
  type Approval,
  codingAppLabel,
  codingThreadLink,
  type FileConversation,
  sendHelpers,
  type ThreadInfo,
  useApi,
  useApprovals,
  useChatApprovalCard,
  useCodingTask,
  useDecideApproval,
  useDecideApprovals,
  usePostMessage,
  usePrefetchConversation,
  useRoutineZone,
} from "@agenteschat/client";
import { questionWaitsOn } from "@agenteschat/client/lib/agent-questions";
import {
  threadWorkState,
  threadWorkTone,
  threadWorkWord,
  WORK_TICK_MS,
  workTime,
} from "@agenteschat/client/lib/agent-work";
import {
  approvalLine,
  approveAllScope,
  asOfNow,
  cardDeadline,
  decidedRuns,
  type LinePlace,
} from "@agenteschat/client/lib/approval-card";
import { aheadPhase, approvalEndedAt, type PlanAsk, planAskOf } from "@agenteschat/client/lib/approval-kind";
import { approvalWords } from "@agenteschat/client/lib/approval-origin";
import {
  approvalGroupWaitsFor,
  approvalWaitsFor,
  asksAnotherAsker,
  decisionOutcome,
} from "@agenteschat/client/lib/approval-words";
import { firstName, joinNames, nextLabel, whenAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { MAX_MESSAGE_LENGTH } from "@agenteschat/client/lib/message-length";
import { breaksAfterSlashes } from "@agenteschat/client/lib/text";
import { type ReactNode, useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import {
  Button,
  Count,
  DECISION_CLEAR,
  DecisionEdges,
  DecisionKeys,
  Disclosure,
  FacePile,
  Icon,
  InlineIcon,
  LineIcon,
  MESSAGE_CARD_X,
  PressScale,
  ProviderLogo,
  RADIUS,
  SkeletonList,
  Text,
  TOUCH,
  useReducedMotion,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { ApprovalDecision, type DecisionEntry, useApprovalEntries } from "../approvals/ApprovalDecision";
import { approvalRisk, approveAlwaysGroupEntries } from "../approvals/logic";
import {
  ApprovalAheadLine,
  ApprovalMark,
  approvalHeadline,
  decisionLabels,
  HeldLine,
  useApprovalWhere,
  useApproveAlwaysWith,
  useApproveNow,
  useCancelAhead,
  useRefuseApproval,
} from "../approvals/parts";
import { useWhenAsks } from "../approvals/when-asks";
import { CodingDetails } from "../coding/CodingDetails";
import { codingEntry } from "../coding/logic";
import { chatEndHref, chatHref } from "../links/logic";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useNow, useOrgId, useWhen } from "../shared/hooks";
import { agentLook, genderOf } from "../shared/logic";
import { approvalOwnerOf, ownerNameIn } from "../shared/owner";
import { PromptForm } from "../shared/PromptForm";
import { successHaptic, useSurface } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import {
  type AskAnswer,
  AskButtons,
  AskCard,
  AskFoot,
  AskResult,
  useAskStore,
  useExpired,
  WHERE_MARK,
  WhereLine,
} from "./asks";
import { useRowGrows } from "./ClippedMessage";
import { approvalAsksMe, markName, parseInline, threadFaces } from "./logic";
import { useCardWell, useMessageCardCorners, useRhythm } from "./look";
import { Spans } from "./MessageSpans";
import { useRowDirectory, useRowMeId, useRowRoles } from "./row-data";
import { WaitMark } from "./WaitMark";

/**
 * The cards inside a message: the approval it asks for, an agent's question and a change
 * it proposes (each the request card, `asks.tsx`), and the link to its thread. Its tools are `ToolCalls.tsx`.
 */

// ── Approval ─────────────────────────────────────────────────────────────────

/**
 * An approval in the conversation: the request card (`ApprovalAsk`), waiting or decided (the same card then says
 * how it ended where its buttons were). Requests the agent asked later in this conversation join its card
 * (`messageId`): then one card lists them all (`ApprovalGroupAsk`).
 */
export function ApprovalInline({ approvalId, messageId }: { approvalId: string; messageId: string }) {
  const orgId = useOrgId();
  const { approval: a, items } = useChatApprovalCard(orgId, approvalId, messageId);
  // When the earliest request expires, set the next deadline from the ones still open.
  const current = items.map((item) => asOfNow(item));
  useExpired(cardDeadline(current));
  if (!a) return null;
  if (current.length > 1) return <ApprovalGroupAsk items={current} />;
  return <ApprovalAsk approval={asOfNow(a)} />;
}

/** Approvals whose burst already played: a pill scrolling back into view, or remounted, stays quiet. */
const celebrated = new Set<string>();
/** How fresh a decision still bursts: the card turning into the pill, not an old one loading. */
const CELEBRATE_MS = 10_000;

/** The agent's color when I approved this one just now and it hasn't burst yet; null otherwise. */
function celebrationFor(a: Approval, meId: string | null, color: string): string | null {
  if (a.status !== "approved" || !meId || a.decidedByUserId !== meId || !a.decidedAt) return null;
  if (celebrated.has(a.id) || Date.now() - new Date(a.decidedAt).getTime() > CELEBRATE_MS) return null;
  celebrated.add(a.id);
  return color;
}

/**
 * How one request ended, for its card's result line: who decided ("Approved by you") and when (an expired one by its
 * deadline, as the web dates it), in its state's color; when it goes out if approved ahead and the reason under it, and
 * "Cancel" while one approved ahead can still be withdrawn. Null while it waits.
 */
export function useApprovalAnswer(a: Approval): AskAnswer | null {
  const { t, i18n } = useTranslation();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const when = useWhen();
  const cancelAhead = useCancelAhead();
  const orgId = useOrgId();
  const known = useApprovals(orgId).data;
  const zone = useRoutineZone(orgId, a.routineId);
  // Approved by me a moment ago (the card answered on screen): the check bursts once in the agent's tones.
  const celebrate = useRef<string | null>(null);
  if (a.status === "pending") return null;
  // Approved and waiting for a request asked before it: what for, and what moves it (`HeldLine`).
  const waitsOn = approvalLine([a], known).get(a.id)?.waitsOn;
  celebrate.current ??= celebrationFor(a, meId, agentLook(dir.anyAgent(a.agentId)).color);
  const scheduled = aheadPhase(a) === "scheduled" && a.runAt;
  const lines = [
    scheduled ? t("approval.ahead.scheduled", { when: nextLabel(i18n.language, scheduled, zone) }) : null,
    a.reason ? t("approval.reasonLine", { reason: a.reason }) : null,
  ].filter((x): x is string => Boolean(x));
  const endedAt = approvalEndedAt(a);
  return {
    done: a.status === "approved",
    refused: a.status === "refused",
    words: decisionOutcome(t, a, meId, (id) => dir.memberById.get(id)?.name),
    celebrate: celebrate.current,
    time: endedAt ? when.short(endedAt) : undefined,
    note: lines.join("\n") || null,
    actions: waitsOn ? (
      <HeldLine approval={a} waitsOn={waitsOn} />
    ) : scheduled && a.canCancel ? (
      <Button
        variant="text"
        size="card"
        label={t("approval.ahead.cancel")}
        loading={cancelAhead.pending}
        onPress={() => cancelAhead.cancel(a.id)}
      />
    ) : null,
  };
}

/**
 * Several requests of one agent in one conversation on one card: who asks and how many ("Ada asks for 3 approvals"),
 * then one line per request (its action and where it acts), each opening its own sheet with its own decision, then
 * "Approve all" / "Refuse all" over the ones listed now (held when any is high risk), or a lone remaining request's own
 * buttons. A decided request stays a quiet line with how it ended. Every request decided, each stays its own card with
 * how it ended (`ApprovalAsk`). Someone who may decide only some reads that "Approve all" covers only those.
 */
function ApprovalGroupAsk({ items }: { items: Approval[] }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useRowDirectory();
  const roles = useRowRoles();
  const toast = useToast();
  const asks = useAskStore();
  const all = useDecideApprovals(orgId);
  const known = useApprovals(orgId).data;
  const rhythm = useRhythm();
  const meId = useRowMeId();
  const first = items[0];
  const solo = items.length > 0 ? approveAllScope(items).ids : [];
  const lone = solo.length === 1 ? items.find((a) => a.id === solo[0]) : undefined;
  if (!first) return null;
  const waiting = items.filter((a) => a.status === "pending");
  // Every request decided: each stays its own card with how it ended (`ApprovalAsk`), a message's parts apart; ones
  // decided together read as one ("6 × Dismiss alert", `ApprovalRunCard`).
  if (waiting.length === 0) {
    const line = approvalLine(items, known);
    const runs = decidedRuns(
      items,
      (a) => approvalHeadline(t, a, i18n.language),
      (a) => Boolean(line.get(a.id)?.waitsOn),
    );
    return (
      <View style={{ gap: rhythm.part }}>
        {runs.map((run) => {
          const [one, ...more] = run;
          if (!one) return null;
          return more.length > 0 ? (
            <ApprovalRunCard key={one.id} first={one} items={run} />
          ) : (
            <ApprovalAsk key={one.id} approval={one} />
          );
        })}
      </View>
    );
  }
  const name = dir.agentById.get(first.agentId)?.name ?? "";
  const g = genderOf(name);
  const { ids, waiting: count, blocked } = approveAllScope(items);
  // The owner it was asked under, else its agent's: a person, or a role by its name (ADR 0085, addendum of 2026-11-21).
  const ownerOf = approvalOwnerOf(first, dir.agentById.get(first.agentId));
  const owner = approvalGroupWaitsFor(items, ownerNameIn(ownerOf, dir.memberById, roles));
  const line = approvalLine(items, known);
  // Every request still waiting uses the asker's own access and isn't mine: a quiet way to have them asked of me.
  const askForMe = waiting.every((a) => asksAnotherAsker(a, meId ?? ""));
  const failed = () => toast({ title: t("mobile.app.failed"), icon: "x" });
  const decideMany = (list: string[], decision: "approve" | "refuse") =>
    all.mutate(
      { ids: list, decision },
      {
        onSuccess: () => {
          for (const id of list) asks?.settle(id);
          if (decision === "approve") {
            successHaptic();
            toast({
              title: t("mobile.approval.approved"),
              subtitle: t(`mobile.approval.approvedSub${g}`, { name }),
              agentId: first.agentId,
            });
          }
        },
        onError: failed,
      },
    );
  const settle = (list: string[]) => {
    for (const id of list) asks?.settle(id);
  };
  const head = t("approval.groupHead", { count: waiting.length, name: name || t("channel.unknownAgent") });
  const partial =
    blocked > 0 && ids.length > 0 ? (
      <Text variant="footnote" tone="muted">
        {t("approval.all.partial", { mine: ids.length, count, who: owner ?? t("approval.all.partialAdmin") })}
      </Text>
    ) : null;
  return (
    <AskCard
      id={first.id}
      dockIds={waiting.map((a) => a.id)}
      kind="approval"
      agentId={first.agentId}
      waitsFor={ids.length > 0 ? "you" : owner ? t("ask.waitingFor", { name: owner }) : null}
      mine={ids.length > 0}
      lead=""
      heading={{ title: head }}
      body={
        <>
          <View style={styles.items}>
            {items.map((a) => (
              <ApprovalGroupItem key={a.id} approval={a} place={line.get(a.id)} />
            ))}
          </View>
          {/* From the card's edge, as its words: the lines above reach past it for their hairlines. */}
          {partial}
        </>
      }
      foot={
        ids.length > 1 ? (
          <AskFoot>
            <GroupDecision
              list={items}
              name={name}
              title={head}
              busy={all.isPending}
              onDecide={decideMany}
              onSettled={settle}
            />
          </AskFoot>
        ) : lone ? (
          <AskFoot>
            <LoneDecision approval={lone} name={name} />
          </AskFoot>
        ) : askForMe ? (
          <AskFoot>
            <AskForMe items={waiting} />
          </AskFoot>
        ) : undefined
      }
    />
  );
}

/**
 * Requests decided together (`decidedRuns`: one title, one outcome, one decider, one minute) on one decided card: "6 ×
 * Dismiss alert", the agent's why when they share it, how they ended, and "See the 6 requests" listing each by its why,
 * a tap opening its own sheet.
 */
function ApprovalRunCard({ first, items }: { first: Approval; items: Approval[] }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const [open, setOpen] = useState(false);
  const grows = useRowGrows();
  const answer = useApprovalAnswer(first);
  const whys = new Set(items.map((a) => approvalWords(a)));
  return (
    <AskCard
      id={first.id}
      kind="approval"
      agentId={first.agentId}
      waitsFor={null}
      mine={first.canDecide}
      heading={{ title: `${items.length} × ${approvalHeadline(t, first, i18n.language)}` }}
      lead={whys.size === 1 ? (approvalWords(first) ?? "") : ""}
      body={
        <>
          <Pressable
            onPress={() => {
              grows?.(!open);
              setOpen(!open);
            }}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            hitSlop={12}
            style={({ pressed }) => [styles.runMore, pressed && styles.pressed]}
          >
            <Text variant="footnote" tone="muted" style={styles.bold}>
              {open ? t("approval.hideDetails") : t("approval.runSeeAll", { count: items.length })}
            </Text>
            <View style={open ? styles.flip : undefined}>
              <Icon name="chev" size={13} color={c.faint} />
            </View>
          </Pressable>
          {open ? (
            <View style={styles.items}>
              {items.map((a) => (
                <Pressable
                  key={a.id}
                  onPress={() => router.push(`/approval/${a.id}`)}
                  accessibilityRole="button"
                  accessibilityHint={t("common.details")}
                  style={({ pressed }) => [
                    styles.item,
                    styles.divided,
                    { borderTopColor: c.line2 },
                    styles.itemWords,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.itemTitle}>
                    <Text variant="subhead" tone="ink" numberOfLines={2} style={styles.shrink}>
                      {approvalWords(a) ?? approvalHeadline(t, a, i18n.language)}
                    </Text>
                    <LineIcon variant="subhead" name="right" size={13} color={c.faint} />
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null}
        </>
      }
      answer={answer}
    />
  );
}

/**
 * A card's decision over what waits on me (two or more): "Approve all" in the agent's color, then "Refuse all" and the
 * card's ⋯ (`useGroupEntries`).
 */
function GroupDecision({
  list,
  name,
  title,
  busy,
  onDecide,
  onSettled,
}: {
  list: Approval[];
  /** The agent's name. */
  name: string;
  /** The card's heading, the ⋯ sheet's title. */
  title: string;
  busy: boolean;
  onDecide: (ids: string[], decision: "approve" | "refuse") => void;
  onSettled: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const scope = approveAllScope(list).ids;
  const more = useGroupEntries(list, name, onSettled);
  return (
    <ApprovalDecision
      high={list.some((a) => scope.includes(a.id) && approvalRisk(a) === "high")}
      label={t("approval.all.approve")}
      refuseLabel={t("approval.all.refuse")}
      onApprove={() => onDecide(scope, "approve")}
      onRefuse={() => onDecide(scope, "refuse")}
      disabled={busy || more.pending}
      more={more.entries}
      moreTitle={title}
      request
    />
  );
}

/**
 * The ⋯ of a card of several, as the web's foot (ADR 0273, addendum of 2026-12-16): "Aprovar sempre: <request>" for
 * each kind offered there, approving that kind's requests and the agent's next ones while the others keep waiting;
 * faint with why when none is; and "Mudar quando perguntar".
 */
function useGroupEntries(list: Approval[], name: string, onApproved: (ids: string[]) => void) {
  const { t, i18n } = useTranslation();
  const kinds = approveAlwaysGroupEntries(t, list, name || t("channel.unknownAgent"), (a) =>
    approvalHeadline(t, a, i18n.language),
  );
  const when = useWhenAsks(kinds[0]?.approval ?? list[0]);
  const always = useApproveAlwaysWith(onApproved);
  const entries: DecisionEntry[] = kinds.map((kind) => ({
    label: kind.label,
    sub: kind.sub,
    icon: "check",
    ...(kind.offered ? {} : { disabled: true }),
    onPress: kind.offered ? () => always.run(kind.approval, kind.also) : () => {},
  }));
  if (when.shown)
    entries.push({ label: t("approvalsLevel.change"), value: when.value, icon: "shield", onPress: when.open });
  return { entries, pending: always.pending };
}

/** The one request left to decide on a card of several: its own Approve, Refuse and ⋯ at the card's foot. */
function LoneDecision({ approval: a, name }: { approval: Approval; name: string }) {
  const { t, i18n } = useTranslation();
  const asks = useAskStore();
  const { approve, pending, high } = useApproveNow(a, () => asks?.settle(a.id));
  const { refuse, pending: refusing } = useRefuseApproval(a, () => asks?.settle(a.id));
  const more = useApprovalEntries(a, name, () => approve(true));
  return (
    <ApprovalDecision
      high={high}
      {...decisionLabels(t, a, high)}
      onApprove={() => approve()}
      onRefuse={refuse}
      disabled={pending || refusing}
      more={more}
      moreTitle={approvalHeadline(t, a, i18n.language)}
      request
    />
  );
}

/**
 * One request on a shared card, one line across the card's width: its title and where it acts (only for a connector,
 * its mark at the text's size), a tap opening its sheet, with what it will do and its own decision. Decided, its title
 * and one line of how it ended in that state's color.
 */
function ApprovalGroupItem({ approval: a, place }: { approval: Approval; place: LinePlace | undefined }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const title = approvalHeadline(t, a, i18n.language);
  const where = useApprovalWhere(a, title);
  const answer = useApprovalAnswer(a);
  const why = approvalWords(a);
  if (answer) {
    // Replaced by the agent's newer request for the same action (on the card under it), its title quiet too.
    const replaced = a.status === "canceled" && Boolean(a.supersededById);
    // Approved, but a request asked before it was refused or ran out: it never ran.
    const notRun = !place?.waitsOn && a.result?.notRunAfter ? t("approval.line.notRun") : null;
    return (
      <View style={[styles.item, styles.divided, { borderTopColor: c.line2 }, styles.itemDone]}>
        <Text variant="subhead" tone={replaced ? "muted" : "ink"} style={replaced ? undefined : styles.bold}>
          {title}
        </Text>
        {/* Decided while the card shows: how it ended fades in under its title. */}
        <Animated.View entering={reduced ? undefined : FadeIn.duration(160)}>
          <AskResult answer={notRun ? { ...answer, note: [notRun, answer.note].filter(Boolean).join("\n") } : answer} />
        </Animated.View>
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => router.push(`/approval/${a.id}`)}
      accessibilityRole="button"
      accessibilityHint={t("common.details")}
      style={({ pressed }) => [
        styles.item,
        styles.divided,
        { borderTopColor: c.line2 },
        styles.itemWords,
        pressed && styles.pressed,
      ]}
    >
      {/* The chevron after the title, on its first line: it opens its sheet. */}
      <View style={styles.itemTitle}>
        <Text variant="subhead" tone="ink" style={[styles.bold, styles.shrink]}>
          {title}
        </Text>
        <LineIcon variant="subhead" name="right" size={13} color={c.faint} />
      </View>
      {where.card ? (
        <WhereLine
          where={where.card}
          mark={where.marked ? <ApprovalMark approval={a} size={WHERE_MARK} bare /> : null}
        />
      ) : null}
      {why ? (
        <Text variant="footnote" tone="muted">
          <Spans inline={parseInline(why)} />
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * An approval in the conversation, in three rows (ADR 0273, ADR 0277): what it asks for (the action as the title and
 * where it acts, only for a connector and only what the title doesn't say, after its mark at the text's size); the
 * agent's why and any risk, then "Approve" (held for a second when the risk is high) beside "Refuse" and its ⋯
 * ("Always approve", faint with why where it is off for me, and when its agent asks: ADR 0273, addendum of
 * 2026-12-16), and "Details" opening the request's sheet with what it will write. No deadline counts down on it. Who can't decide reads who it waits for. Decided, it stays its card (ADR 0273,
 * addendum of 2026-12-14, the second round's decided card): its title, the agent's why, "Details", and how it ended in
 * the buttons' place (`AskResult` through `answer`); in Bolhas it stays the agent's bubble.
 */
export function ApprovalAsk({
  approval: a,
  origin,
  neutral,
}: {
  approval: Approval;
  origin?: ReactNode;
  neutral?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const dir = useRowDirectory();
  const roles = useRowRoles();
  const asks = useAskStore();
  // The owner it was asked under, else its agent's: a person, or a role by its name (ADR 0085, addendum of 2026-11-21).
  const owner = approvalWaitsFor(
    a,
    ownerNameIn(approvalOwnerOf(a, dir.agentById.get(a.agentId)), dir.memberById, roles),
  );
  // The same approving as Atividade's card: the haptic, the toast saying what follows; refusing asks once, in the
  // system's alert, with the reason optional.
  const { approve, pending, high } = useApproveNow(a, () => asks?.settle(a.id));
  const { refuse, pending: refusing } = useRefuseApproval(a, () => asks?.settle(a.id));
  const title = approvalHeadline(t, a, i18n.language);
  const where = useApprovalWhere(a, title);
  // Its ⋯: "Aprovar sempre", faint with why where it is off for me, and "Mudar quando perguntar".
  const more = useApprovalEntries(a, dir.agentById.get(a.agentId)?.name ?? "", () => approve(true));
  // Decided: how it ended, in the buttons' place.
  const answer = useApprovalAnswer(a);
  // Only its asker decides it, with their own access: a quiet "Ask me instead" under who decides; why, in its details.
  const meId = useRowMeId();
  const askForMe = asksAnotherAsker(a, meId ?? "");
  // The waiting line already names who decides. Without a name, explain who can act here.
  const footShown = !answer && (a.canDecide || !owner || askForMe);
  const plan = planAskOf(a);
  return (
    <AskCard
      id={a.id}
      kind="approval"
      agentId={a.agentId}
      waitsFor={answer ? null : a.canDecide ? "you" : owner ? t("ask.waitingFor", { name: owner }) : null}
      mine={approvalAsksMe(a, neutral)}
      origin={origin}
      heading={{
        title,
        where: where.card,
        mark: where.marked ? <ApprovalMark approval={a} size={WHERE_MARK} bare /> : null,
      }}
      // The agent's why only (its marks kept: code drawn as code), never a generic line under the head.
      lead={approvalWords(a) ?? ""}
      body={!answer && aheadPhase(a) === "asking" && a.runAt ? <ApprovalAheadLine approval={a} /> : undefined}
      see={{ label: t("approval.seeDetails"), onPress: () => router.push(`/approval/${a.id}`) }}
      answer={answer}
      foot={
        footShown ? (
          <AskFoot>
            {askForMe ? (
              <AskForMe items={[a]} />
            ) : a.canDecide && plan ? (
              <PlanAskButtons approval={a} ask={plan} />
            ) : a.canDecide ? (
              <ApprovalDecision
                high={high}
                {...decisionLabels(t, a, high)}
                onApprove={() => approve()}
                onRefuse={refuse}
                disabled={pending || refusing}
                more={more}
                moreTitle={title}
                request
              />
            ) : (
              // No one named to wait for: who can decide it, in the buttons' place.
              <Text variant="small" tone="muted">
                {t("approval.waitingAdmin")}
              </Text>
            )}
          </AskFoot>
        ) : undefined
      }
    />
  );
}

/**
 * "Pedir para mim" (the web's `AskForMe`), quiet under who decides: the agent asks again in my turn, so the new request
 * is mine to decide. Why only its asker decides is in the request's details.
 */
function AskForMe({ items }: { items: Approval[] }) {
  const { t, i18n } = useTranslation();
  const a = items[0] as Approval;
  const orgId = useOrgId();
  const toast = useToast();
  const meId = useRowMeId();
  const agent = useRowDirectory().agentById.get(a.agentId);
  const post = usePostMessage(orgId, a.channelId, {
    me: { id: meId ?? "" },
    mentioned: () => [a.agentId],
    onSent: () => toast({ title: t("approvals.againSent"), icon: "check" }),
  });
  if (!agent) return null;
  const title = items.map((r) => approvalHeadline(t, r, i18n.language)).join(", ");
  const body = t("approval.askForMeBody", { handle: agent.handle, title });
  return (
    <Button
      variant="text"
      size="sm"
      label={t("approval.askForMe")}
      disabled={post.isPending || post.isSuccess}
      onPress={() => sendHelpers(post).send(body, a.threadId)}
    />
  );
}

/**
 * A plan ask's answers (`planAskOf`): answer this person once beside No, then always for them (where the plan's
 * audience can take one more person: `approveAlways`) beside Everyone.
 */
function PlanAskButtons({ approval: a, ask }: { approval: Approval; ask: PlanAsk }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const asks = useAskStore();
  const decide = useDecideApproval(orgId);
  const person = firstName(ask.personName);
  const go = (decision: "approve" | "refuse", always?: true | "everyone") =>
    decide.mutate(
      { id: a.id, decision, ...(always ? { always } : {}) },
      {
        onSuccess: () => {
          if (decision === "approve") successHaptic();
          asks?.settle(a.id);
        },
        onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
      },
    );
  const off = decide.isPending;
  return (
    <>
      <AskButtons
        request
        primary={
          <Button
            variant="primary"
            size="ask"
            label={t("approval.planAsk.once", { person })}
            disabled={off}
            onPress={() => go("approve")}
          />
        }
        secondary={
          <Button
            variant="secondary"
            size="ask"
            label={t("approval.planAsk.no")}
            disabled={off}
            onPress={() => go("refuse")}
          />
        }
      />
      <AskButtons
        request
        primary={
          <Button
            variant="secondary"
            size="ask"
            label={t("approval.planAsk.everyone")}
            disabled={off}
            onPress={() => go("approve", "everyone")}
          />
        }
        secondary={
          a.approveAlways ? (
            <Button
              variant="secondary"
              size="ask"
              label={t("approval.planAsk.always", { person })}
              disabled={off}
              onPress={() => go("approve", true)}
            />
          ) : undefined
        }
      />
    </>
  );
}

// ── Question (ask_user) ──────────────────────────────────────────────────────

/**
 * An agent's question (`ask_user`, `meta.question`) as the request card: "Question" on its first line, the question
 * at the conversation's size, then the choices as full-width rows (`AskChoices`, a choice card's too) and "Another
 * answer" under them, a line of words, for a free answer; with no choices, just Answer. Once answered, the same card,
 * the question still its words, and the answer where the choices were. Anyone in the conversation may answer, unless
 * it is for one person: then everyone else reads who it waits for, and nothing to press. A location request is a
 * question of its own kind (`LocationCard`). While it waits, the agent's `why` (`meta.why`) stands whole under the
 * question, as the web's: what it found, or what it asks about, may be there alone.
 */
export function QuestionCard({ question, asker, why }: { question: AgentQuestion; asker?: string; why?: string }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const toast = useToast();
  const sheet = useSheet();
  const asks = useAskStore();
  const [answered, setAnswered] = useState<AgentQuestion | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const q = answered ?? question;
  const choices = q.choices ?? [];
  // Refused because it ended (someone answered, its run stopped): the card closes here, even if no event came.
  const [ended, setEnded] = useState(false);
  const refused = (err: unknown, failed: string) => {
    if ((err as { status?: number }).status !== 409) return toast({ title: failed, icon: "x" });
    asks?.settle(q.id);
    setEnded(true);
    setAnswered({ ...q, status: "answered", answer: null, answeredByUserId: null });
  };

  const answer = (input: { choice: string } | { text: string }) => {
    setPicking("choice" in input ? input.choice : null);
    return api.questions
      .answer(orgId, q.id, input)
      .then((res) => {
        asks?.settle(q.id);
        setAnswered({ ...res, answer: res.answer ?? ("choice" in input ? input.choice : input.text) });
        return true;
      })
      .catch((err: unknown) => {
        refused(err, t("mobile.app.failed"));
        return false;
      })
      .finally(() => setPicking(null));
  };
  const [skipping, setSkipping] = useState(false);
  const skip = () => {
    setSkipping(true);
    api.questions
      .dismiss(orgId, q.id)
      .then((res) => {
        asks?.settle(q.id);
        setAnswered(res);
      })
      .catch((err: unknown) => refused(err, t("question.skipFailed")))
      .finally(() => setSkipping(false));
  };
  const busy = picking !== null || skipping;
  const reason = why?.trim() ? (
    <Text variant="footnote" tone="muted">
      <Spans inline={parseInline(why)} />
    </Text>
  ) : null;

  // Answered, or closed with no answer: the same card, the question still its words, and who answered what where
  // the choices were.
  if (q.status === "answered") {
    const who = q.answeredByUserId && q.answeredByUserId !== meId ? dir.memberById.get(q.answeredByUserId)?.name : null;
    const said = markName(breaksAfterSlashes(q.answer ?? ""));
    const words = q.withdrawn
      ? t("question.withdrawn", agentGrammar(dir.anyAgent(q.agentId)?.name ?? t("channel.unknownAgent")))
      : q.dismissed
        ? who
          ? t("question.dismissed", { name: who })
          : t("question.dismissedByYou")
        : q.answer === null
          ? t(ended ? "mobile.chat.question.taken" : "mobile.chat.question.closed")
          : who
            ? t("mobile.chat.question.answered", { name: who, answer: said })
            : t("mobile.chat.question.answeredByYou", { answer: said });
    return (
      <AskCard
        id={q.id}
        kind="question"
        agentId={q.agentId}
        waitsFor={null}
        lead={q.text}
        answer={{
          done: q.answer !== null && !q.withdrawn && !q.dismissed,
          words,
          time: q.answeredAt ? whenAt(t, i18n.language, q.answeredAt) : undefined,
        }}
        // In a conversation it folds to how it ended, as the web's.
        receipt={words}
      />
    );
  }
  // A free answer in a sheet: "Another answer" under the choices, or the question's main button.
  const write = () =>
    sheet.open(
      <PromptForm
        title={q.text}
        placeholder={t("mobile.chat.question.placeholder")}
        submitLabel={t("mobile.app.send")}
        limit={{ max: MAX_MESSAGE_LENGTH, fix: t("mobile.choices.tooLongFix") }}
        keep={`question:${q.id}`}
        onSubmit={(text) =>
          answer({ text }).then((sent) => {
            sheet.close();
            return sent;
          })
        }
      />,
    );
  if (!questionWaitsOn(q, meId)) {
    const person = dir.memberById.get(q.requestedForUserId ?? "")?.name ?? t("channel.unknownPerson");
    return (
      <AskCard
        id={q.id}
        kind="question"
        agentId={q.agentId}
        waitsFor={t("ask.waitingFor", { name: person })}
        lead={q.text}
        notice={reason}
      />
    );
  }
  return (
    <AskCard
      id={q.id}
      kind="question"
      agentId={q.agentId}
      asker={asker}
      waitsFor="you"
      lead={q.text}
      notice={reason}
      // Its answers, then "Another answer" their last line (a free answer in a sheet), as the web's.
      body={
        choices.length > 0 ? (
          <AskChoices
            options={choices.map((label) => ({ label }))}
            picked={picking === null ? null : choices.indexOf(picking)}
            busy={busy}
            onPick={(i) => void answer({ choice: choices[i] ?? "" })}
            other={{ label: t("ask.otherAnswer"), onPress: write }}
          />
        ) : undefined
      }
      foot={
        <AskFoot>
          {/* The request cards' decision: with choices, Skip alone, a key across the card; with none, "Answer", the
              card's one strong button, and Skip beside it. */}
          <AskButtons
            request
            primary={
              choices.length > 0 ? null : (
                <Button variant="primary" size="ask" label={t("question.answer")} disabled={skipping} onPress={write} />
              )
            }
            secondary={
              <Button
                variant="ghost"
                size="ask"
                muted
                label={t("question.skip")}
                loading={skipping}
                disabled={picking !== null}
                onPress={skip}
              />
            }
          />
        </AskFoot>
      }
    />
  );
}

/** One of a request's options: its words, and under them what it adds (a muted line). */
export interface AskOption {
  label: string;
  detail?: string | null | undefined;
  /** Its number before its words ("1", "2"), where the options are numbered (a choice card's). */
  mark?: string | undefined;
}

/**
 * A request's options as full-width rows, a question's choices and a choice card's options alike (ADR 0124): the
 * option's words in the card's text, medium, what it adds a muted line under them, its number (where it has one) on
 * their first line. The one picked fills in ink. Each is the kit's press: it eases down under the finger and taps
 * once (the answer adds none). In a request of a conversation each is a key of the card, as its other buttons are
 * (white and lifted on the agent's bubble, the plate's gray on a white card), 8 from its edges with their corner (ADR
 * 0273, addendum of 2026-12-14, the second round). `other` ("Another answer", "Use another") is its last line, as the
 * web's: an answer of one's own, so no plate of its own, its words quiet and, beside numbered options, a pen in their
 * column; what was written there before shows under its words, filled in ink once it is the pick.
 */
export function AskChoices({
  options,
  picked,
  busy,
  onPick,
  other,
}: {
  options: AskOption[];
  picked: number | null;
  busy: boolean;
  onPick: (index: number) => void;
  other?: { label: string; onPress: () => void; picked?: boolean; detail?: string | null } | null;
}) {
  const c = useColors();
  // On a message's card, each option is a well of the page's color, as its other parts; on a request's, a key.
  const well = useCardWell();
  const keys = useContext(DecisionKeys);
  const edges = useContext(DecisionEdges);
  const numbered = options.some((o) => o.mark);
  const row = (on: boolean, plate: boolean) => [
    styles.optBox,
    edges ? styles.optKey : null,
    { backgroundColor: on ? c.ink : plate ? (keys?.fill ?? well) : "transparent" },
    keys?.lift && plate && !on ? { boxShadow: keys.lift } : null,
  ];
  return (
    <View style={[styles.opts, edges ? { marginHorizontal: DECISION_CLEAR - edges.x } : null]}>
      {options.map((o, i) => {
        const on = picked === i;
        const ink = on ? c.bg : c.ink;
        return (
          <PressScale
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list that never reorders, where two may share words
            key={i}
            to={0.98}
            disabled={busy}
            onPress={() => onPick(i)}
            accessibilityRole="button"
            accessibilityLabel={[o.mark, o.label, o.detail].filter(Boolean).join(". ")}
            accessibilityState={{ selected: on, disabled: busy }}
            style={row(on, true)}
            contentStyle={styles.opt}
          >
            <View style={styles.optLine}>
              {o.mark ? (
                <Text variant="subhead" style={[styles.optMark, { color: on ? c.bg : c.muted }]}>
                  {o.mark}
                </Text>
              ) : null}
              <View style={styles.optWords}>
                <Text variant="subhead" style={[styles.optText, { color: ink }]}>
                  {o.label}
                </Text>
                {o.detail ? (
                  <Text variant="footnote" style={{ color: on ? c.bg : c.muted }}>
                    {o.detail}
                  </Text>
                ) : null}
              </View>
            </View>
          </PressScale>
        );
      })}
      {other ? (
        <PressScale
          to={0.98}
          disabled={busy}
          onPress={other.onPress}
          accessibilityRole="button"
          accessibilityLabel={[other.label, other.detail].filter(Boolean).join(". ")}
          accessibilityState={{ selected: Boolean(other.picked), disabled: busy }}
          style={row(Boolean(other.picked), false)}
          contentStyle={styles.opt}
        >
          <View style={styles.optLine}>
            {numbered ? (
              <View style={styles.optPen}>
                <LineIcon variant="subhead" name="pen" size={12} color={other.picked ? c.bg : c.muted} />
              </View>
            ) : null}
            <View style={styles.optWords}>
              <Text variant="subhead" style={[styles.optText, { color: other.picked ? c.bg : c.muted }]}>
                {other.label}
              </Text>
              {other.detail ? (
                <Text variant="footnote" style={{ color: other.picked ? c.bg : c.muted }}>
                  {other.detail}
                </Text>
              ) : null}
            </View>
          </View>
        </PressScale>
      ) : null}
    </View>
  );
}

// ── Thread link ──────────────────────────────────────────────────────────────

/** "3 respostas" with who wrote; opens the thread. */
export function ThreadLink({ thread }: { thread: ThreadInfo }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const surface = useSurface();
  // In a message, the conversation's shape, as its bubbles and cards.
  const cardCorners = useMessageCardCorners();
  const when = useWhen();
  const now = useNow(WORK_TICK_MS);
  // How its work stands, as the web's chip says it (ADR 0084 addendum): one state, and how long in place of the time.
  const state = thread.state === "open" ? threadWorkState(thread) : null;
  const tone = state ? threadWorkTone(state) : null;
  // At work, its worker's face leads, in its aura: the one sign of its work (ADR 0084 §26).
  const worker = tone === "working" ? thread.worker : null;
  const works = (f: { type: string; id: string | null }) => f.type === "agent" && f.id === worker;
  const faces = worker
    ? [{ type: "agent" as const, id: worker }, ...threadFaces(thread.participants, 3).filter((f) => !works(f))].slice(
        0,
        2,
      )
    : threadFaces(thread.participants, 2);
  const work = state ? threadWorkWord(t, state, { at: thread.laterAt, locale: i18n.language, now }) : null;
  // A return already says when it comes. Give a personal request room for "Waiting for you" on a narrow phone.
  const held = state && state !== "later" && state !== "needsYou" ? workTime(i18n.language, thread.since, now) : null;
  // From the touch on: its replies load while the finger is down, so it opens on them, at its end.
  const prefetch = usePrefetchConversation(useOrgId());
  return (
    <PressScale
      onPressIn={() => prefetch(thread.channelId, thread.id)}
      onPress={() => router.push(chatHref(thread.channelId, thread.id))}
      accessibilityRole="button"
      accessibilityLabel={[t("mobile.chat.replies", { count: thread.replyCount }), work].filter(Boolean).join(". ")}
      // A 36-point link under the message: the slop gives it the 44 a finger needs.
      hitSlop={{ top: (TOUCH - THREAD_LINK) / 2, bottom: (TOUCH - THREAD_LINK) / 2 }}
      // As wide as its words: the press area keeps the link's size.
      fill={false}
      style={[styles.tlinkBox, surface, cardCorners]}
      contentStyle={styles.tlink}
    >
      <FacePile size={20} ground={surface.backgroundColor} atWork={faces.map(works)} style={styles.faces}>
        {faces.map((f) => (
          <Face key={`${f.type}:${f.id}`} who={f} size={20} live={false} mode={works(f) ? "run" : "idle"} />
        ))}
      </FacePile>
      {thread.replyCount > 0 ? (
        <>
          <Count value={thread.replyCount} size={13} />
          <Text variant="label" tone="ink2">
            {t("mobile.chat.repliesWord", { count: thread.replyCount })}
          </Text>
        </>
      ) : (
        <Text variant="label" tone="ink2">
          {t("mobile.chat.thread")}
        </Text>
      )}
      {state ? (
        <View style={styles.tstate}>
          {tone === "working" ? null : tone === "you" ? (
            <WaitMark size={8} still />
          ) : (
            <Icon name="clock" size={14} color={c.faint} />
          )}
          <Text
            variant="footnote"
            numberOfLines={1}
            style={[
              styles.bold,
              styles.shrink,
              { color: tone === "working" ? c.agent : tone === "you" ? c.amberInk : c.muted },
            ]}
          >
            {work}
          </Text>
        </View>
      ) : thread.state === "closed" ? (
        <View style={styles.tstate}>
          <Icon name="check" size={14} color={c.faint} />
          <Text variant="footnote" numberOfLines={1} style={[styles.bold, { color: c.muted }]}>
            {t("threads.status.closed")}
          </Text>
        </View>
      ) : null}
      {!state || held ? (
        <Text variant="footnote" tone="faint" numberOfLines={1} style={styles.shrink}>
          {state ? ` · ${held}` : ` · ${when.short(thread.lastActivityAt)}`}
        </Text>
      ) : null}
      <Disclosure />
    </PressScale>
  );
}

/** A dedicated session opens like any thread, even before its first reply. A launch inside a discussion opens details. */
export function CodingThreadLink({
  id,
  channelId,
  rootId,
  thread,
  agent,
  nameShown,
  inThread,
  acknowledged,
  readOnly,
}: {
  id: string;
  channelId: string;
  rootId: string;
  thread: ThreadInfo | undefined;
  agent: string;
  nameShown: boolean;
  inThread: boolean;
  acknowledged: boolean;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { task, data } = useCodingTask(orgId, id);
  const prefetch = usePrefetchConversation(orgId);
  const sheet = useSheet();
  const c = useColors();
  const surface = useSurface();
  const cardCorners = useMessageCardCorners();
  // A lost app connection must leave the agent's conversation accessible.
  const current = data?.id === id && (!data.threadId || data.threadId === rootId) ? data : undefined;
  const opensThread = !inThread && (acknowledged || thread?.id === rootId || !!current?.threadId);
  if (!opensThread && !current)
    return task.isPending ? <SkeletonList rows={1} /> : <LoadFailed onRetry={() => void task.refetch()} />;
  const visible = task.isError || (opensThread && current?.threadId !== rootId) ? undefined : current;
  const { signal, action, replies } = codingEntry(visible, opensThread, readOnly, thread?.replyCount);
  const link = acknowledged ? codingThreadLink(visible, readOnly) : action;
  const app = visible && codingAppLabel(visible.provider);
  const via = app && agent && (acknowledged || !nameShown) ? t("coding.via", { agent, app }) : app;
  const title = thread?.title?.trim() || current?.title.trim();
  // Keep the title and session context available to VoiceOver even when the action is the only visible text.
  const label = [
    title,
    via,
    signal && t(signal.key),
    replies && t("mobile.chat.replies", { count: replies }),
    t(signal?.key === link ? action : link),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <PressScale
      onPressIn={opensThread ? () => prefetch(channelId, rootId) : undefined}
      onPress={() => {
        if (opensThread)
          router.push(action === "question.answer" ? chatEndHref(channelId, rootId) : chatHref(channelId, rootId));
        else
          sheet.open(<CodingDetails id={id} threadId={current?.threadId ?? null} agent={agent} readOnly={readOnly} />);
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: (TOUCH - THREAD_LINK) / 2, bottom: (TOUCH - THREAD_LINK) / 2 }}
      fill={false}
      style={[styles.tlinkBox, surface, cardCorners]}
      contentStyle={styles.tlink}
    >
      {visible ? <ProviderLogo id={visible.provider} size="xs" /> : null}
      {acknowledged ? (
        <Text variant="label" tone="ink2" style={styles.shrink}>
          {t(link)}
        </Text>
      ) : (
        <>
          <Text variant="label" tone="ink2" style={styles.shrink}>
            {title ? `${title}\n` : null}
            {via || t(action)}
            {signal ? (
              <Text variant="footnote" style={{ color: c[signal.color] }}>
                {"  "}
                <InlineIcon name={signal.icon} variant="footnote" color={c[signal.color]} />
                {t(signal.key)}
              </Text>
            ) : null}
          </Text>
          <Icon
            name={action === "question.answer" ? "replyTo" : opensThread ? "reply" : "info"}
            size={14}
            color={c.muted}
          />
          {replies ? <Count value={replies} size={13} /> : null}
        </>
      )}
      <Disclosure />
    </PressScale>
  );
}

/**
 * Under a picture, a video, a PDF or a page posted in a conversation, once it has comments (ADR 0208): who commented,
 * "3 comments on the image" and when, the look of a thread's link; a tap opens the file, its conversation under it.
 */
export function FileCommentsLink({
  talk,
  media,
  onPress,
}: {
  talk: Pick<FileConversation, "count" | "lastAt" | "participants">;
  media: "image" | "video" | "pdf" | "page";
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const surface = useSurface();
  // In a message, the conversation's shape, as its bubbles and cards.
  const cardCorners = useMessageCardCorners();
  const when = useWhen();
  const faces = threadFaces(talk.participants, 2);
  const label = t(`files.comments.line.${media}` as "files.comments.line.image", { count: talk.count });
  return (
    <PressScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: (TOUCH - THREAD_LINK) / 2, bottom: (TOUCH - THREAD_LINK) / 2 }}
      fill={false}
      style={[styles.tlinkBox, surface, cardCorners]}
      contentStyle={styles.tlink}
    >
      <FacePile size={20} ground={surface.backgroundColor} style={styles.faces}>
        {faces.map((f) => (
          <Face key={`${f.type}:${f.id}`} who={f} size={20} live={false} />
        ))}
      </FacePile>
      <Text variant="label" tone="ink2" numberOfLines={1} style={styles.shrink}>
        {label}
      </Text>
      {talk.lastAt ? (
        <Text variant="footnote" tone="faint" numberOfLines={1}>
          {` · ${when.short(talk.lastAt)}`}
        </Text>
      ) : null}
      <Disclosure />
    </PressScale>
  );
}

/**
 * Under a message of a channel whose agents reply in threads (ADR 0214), before its thread has a reply: "Ada is
 * replying in the thread", opening it. The thread's own link takes its place with the first reply.
 */
export function ThreadReplyingLink({
  channelId,
  threadId,
  agentIds,
}: {
  channelId: string;
  threadId: string;
  agentIds: string[];
}) {
  const { t } = useTranslation();
  const dir = useRowDirectory();
  const surface = useSurface();
  // In a message, the conversation's shape, as its bubbles and cards.
  const cardCorners = useMessageCardCorners();
  const label = t("threads.line.replying", {
    count: agentIds.length,
    names: joinNames(
      agentIds.map((id) => dir.agentById.get(id)?.name ?? ""),
      t,
    ),
  });
  return (
    <PressScale
      onPress={() => router.push(chatHref(channelId, threadId))}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: (TOUCH - THREAD_LINK) / 2, bottom: (TOUCH - THREAD_LINK) / 2 }}
      fill={false}
      style={[styles.tlinkBox, surface, cardCorners]}
      contentStyle={styles.tlink}
    >
      {/* Each replying agent's face in its own aura (ADR 0084 §26), never one sign in the first one's colour. */}
      <FacePile size={20} ground={surface.backgroundColor} atWork={agentIds.map(() => true)} style={styles.faces}>
        {agentIds.slice(0, 2).map((id) => (
          <Face key={id} who={{ type: "agent", id }} size={20} live={false} mode="run" />
        ))}
      </FacePile>
      <Text variant="label" tone="ink2" numberOfLines={1} style={styles.shrink}>
        {label}
      </Text>
      <Disclosure />
    </PressScale>
  );
}

/** The thread's link under a message: 36 drawn, its target grown to 44. */
const THREAD_LINK = 36;

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  bold: { fontWeight: "600" },
  // A thread's state beside its count: the mark centred on the words' line, 4 apart.
  tstate: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
  flip: { transform: [{ rotate: "180deg" }] },
  pressed: { opacity: 0.85 },
  // Requests sharing one card: blocks edge to edge across the card, each with a hairline above (never a plate in a
  // card), decided ones quieter.
  items: { marginTop: 2, marginHorizontal: -16 },
  // A run's requests, unfolded under it or in the name line's place: the same blocks.
  nested: { marginHorizontal: -16 },
  // A request's or a run's block: its words, then its buttons under them, the card's gap between.
  item: { gap: 8 },
  divided: { paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
  itemDone: { opacity: 0.7 },
  // A request's words, the card's whole width from its edge (no mark beside them): its title, where, its why.
  itemWords: { alignSelf: "stretch", gap: 2 },
  // Its title and the chevron after it, on the title's first line.
  itemTitle: { flexDirection: "row", alignItems: "flex-start", gap: 3 },
  runMore: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", marginTop: 4 },
  // A question's answers: full-width rows in the card's strip.
  opts: { gap: 8 },
  // A choice: its box (the color, the corner) and the row inside it, which grows with its words.
  optBox: { borderRadius: 14 },
  // On a request in a conversation: the corner of its buttons, a key of the card.
  optKey: { borderRadius: RADIUS.md },
  // "Another answer"'s pen beside numbered options: in their number's column, on the words' first line.
  optPen: { minWidth: 12 },
  opt: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: TOUCH,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  // An option's word, as every card's options: the card's text (15), medium.
  optText: { flexShrink: 1, fontWeight: "500" },
  // Its number on the words' first line, then its words and what it adds under them.
  optLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 12 },
  optWords: { flex: 1, minWidth: 0 },
  optMark: { minWidth: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  tlinkBox: { alignSelf: "flex-start", maxWidth: "100%", borderRadius: 10 },
  // Its faces start where the bubble's words over it do (`MESSAGE_CARD_X`), as every card's content.
  tlink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: THREAD_LINK,
    paddingHorizontal: MESSAGE_CARD_X,
  },
  faces: { marginRight: 2 },
});
