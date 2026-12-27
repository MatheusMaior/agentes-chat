import {
  ApiError,
  type Approval,
  useApproval,
  useApprovalTrigger,
  useDecideApproval,
  useRoutineZone,
} from "@agenteschat/client";
import { asOfNow } from "@agenteschat/client/lib/approval-card";
import { approvalWords } from "@agenteschat/client/lib/approval-origin";
import { approvalChange } from "@agenteschat/client/lib/approval-review";
import {
  alwaysRoutineName,
  approvalPostFiles,
  approvalWaitsFor,
  approveAlwaysWords,
} from "@agenteschat/client/lib/approval-words";
import { capitalize, nextLabel, whenAt } from "@agenteschat/client/lib/format";
import { plainLine } from "@agenteschat/client/lib/markdown";
import { sentText, visibleText } from "@agenteschat/client/lib/text";
import { LinearGradient } from "expo-linear-gradient";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import {
  Button,
  EmptyState,
  GroupedList,
  GroupedRow,
  IconButton,
  LineIcon,
  Locked,
  SHEET_BAR,
  SHEET_X,
  SheetScreen,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SHEET_TOP } from "@/ui/Sheet";
import { CardSky } from "../chat/asks";
import { useApprovalAnswer } from "../chat/cards";
import { markedParts, parseInline } from "../chat/logic";
import { Spans } from "../chat/MessageSpans";
import { withOpacity } from "../chat/turn";
import { chatHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, useNow, useOrgId, useOwnerRoles } from "../shared/hooks";
import { useKeptText } from "../shared/kept-text";
import { genderOf } from "../shared/logic";
import { approvalOwnerOf, ownerNameIn } from "../shared/owner";
import { TextArea } from "../shared/TextArea";
import { ApprovalDecision } from "./ApprovalDecision";
import {
  approvalRisk,
  approvalTable,
  approveAlwaysLabel,
  approveAlwaysOffered,
  approveAlwaysOffWhy,
  approveAlwaysToast,
} from "./logic";
import {
  ApprovalAheadLine,
  ApprovalChangePreview,
  ApprovalEmailLetter,
  ApprovalMark,
  ApprovalPreview,
  ApprovalWarningLine,
  approvalHeadline,
  decisionHaptic,
  decisionLabels,
  hasApprovalPreview,
  MayHoldInside,
  PlainWords,
  PostFilesPreview,
  promptRefusal,
  refusalHelp,
  useApprovalWhere,
  useConnectorNamer,
} from "./parts";

const ANDROID = Platform.OS === "android";

/**
 * A request, from anywhere (deep link `approval/<id>`: the inbox, a card's "See the whole request", a push), as the
 * conversation's request card in the system's sheet, sized to what it holds (ADR 0273, ADR 0277): the agent's sky
 * across its top; a first line with the agent's face and who asks ("Ada asks for your approval") and the sheet's
 * close; the agent's own words; what it does and where (the card's heading, a step quieter); its one warning; what
 * will change, drawn small and cut (an email, the text it writes) with "See the whole text ›" opening it whole; then
 * plain rows, "Always approve" as a switch where its kind allows it and "Request details ›" (the values it runs with,
 * where it came from, who may decide and, for who manages its agent, when that agent asks); then "Approve", the kit's
 * ink (held for high risk), and "Refuse" beside it. Two sizes of text (the body's and the subhead's), one
 * weight but on the buttons, one margin. Nothing counts down here.
 *
 * One to read first (`Approval.readFirst`) is whole here, never cut: what it answers, then the email or every value it
 * runs with, and its decision under all of it, the one place of the phone that approves it.
 *
 * Decided, the same sheet says it in the past ("Ada asked for your approval"), keeps what it does and what changed,
 * and one line in that state's color takes the buttons' place, with when.
 *
 * Refuse asks as the cards do: the system's alert with the optional reason on iOS; where alerts take no text (Android)
 * the reason field shows in the sheet in answer to the tap, with Cancel and Refuse. The deep link's `refuse` (Android's
 * cards) opens there, the keyboard down until the person taps the field; its Cancel closes the sheet, as the alert's
 * leaves everything as it was.
 */
export function ApprovalSheet({
  id,
  refuse: startRefusing = false,
  onClose,
}: {
  id: string;
  refuse?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const now = useNow();
  const c = useColors();
  const approval = useApproval(orgId, id);
  const a = approval.data ? asOfNow(approval.data, now) : undefined;
  const name = (a && dir.agentById.get(a.agentId)?.name) || t("channel.unknownAgent");
  const [refusing, setRefusing] = useState(startRefusing);

  let body: ReactNode;
  if (!a) {
    body =
      approval.error instanceof ApiError && approval.error.status === 404 ? (
        <EmptyState size="inline" title={t("mobile.approval.notFound")} />
      ) : approval.isError ? (
        <LoadFailed onRetry={() => void approval.refetch()} />
      ) : (
        // Loading: the request's own shape, never a spinner; its rows at the sheet's edges.
        <View style={styles.bleed}>
          <SkeletonList rows={2} />
        </View>
      );
  } else {
    body = (
      <Request
        approval={a}
        name={name}
        refusing={refusing}
        startRefusing={startRefusing}
        onRefusing={setRefusing}
        onClose={onClose}
      />
    );
  }

  return (
    <SheetScreen fit flat>
      <View style={styles.page}>
        {a ? <CardSky agentId={a.agentId} fill={c.grouped} ended={a.status !== "pending"} style={styles.sky} /> : null}
        <View style={styles.head}>
          {a ? <AgentFace agentId={a.agentId} size={FACE} live={false} /> : null}
          <Text variant="subhead" tone="muted" style={styles.grow} accessibilityRole="header">
            {a ? <HeadWords approval={a} name={name} /> : ""}
          </Text>
          <View style={ANDROID ? styles.closeOut : null}>
            <IconButton icon="x" bar label={t("mobile.common.close")} onPress={onClose} />
          </View>
        </View>
        {body}
      </View>
    </SheetScreen>
  );
}

/**
 * Who asks, on the sheet's first line: "Ada asks for your approval" while it waits on me, "Ada asks for approval"
 * while it waits on someone else; once decided, in the past ("Ada asked for your approval"), "your" when I decided it.
 */
function HeadWords({ approval: a, name }: { approval: Approval; name: string }) {
  const { t } = useTranslation();
  const meId = useMeId();
  const mine = a.canDecide || (meId !== null && a.decidedByUserId === meId);
  const key =
    a.status === "pending"
      ? mine
        ? "mobile.approval.sheet.asks"
        : "mobile.approval.sheet.asksOther"
      : mine
        ? "mobile.approval.sheet.asked"
        : "mobile.approval.sheet.askedOther";
  return <>{t(key, { name })}</>;
}

type Trigger = NonNullable<Approval["trigger"]>;
type Directory = ReturnType<typeof useDirectory>;

/** "Em resposta a Ana": who wrote the message a request's run answers, by name when there is one to show. */
function triggerHead(t: TFunction, trigger: Trigger, dir: Directory) {
  const { type, id } = trigger.author;
  const name = !id
    ? undefined
    : type === "person"
      ? dir.memberById.get(id)?.name
      : type === "agent"
        ? dir.agentById.get(id)?.name
        : undefined;
  return name ? t("approval.trigger.from", { name }) : t("approval.trigger.plain");
}

function Request({
  approval: a,
  name,
  refusing,
  startRefusing,
  onRefusing,
  onClose,
}: {
  approval: Approval;
  name: string;
  refusing: boolean;
  startRefusing: boolean;
  onRefusing: (on: boolean) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const roles = useOwnerRoles();
  const toast = useToast();
  const decide = useDecideApproval(orgId);
  const { text: reason, write: setReason, forget } = useKeptText(`refusal:${a.id}`);
  const [always, setAlways] = useState(false);
  const g = genderOf(name);
  const pending = a.status === "pending";
  const zone = useRoutineZone(orgId, a.routineId);
  const runAt = a.runAt ? nextLabel(i18n.language, a.runAt, zone) : null;
  const title = approvalHeadline(t, a, i18n.language);
  const high = approvalRisk(a) === "high";
  // What led to it: the message its run answers, to open in its conversation.
  const trigger = useApprovalTrigger(orgId, a.id, Boolean(a.runId)).data;

  // The sheet can be closed before the answer comes: it still says how the decision went, and closes nothing else.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  /** `withAlways`: "Always approve", this one and the agent's next ones of its kind; `why`: a refusal's reason. */
  const done = (decision: "approve" | "refuse", withAlways = false, why = reason) => {
    decisionHaptic(decision);
    const answer = {
      id: a.id,
      decision,
      ...(withAlways ? { always: true } : {}),
      ...(decision === "approve" && a.readFirst ? { read: true } : {}),
      ...(decision === "refuse" && why.trim() ? { reason: why.trim() } : {}),
    };
    decide.mutateAsync(answer).then(
      () => {
        forget();
        toast({
          ...(withAlways
            ? approveAlwaysToast(t, name, alwaysRoutineName(t, a))
            : {
                title: decision === "approve" ? t("mobile.approval.approved") : t("mobile.approval.refused"),
                subtitle:
                  decision === "approve"
                    ? runAt
                      ? t("mobile.approval.approvedAhead", { when: runAt })
                      : t(`mobile.approval.approvedSub${g}`, { name })
                    : refusalHelp(t, a, name, "refusedSub"),
              }),
          agentId: a.agentId,
        });
        if (open.current) onClose();
      },
      () => toast({ title: t("mobile.app.failed"), icon: "x" }),
    );
  };

  // Refuse: the system's alert where it takes the reason (iOS), else the field in the sheet. A switch the agent asks to
  // have turned on is left off at once, as on its card: "Not now" has nothing to explain.
  const askRefusal = () => {
    if (a.tool === "request_permission") return done("refuse");
    if (Platform.OS === "ios") promptRefusal(t, a, name, (why) => done("refuse", false, why));
    else onRefusing(true);
  };

  const heading = <Heading approval={a} title={title} />;
  const whyHelp = refusalHelp(t, a, name, "whyPlaceholder");
  if (refusing)
    return (
      <>
        {heading}
        <Text variant="subhead" tone="muted">
          {t("mobile.approval.refuseTitle")}
        </Text>
        <Locked when={decide.isPending}>
          <TextArea
            value={reason}
            onChangeText={setReason}
            placeholder={whyHelp ?? t("approvals.refusePlaceholder")}
            accessibilityLabel={whyHelp ?? t("approvals.refuseLabel")}
            // Shown by Refuse in the sheet: the person is already writing. Opened on it: they tap it first.
            autoFocus={!startRefusing}
          />
        </Locked>
        <View style={styles.pair}>
          <View style={styles.half}>
            <Button
              variant="secondary"
              wide
              label={t("mobile.common.cancel")}
              disabled={decide.isPending}
              onPress={startRefusing ? onClose : () => onRefusing(false)}
            />
          </View>
          <View style={styles.half}>
            <Button
              variant="primary"
              wide
              label={t("mobile.approval.refuse")}
              loading={decide.isPending}
              onPress={() => done("refuse")}
            />
          </View>
        </View>
      </>
    );

  // Who decides when it isn't me: the people it names, else the owner it was asked under or its agent's (a person, or a
  // role: ADR 0085, addendum of 2026-11-21), else who administers.
  const ownerOf = approvalOwnerOf(a, dir.agentById.get(a.agentId));
  const ownerName = ownerNameIn(ownerOf, dir.memberById, roles);
  const owner = approvalWaitsFor(a, ownerName);
  const holders = !a.approvers?.label && ownerOf.ownerRoleId ? ownerName : undefined;
  const lead = pending ? approvalWords(a) : null;
  const offersAlways = pending && a.canDecide && approveAlwaysOffered(a);
  const alwaysScope = offersAlways ? approveAlwaysWords(t, a) : "";
  // Off for me: faint with why, never hidden from who decides it (ADR 0273, addendum of 2026-12-16).
  const alwaysOff = pending && a.canDecide && !offersAlways ? approveAlwaysOffWhy(t, a, name) : null;
  return (
    <>
      {/* The agent's words, as on its card: the body's size, regular, in ink (code drawn as code). */}
      {lead ? (
        <Text variant="body">
          <Spans inline={parseInline(lead)} />
        </Text>
      ) : null}
      {heading}
      {pending ? <ApprovalWarningLine approval={a} /> : null}
      {pending ? <ApprovalAheadLine approval={a} /> : null}
      {trigger?.from ? (
        <Quoted head={t("approval.trigger.email", { from: visibleText(trigger.from) })} at={trigger.at}>
          {sentText(trigger.text)}
        </Quoted>
      ) : trigger ? (
        <GroupedList>
          <GroupedRow
            key="trigger"
            label={triggerHead(t, trigger, dir)}
            sub={plainLine(trigger.text)}
            subLines={3}
            belowText={whenAt(t, i18n.language, trigger.at)}
            chevron
            onPress={() => router.push(chatHref(trigger.channelId, trigger.threadId, trigger.messageId))}
          />
        </GroupedList>
      ) : null}
      <MayHoldInside approval={a} />
      <Change approval={a}>
        {(whole) => (
          <GroupedList>
            {/* For next time, beside the decision it goes with: this one and the agent's next ones of its kind. */}
            {offersAlways ? (
              <GroupedRow
                key="always"
                label={approveAlwaysLabel(t, a)}
                sub={alwaysScope ? capitalize(alwaysScope) : undefined}
                subLines={2}
                toggle={always}
                disabled={decide.isPending}
                onPress={() => setAlways((on) => !on)}
              />
            ) : alwaysOff ? (
              <GroupedRow
                key="always"
                label={approveAlwaysLabel(t, a)}
                sub={alwaysOff}
                subLines={2}
                toggle={false}
                disabled
              />
            ) : null}
            {whole ? (
              <GroupedRow
                key="whole"
                label={a.email ? t("mobile.approval.sheet.wholeEmail") : t("approval.seeWholeText")}
                chevron
                onPress={() => router.push(`/approval-text/${a.id}`)}
              />
            ) : null}
            {/* The values it runs with, where it came from, who may decide and when its agent asks: one tap away, on
                a sheet of their own over this one. */}
            <GroupedRow
              key="details"
              label={t("approval.seeDetails")}
              chevron
              onPress={() => router.push(`/approval-details/${a.id}`)}
            />
          </GroupedList>
        )}
      </Change>
      {pending ? (
        a.canDecide ? (
          // The request's decision at the sheet's size: Approve, the kit's ink (held for high risk), and Refuse beside
          // it; what the card's ⋯ holds is above ("Always approve") and in the details.
          <View style={styles.decision}>
            <ApprovalDecision
              size="md"
              high={high}
              {...decisionLabels(t, a, high, true)}
              onApprove={() => done("approve", always)}
              onRefuse={askRefusal}
              disabled={decide.isPending}
              loading={decide.isPending}
            />
          </View>
        ) : (
          <Text variant="subhead" tone="muted">
            {holders
              ? t("mobile.approval.onlyOwnerRole", { role: holders })
              : owner
                ? t("mobile.approval.onlyOwner", { name: owner })
                : t("mobile.approval.onlyAdmins")}
          </Text>
        )
      ) : (
        <Result approval={a} />
      )}
    </>
  );
}

/**
 * What it does, under the agent's words: the action, then where it acts in the secondary ink (the card's own rule,
 * `useApprovalWhere`: only what the title doesn't say, after the service's mark at the text's size; an email, its
 * mailbox), both at the subhead's size.
 */
function Heading({ approval: a, title }: { approval: Approval; title: string }) {
  const where = useApprovalWhere(a, title);
  const line = where.card ?? (a.email ? where.target : null);
  return (
    <View>
      <Text variant="subhead">{title}</Text>
      {line ? (
        <View style={styles.where}>
          {where.marked ? (
            <LineIcon variant="subhead" size={MARK}>
              <ApprovalMark approval={a} size={MARK} bare />
            </LineIcon>
          ) : null}
          <Text variant="subhead" tone="muted" style={styles.shrink}>
            {line}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** The email an answer goes to: who wrote it and when, over its words as typed, a long one folded. */
function Quoted({ head, at, children: text }: { head: string; at: string; children: string }) {
  const { t, i18n } = useTranslation();
  return (
    <View style={styles.values}>
      <Text variant="footnote" tone="muted">
        {`${head} · ${whenAt(t, i18n.language, at)}`}
      </Text>
      {text ? <PlainWords text={text} long={text.length > 450 || text.split("\n").length > 10} lines={6} /> : null}
    </View>
  );
}

/** Every value a request to read first runs with, whole and as plain text, each under its label. */
function WholeValues({ approval: a }: { approval: Approval }) {
  const { t } = useTranslation();
  const nameOf = useConnectorNamer(a);
  return approvalTable(a, Number.POSITIVE_INFINITY, nameOf, true, t("issues.files.title")).map(
    ({ label, value }, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: two values may share a label, and their order is the request's
      <View key={i} style={styles.values}>
        <Text variant="footnote" tone="muted">
          {label ?? t("mobile.approval.sheet.service")}
        </Text>
        <PlainWords text={value || t("agentPage.empty")} />
      </View>
    ),
  );
}

/**
 * What will change, under a hairline: the text it writes (as the card draws it) or an email as it goes, cut at
 * `PREVIEW_CAP` with a fade when it runs past, then the sheet's rows (`children`, told whether it was cut: "See the whole
 * text ›" opens it whole; an email always opens whole). An action that changes no text has only the rows. One to read
 * first (`Approval.readFirst`) has all of it in place, an action that writes nothing its values.
 */
function Change({ approval: a, children }: { approval: Approval; children: (whole: boolean) => ReactNode }) {
  const c = useColors();
  const [long, setLong] = useState(false);
  if (a.readFirst)
    return (
      <>
        <View style={[styles.preview, styles.whole, { borderTopColor: c.separator }]}>
          {a.email ? <ApprovalEmailLetter email={a.email} full flat /> : <WholeValues approval={a} />}
        </View>
        {children(false)}
      </>
    );
  const change = approvalChange(a);
  const files = approvalPostFiles(a);
  const shown = files ? (
    <View style={styles.whole}>
      <PostFilesPreview files={files} />
      {change ? <ApprovalChangePreview change={change} /> : null}
    </View>
  ) : change ? (
    <ApprovalChangePreview change={change} />
  ) : hasApprovalPreview(a) ? (
    <ApprovalPreview approval={a} />
  ) : null;
  if (!shown) return <>{children(false)}</>;
  return (
    <>
      <View style={[styles.preview, { borderTopColor: c.separator }]}>
        <View style={styles.cut}>
          {/* Its own height, uncut: whether it runs past the cap. */}
          <View onLayout={(e) => setLong(e.nativeEvent.layout.height > PREVIEW_CAP + 1)}>{shown}</View>
        </View>
        {long ? (
          <LinearGradient pointerEvents="none" colors={[withOpacity(c.grouped, 0), c.grouped]} style={styles.fade} />
        ) : null}
      </View>
      {children(long || Boolean(a.email))}
    </>
  );
}

/**
 * How it ended, where the buttons were: who decided and when, in that state's color (green, red for a refusal, quiet
 * otherwise), words only; then the quiet line under it (when one approved ahead goes out, the reason) and what can
 * still be done about it (Cancel, the request it waits for).
 */
function Result({ approval: a }: { approval: Approval }) {
  const { t } = useTranslation();
  const c = useColors();
  const answer = useApprovalAnswer(a);
  if (!answer)
    return (
      <Text variant="subhead" tone="muted">
        {t("mobile.approval.status.expired")}
      </Text>
    );
  const words = markedParts(answer.words)
    .map((p) => p.text)
    .join("");
  const color = answer.done ? c.ok : answer.refused ? c.danger : c.muted;
  return (
    <View style={styles.result}>
      <Text variant="subhead" style={{ color }}>
        {answer.time ? `${words} · ${answer.time}` : words}
      </Text>
      {answer.note ? (
        <Text variant="subhead" tone="muted">
          {answer.note}
        </Text>
      ) : null}
      {answer.actions}
    </View>
  );
}

/** The agent's face on the sheet's first line, as on its card. */
const FACE = 24;
/** A service's mark on the line of where it acts: the subhead's letters. */
const MARK = 15;
/** About seven lines of a card's text: past it, what will change is cut and opens whole on its own sheet. */
const PREVIEW_CAP = 152;

const styles = StyleSheet.create({
  // One column on the sheet's margin, 16 between its parts.
  page: { gap: 16 },
  // The agent's sky across the sheet's top, behind the grabber and the first line, from edge to edge.
  sky: { top: -SHEET_TOP, left: -SHEET_X, right: -SHEET_X, height: 72 },
  // The first line where the system's bar puts its buttons: the close on the right, where the face and the words end.
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: SHEET_BAR.height,
    marginTop: ANDROID ? 0 : SHEET_BAR.top - SHEET_TOP,
    marginBottom: -4,
  },
  // Android: the close's 48 target reaches past the margin, its glyph on it (Material's bar, as `SheetBar`).
  closeOut: { marginRight: -12 },
  where: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  // What will change, under a hairline, as tall as a preview gets.
  preview: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 16 },
  whole: { gap: 12 },
  values: { gap: 4 },
  cut: { maxHeight: PREVIEW_CAP, overflow: "hidden" },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 48 },
  decision: { marginTop: 4 },
  result: { gap: 4 },
  // The rows' shape runs to the sheet's edges, as a list's rows do, not inside its margin.
  bleed: { marginHorizontal: -SHEET_X },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  pair: { flexDirection: "row", gap: 8 },
  half: { flex: 1 },
});
