import { useConsultations, useExchangeConversation } from "@agenteschat/client";
import {
  consultChoiceKey,
  consultChoiceLabel,
  consultChoiceOf,
  consultChoices,
  consultLineState,
  consultPivot,
  consultReasonText,
  lineItems,
  openableConsultation,
  thoughtWithLine,
} from "@agenteschat/client/lib/consult-group";
import { firstName, namesText } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { groupsWith } from "@agenteschat/client/lib/timeline";
import { Fragment, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Button,
  EmptyState,
  LineIcon,
  SCREEN_X,
  Segmented,
  SHEET_BAR,
  SHEET_X,
  SheetSurface,
  Text,
  useRouteSheetHeader,
  useRouteSheetScrollable,
} from "@/ui";
import { SHEET_TOP } from "@/ui/Sheet";
import { ToastAnchorInView } from "@/ui/Toast";
import { Lightbox } from "../lightbox/Lightbox";
import { chatHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { FocusLive, goBack } from "../shared/parts";
import { SheetHostProvider } from "../shared/SheetHost";
import { ChatSkeleton } from "./ChatSkeleton";
import { consultLineLabel } from "./ConsultGroup";
import { requestComposerText } from "./composer-request";
import { lineOwnItem } from "./logic";
import { RowLookContext, useConversationLook } from "./look";
import { MessageRow } from "./MessageRow";
import { MessageText } from "./MessageText";
import { ConversationRowData } from "./row-data";

/**
 * A question an agent asked another from a conversation, in a sheet over it (the web opens it in a dialog, as a
 * long message): "Theo ⇄ Iris", the question as it went to the other agent, what that
 * agent wrote and the cards it posted in the conversation (an approval, a question, a secret), drawn as the
 * conversation draws them. Read only: people don't write in the agents' DM; "Falar com o Theo" goes back to the
 * conversation with the agent that asked mentioned in its field. The DM sends the app no events: it reloads while
 * the question is out. It holds what was said for that question alone, with its own count and time; "Ver a conversa
 * inteira" puts the two agents' other questions from here around it, staying on this one. From a row of several asked agents (`group`): named as the row is ("Theo ⇄ Atlas e mais 1"),
 * with one choice per agent saying where it stands.
 */
export function ConsultationScreen({
  consultationId,
  channelId,
  group,
}: {
  consultationId: string;
  channelId: string;
  /** The questions of the row that opened it, when it stands for several agents. */
  group?: readonly string[];
}) {
  // The cards drawn here open their sheets (a question answered "do meu jeito") as in the conversation.
  // Its rows read the conversation's questions once, as the conversation's own (`ConversationRowData`).
  return (
    <ConversationRowData channelId={channelId}>
      <SheetHostProvider>
        <FocusLive>
          <SheetSurface>
            <Consultation consultationId={consultationId} channelId={channelId} group={group} />
            {/* Its messages' pictures and videos open here: the sheet presents over the app's own lightbox. */}
            <Lightbox />
          </SheetSurface>
        </FocusLive>
      </SheetHostProvider>
    </ConversationRowData>
  );
}

function Consultation({
  consultationId: opened,
  channelId,
  group,
}: {
  consultationId: string;
  channelId: string;
  group?: readonly string[];
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const meId = useMeId();
  const dir = useDirectory();
  const c = useColors();
  // An exchange between two agents reads as a conversation of two (the direct conversations' look, bubbles unless
  // the person chose otherwise), each one's name and face over its words: neither side is the reader's own.
  const twoLook = useConversationLook(true);
  const look = useMemo(() => ({ ...twoLook, names: true, faces: true }), [twoLook]);
  const insets = useSafeAreaInsets();
  const several = Boolean(group && group.length > 1);
  const listed = useConsultations(orgId, channelId, several && Boolean(channelId));
  const items = useMemo(
    // In the line's order (the list's is newest first): the choices read as asked. One the list lacks (past its end,
    // or while it loads) as the line had it, as on the web.
    () => (several ? lineItems(group ?? [], listed.data, lineOwnItem) : []),
    [several, group, listed.data],
  );
  // Several agents asking one ("Theo and Iris ⇄ Atlas"): one choice per asker, the agent they asked naming the screen.
  const pivot = consultPivot(items);
  const choices = consultChoices(items, Date.now(), pivot).filter((ch) => openableConsultation(ch.opens));
  const [pick, setPick] = useState(opened);
  const picked = consultChoiceOf(choices, items, pick) ?? choices[0];
  // On the chosen agent's own exchange as its asker asked it, so the title and "Falar com" stay on the asker.
  const consultationId = choices.length > 1 && picked ? picked.opens : pick;
  const nameOf = (id: string) => dir.agentById.get(id)?.name ?? t("mobile.chat.someone");
  // Each agent once: several exchanges with one agent name the screen as the one exchange does.
  const agents = [...new Set(choices.map((ch) => ch.agentId))];
  // The question whose two agents' whole conversation was asked for: another choice opens on its own exchange again.
  const [wholeOf, setWholeOf] = useState<string | null>(null);
  const query = useExchangeConversation(
    orgId,
    channelId,
    consultationId && channelId ? consultationId : null,
    wholeOf === consultationId,
  );
  const q = query.data?.consultation;
  const list = query.messages ?? [];
  const { own, all } = query;
  const whole = wholeOf === consultationId && Boolean(all.data);
  const openWhole = () => {
    setWholeOf(consultationId);
    if (all.isError) void all.refetch();
  };
  const firstOwn = list.find((m) => own.has(m.id))?.id;
  const lastOwn = list.findLast((m) => own.has(m.id))?.id;
  const asker = q ? dir.agentById.get(q.agentId) : undefined;
  const pivotName = pivot && pivot !== q?.agentId && agents.length > 1 ? dir.agentById.get(pivot)?.name : undefined;
  const consulted = q ? dir.agentById.get(q.consultedAgentId) : undefined;
  const from = agentGrammar(asker?.name ?? t("mobile.chat.someone"));
  const to = agentGrammar(consulted?.name ?? t("mobile.chat.someone"));
  const state = q ? consultLineState(q, Date.now()) : null;
  const reason = q ? consultReasonText(t, q, from.name) : null;
  const memberName = (id: string) => {
    const name = dir.memberById.get(id)?.name;
    return name ? firstName(name) : undefined;
  };
  // The team's right hand: whom it worked for and whose AI it took, so a stop on someone's plan reads as theirs.
  const thought = q ? thoughtWithLine(t, q.thoughtWith, memberName) : null;
  // The consulted agent's own words came: its last one is the answer. Left out (its run also answers a question
  // from another conversation), the answer shows on its own.
  const said = query.data?.messages.some((m) => m.author.id === q?.consultedAgentId && m.channelId !== channelId);
  // The two agents' names are the sheet's header, above the list and outside it: a drag on them always moves the sheet
  // (pinned inside the list, it scrolled the list unless it was at its very top). The foot lies over the list's end on
  // the sheet's own color, with its height kept free under the last row. The list is the sheet's scroll view.
  const title = q
    ? t("chat.consultPanel.title", {
        from: pivotName ?? from.name,
        to: agents.length > 1 ? namesText(t, agents.map(nameOf), 1) : to.name,
      })
    : "";
  const head = useMemo(
    () => (
      <View style={[styles.head, { backgroundColor: c.bg }]}>
        <Text variant="title" accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
      </View>
    ),
    [title, c.bg],
  );
  useRouteSheetHeader(head);
  const [footHeight, setFootHeight] = useState(0);
  const scroll = useRef<ScrollViewInstance>(null);
  useRouteSheetScrollable(scroll);
  const talk = () => {
    if (asker) requestComposerText(channelId, `@${asker.handle} `);
    goBack(chatHref(channelId));
  };
  // Where the question stands, right under its last words (later exchanges come after it).
  const outcome = (
    <>
      {thought ? (
        <Text variant="caption" tone="faint" style={styles.pad}>
          {thought}
        </Text>
      ) : null}
      {q?.status === "answered" && q.answer && !said ? (
        <View style={[styles.answer, styles.pad]}>
          <Text variant="caption" tone="faint" style={styles.bold}>
            {t("chat.consultation.answerOf", { name: to.name, context: to.context })}
          </Text>
          <MessageText body={q.answer} />
        </View>
      ) : null}
      {/* An answer kept with the agents (its run answers agents only) still says it came. */}
      {q && state && (state !== "answered" || !q.answer) ? (
        <View style={[styles.line, styles.pad]} accessibilityLiveRegion="polite">
          {state === "working" ? (
            // The consulted agent at work: its face in its aura, not a spinner in its colour (ADR 0084 §26).
            <LineIcon variant="caption" size={16} mark>
              <AgentFace agentId={q.consultedAgentId} size={16} mode="run" live={false} />
            </LineIcon>
          ) : (
            <LineIcon
              name={
                state === "delivered" || state === "answered"
                  ? "check"
                  : state === "waiting" || state === "offline" || state === "handedOn"
                    ? "wait"
                    : "clock"
              }
              size={12}
              color={c.faint}
              variant="caption"
            />
          )}
          <Text variant="caption" tone="faint" style={styles.grow}>
            {consultLineLabel(t, state, q, to)}
            {reason ? `\n${reason}` : ""}
          </Text>
        </View>
      ) : null}
    </>
  );
  // The screen's `SheetSurface` holds this (one surface: a second one stepped the sheet's colors twice in dark mode).
  return (
    <>
      <ScrollView
        ref={scroll}
        style={[styles.screen, { backgroundColor: c.bg }]}
        contentContainerStyle={[styles.list, { paddingBottom: footHeight + 12 }]}
        scrollIndicatorInsets={{ bottom: footHeight }}
      >
        {choices.length > 1 && picked ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pad}>
            <Segmented
              value={picked.opens}
              onChange={setPick}
              items={choices.map((ch) => ({
                key: ch.opens,
                label: (
                  <>
                    {consultChoiceLabel(t, i18n.language, ch, choices, nameOf)}{" "}
                    <Text variant="footnote" tone="faint">
                      {t(consultChoiceKey(ch.state, ch.item))}
                    </Text>
                  </>
                ),
              }))}
            />
          </ScrollView>
        ) : null}
        {/* Loading: the shape of the messages coming, in this conversation's look, as the conversation shows it. */}
        {query.isLoading ? (
          <View style={styles.loading}>
            <ChatSkeleton look={look} top={0} bottom={0} />
          </View>
        ) : null}
        {/* Didn't load: what happened and the way to ask again; loaded with nothing in it: that it isn't there. */}
        {!query.isLoading && !query.data ? (
          query.isError ? (
            <LoadFailed onRetry={() => void query.refetch()} />
          ) : (
            <EmptyState
              size="inline"
              title={t("chat.consultPanel.missing")}
              subtitle={t("chat.consultPanel.missingWhy")}
            />
          )
        ) : null}
        {query.data?.others && !whole ? (
          <View style={styles.whole}>
            <Button
              variant="ghost"
              size="sm"
              centered
              label={t("chat.consultPanel.whole")}
              loading={all.isFetching}
              onPress={openWhole}
            />
          </View>
        ) : null}
        <RowLookContext.Provider value={look}>
          {list.map((m, i) => (
            <Fragment key={m.id}>
              {m.id === firstOwn ? (
                // What came before lands above: the exchange keeps its place. Made again then, so its place is told.
                <View
                  key={whole ? "whole" : "own"}
                  onLayout={(e) => {
                    if (whole) scroll.current?.scrollTo({ y: e.nativeEvent.layout.y, animated: false });
                  }}
                />
              ) : null}
              <MessageRow
                message={m}
                grouped={m.id !== firstOwn && groupsWith(list[i - 1], m.author, m.createdAt)}
                meId={meId}
                readOnly
              />
              {m.id === lastOwn ? outcome : null}
            </Fragment>
          ))}
        </RowLookContext.Provider>
        {lastOwn ? null : outcome}
      </ScrollView>
      <View
        style={[
          styles.foot,
          // Android: Material 3's docked bar, 12 over and under what it holds, in the bars' tone.
          Platform.OS === "android"
            ? { paddingTop: 12, paddingBottom: insets.bottom + 12, backgroundColor: c.chrome }
            : { paddingBottom: insets.bottom + 8, backgroundColor: c.bg },
        ]}
        onLayout={(e) => setFootHeight(e.nativeEvent.layout.height)}
      >
        {/* With an agent to talk to, its button alone says the way to change course (there is no composer here);
            with none, a plain line says it is read only. */}
        {asker ? null : (
          <View style={styles.line}>
            <LineIcon variant="footnote" name="lock" size={16} color={c.muted} />
            <Text variant="footnote" tone="muted" style={styles.grow}>
              <Text variant="footnote" tone="ink2" style={styles.bold}>
                {t("chat.consultPanel.readOnly")}
              </Text>
              {` ${t("chat.consultPanel.steer", { name: from.name, context: from.context })}`}
            </Text>
          </View>
        )}
        {asker ? (
          <Button
            variant="secondary"
            size="sm"
            icon="chat"
            wide
            label={t("chat.consultPanel.talk", { name: from.name, context: from.context })}
            onPress={talk}
          />
        ) : null}
      </View>
      {/* Android: the snackbar keeps over the foot while the sheet is in view. */}
      {Platform.OS === "android" ? <ToastAnchorInView height={footHeight} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  // The sheet's header: the two agents' names in its middle, at every sheet's sides, with the task sheets' room under
  // the grabber and their bar's height (a comfortable place to take the sheet by). Android's starts under the sheet's
  // handle band (48), its row a top app bar's 48.
  head: {
    paddingHorizontal: SHEET_X,
    paddingTop: Platform.OS === "android" ? SHEET_TOP : SHEET_BAR.top,
    minHeight: Platform.OS === "android" ? SHEET_TOP + 48 : SHEET_BAR.top + SHEET_BAR.height,
    justifyContent: "center",
  },
  title: { textAlign: "center" },
  list: { gap: 2 },
  pad: { paddingHorizontal: SCREEN_X },
  // Room for a few turns of the skeleton, which sits at the bottom of what it is given (cut at its top).
  loading: { height: 320 },
  whole: { alignItems: "center" },
  // Sentences that wrap: the icon stays on their first line (`LineIcon`), not between the lines.
  line: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 6 },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  answer: { gap: 4, paddingVertical: 8 },
  // The screen's side inset, as the title and the lines above it.
  foot: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: SCREEN_X, paddingTop: 8, gap: 8 },
});
