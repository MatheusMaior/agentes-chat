import type { Message } from "@agenteschat/client";
import { canTalk, planKeepsOut, writesDm } from "@agenteschat/client/lib/audience";
import type { Wallpaper } from "@agenteschat/client/lib/wallpaper";
import { actionTone } from "@agenteschat/ui/agent/engine";
import { LinearGradient } from "expo-linear-gradient";
import { type ComponentProps, type ComponentRef, type ReactNode, type RefObject, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { KeyboardStickyView, type useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { type SharedValue, useSharedValue } from "react-native-reanimated";
import { markChatOpening, PERF_BENCH } from "@/lib/perf-bench";
import { Button, padPastFold, Text, useFoldRoom } from "@/ui";
import { COMPOSER_FIELD, ComposerFloat, type ComposerFloatSlot } from "@/ui/Composer";
import { EDGE_BLUR, EdgeBlur } from "@/ui/EdgeBlur";
import { useColors } from "../../shared/hooks";
import { agentLook } from "../../shared/logic";
import { AskDock } from "../AskDock";
import { type useAwayAsk, WaitingHereBar } from "../asks";
import { ChatPeek } from "../ChatPeek";
import { DOCK_FADE, WallpaperUnder } from "../ChatWallpaper";
import type { useComposerRequest } from "../composer-request";
import type { KeyboardValues } from "../list-end";
import { insertRef, refQuery } from "../mentions";
import { NoAiBanner } from "../NoAiBanner";
import type { noAiBanner } from "../no-ai-banner";
import { AgentPlanOwnerOnly } from "../PlanOwnerOnly";
import { AgentLocked, AgentNoDm, UnavailableLines } from "../ReachLines";
import { TeamStalledLine } from "../TeamStalledLine";
import { withOpacity } from "../turn";
import type { ListPlacement } from "./ChatList";
import { DOCK_SIDE, JUMP_END } from "./constants";
import { ChatComposer, FarGate, ToLatest } from "./parts";
import type { ChatData } from "./useChatData";
import type { ChatRows } from "./useChatRows";
import type { ChatSend } from "./useChatSend";
import type { ConversationActions } from "./useConversationActions";
import type { FollowEnd } from "./useFollowEnd";
import { LineAskBar, LiveTypingLine, LiveWorkingLine } from "./work-line";

const COMPOSER_INPUT_ID = "chat-composer";
/** The box's room over the field (its top padding). */
const BOX_TOP = 6;
/**
 * How far over the box's top the conversation starts fading into the page's color, so a message goes softly under the
 * field instead of being cut at the box. Over a background on iOS (`EDGE_BLUR`) it blurs there too (`EdgeBlur`); on
 * the page's own color the fade alone: the field is a solid capsule, and a blur under it only smeared the words over
 * it and met the ground in a seam.
 */
const EDGE_LEAD = 32;

/** A style handed to an animated view (the capsule's and its neighbours' rest at the dock's sides). */
type AnimatedViewStyle = ComponentProps<typeof Animated.View>["style"];

/**
 * The conversation's dock, riding the keyboard: the agent peeking from behind it, the way back to the latest messages,
 * the "@" picker, and the composer's box with what stands over the field (the connection, a missing AI, who won't
 * answer, a request out of view, who works while there is no conversation yet) or what stands in its place. A
 * conversation shown over the whole window folded like a book keeps the picker and what is in the box to the half past
 * the fold, the box's background still across the screen (ADR 0212); in a pane they stay as they are.
 */
export function ChatDock({
  lift,
  peekAgentId,
  showList,
  settled,
  pull,
  boxHeight,
  far,
  atEnd,
  gap,
  readHold,
  unseen,
  jumpRest,
  toEnd,
  floatRest,
  composerFloat,
  composerRef,
  onComposerBoxLayout,
  bottomPad,
  walled,
  wallSize,
  backdrop,
  keyboardAt,
  greeting,
  banner,
  org,
  notices,
  member,
  awayAsk,
  seeAsk,
  asking,
  approvalsAway,
  runs,
  lineBase,
  consultData,
  canStop,
  stopRun,
  waitingFirst,
  waitingHere,
  seeWaiting,
  live,
  meId,
  threadId,
  seeConsult,
  openBrowserLine,
  lineStop,
  returnLine,
  dmAgent,
  channel,
  capsuleRest,
  placeholder,
  sendFromField,
  working,
  plusFromField,
  plusAnchor,
  composerMedia,
  channelId,
  prefill,
  captionBack,
  quoteInsert,
  replyAt,
  composerBanner,
  composerAttachments,
  pending,
  canAttach,
  longFromField,
  mentionCard,
  onType,
  onText,
  onFocusField,
  orgId,
  dmAgentId,
  quote,
  voiceOn,
  afterVoice,
  voiceFromField,
  voiceAsk,
  onRecording,
  admin,
  join,
}: Pick<
  ChatData,
  | "gap"
  | "walled"
  | "backdrop"
  | "org"
  | "notices"
  | "member"
  | "runs"
  | "canStop"
  | "stopRun"
  | "live"
  | "lineStop"
  | "dmAgent"
  | "channel"
  | "working"
  | "dmAgentId"
  | "admin"
  | "join"
> &
  Pick<ChatRows, "lineBase" | "consultData"> &
  Pick<
    FollowEnd,
    | "far"
    | "atEnd"
    | "readHold"
    | "unseen"
    | "toEnd"
    | "seeAsk"
    | "waitingFirst"
    | "waitingHere"
    | "approvalsAway"
    | "seeWaiting"
  > &
  Pick<ListPlacement, "peekAgentId" | "pull"> &
  Pick<ConversationActions, "seeConsult" | "openBrowserLine" | "returnLine"> &
  Pick<
    ChatSend,
    | "sendFromField"
    | "plusFromField"
    | "plusAnchor"
    | "composerMedia"
    | "captionBack"
    | "quoteInsert"
    | "replyAt"
    | "composerBanner"
    | "composerAttachments"
    | "pending"
    | "canAttach"
    | "longFromField"
    | "mentionCard"
    | "onType"
    | "onText"
    | "onFocusField"
    | "quote"
    | "voiceOn"
    | "afterVoice"
    | "voiceFromField"
    | "voiceAsk"
    | "onRecording"
  > & {
    lift: number;
    showList: boolean;
    settled: boolean;
    boxHeight: SharedValue<number>;
    jumpRest: AnimatedViewStyle;
    floatRest: AnimatedViewStyle;
    capsuleRest: AnimatedViewStyle;
    composerFloat: ComposerFloatSlot;
    composerRef: RefObject<ComponentRef<typeof View> | null>;
    onComposerBoxLayout: (e: LayoutChangeEvent) => void;
    bottomPad: number;
    wallSize: { width: number; height: number } | null;
    keyboardAt: ReturnType<typeof useReanimatedKeyboardAnimation>;
    /** The day's greeting (`ChannelWelcome` on the composer): over the box, the way to the end over it. */
    greeting?: ReactNode;
    banner: ReturnType<typeof noAiBanner>;
    awayAsk: ReturnType<typeof useAwayAsk>;
    /** The conversation's messages, whose waiting requests the dock over the composer draws (`AskDock`). */
    asking: readonly Message[];
    meId: string | null;
    threadId: string | null;
    channelId: string;
    orgId: string;
    placeholder: string;
    prefill: ReturnType<typeof useComposerRequest> | null;
  }) {
  // Measuring builds only: where the dock's part of the screen's first render starts (`perf-bench`).
  if (PERF_BENCH) markChatOpening("dock");
  const { t } = useTranslation();
  const room = useFoldRoom();
  // With an agent, the send button in its color for actions (`actionTone`); the ink elsewhere.
  const sendTone = useMemo(() => (dmAgent ? actionTone(agentLook(dmAgent).color) : undefined), [dmAgent]);
  // Someone works here and the conversation ends with its line, docked right over the box (`ChatScreen`'s
  // `lineDocked`), the end in view: the box's soft edge starts at its top, so the line over it reads sharp. Read
  // further up, the rows passing under the box soften past its top as ever.
  const lineAtEnd = Boolean(member && showList && atEnd && (runs.length > 0 || lineBase.length > 0));
  // What stands under the requests' dock in the box (the field, or what stands in its place), as laid out: the dock's
  // tray runs down behind it to the box's foot (`AskDock`'s `under` and `pad`). Until then, a one-line field. A shared
  // value, read by the tray alone: each layout of the field (a line more, the working line coming and going) never
  // draws the whole dock again.
  const under = useSharedValue(COMPOSER_FIELD);
  const onUnderLayout = useCallback(
    (e: LayoutChangeEvent) => under.set(Math.ceil(e.nativeEvent.layout.height)),
    [under],
  );
  return (
    <KeyboardStickyView offset={{ opened: lift }} style={styles.composerDock} pointerEvents="box-none">
      {/* Right above the composer and its working line, in the same dock: it rides the keyboard with them and
          moves with the box in the same frame when the field grows a line (placed from the box's measured
          height it came a render later). */}
      {showList ? (
        // Far up with nothing new below shows it too: the line's crossing (`far`) redraws the gate alone.
        <FarGate
          far={far}
          away={!atEnd}
          shown={gap || readHold || (!atEnd && (unseen.messages > 0 || unseen.working.length > 0))}
        >
          <Animated.View style={[styles.jumpAt, jumpRest]} pointerEvents="box-none">
            <ToLatest unseen={unseen} onPress={toEnd} />
          </Animated.View>
        </FarGate>
      ) : null}
      {/* The day's greeting stands on the box, under the way to the end. The "@" picker, when open, comes between
          it and the box. */}
      {greeting}
      {/* The "@" picker, right above the box and outside it: the box's height insets the list, and the picker
          comes and goes with each key typed. */}
      {/* Its rest padding moves on the UI thread with the keyboard; the fold's room is added around it. */}
      <View pointerEvents="box-none" style={[styles.overDock, room && padPastFold(room, 0)]}>
        <Animated.View style={[styles.float, floatRest]} pointerEvents="box-none">
          <ComposerFloat slot={composerFloat} />
        </Animated.View>
      </View>
      <DockBox
        ref={composerRef}
        onLayout={onComposerBoxLayout}
        bottomPad={bottomPad}
        lead={!lineAtEnd}
        side={room && padPastFold(room, DOCK_SIDE)}
        wall={walled && wallSize ? { ...backdrop, size: wallSize } : null}
        boxHeight={boxHeight}
        keyboardAt={keyboardAt}
        lift={lift}
      >
        {/* In front of the dock's fade and wallpaper blur, behind the field and its controls. */}
        {peekAgentId && showList && settled ? <ChatPeek agentId={peekAgentId} pull={pull} /> : null}
        {banner && !org?.deletion ? <NoAiBanner banner={banner} /> : null}
        {channel?.name === "general" && !threadId && !dmAgentId && !org?.deletion ? <TeamStalledLine /> : null}
        <UnavailableLines notices={notices} />
        {/* A request waiting out of view, with "Ver" (and the working line's stop while one agent works).
            Who is working sits here only while there is no conversation yet: once there is one, it is the
            conversation's last line (`WORK_FOOTER`), scrolling with it. */}
        {member && awayAsk ? (
          <LineAskBar
            away={waitingHere.length ? { ...awayAsk, more: awayAsk.more + waitingHere.length } : awayAsk}
            onSee={seeAsk}
            runs={runs}
            consults={lineBase}
            consultData={consultData}
            canStop={canStop}
            onStop={stopRun}
          />
        ) : null}
        {member && waitingFirst ? <WaitingHereBar items={waitingHere} onOpen={seeWaiting} /> : null}
        {member && !awayAsk && !waitingFirst && !showList ? (
          // As wide as the field under it, its columns the field's.
          <Animated.View style={capsuleRest}>
            <LiveWorkingLine
              runs={runs}
              consults={lineBase}
              consultData={consultData}
              onSeeConsult={seeConsult}
              onOpenBrowser={openBrowserLine}
              stop={lineStop}
              rest={returnLine}
            />
          </Animated.View>
        ) : null}
        {/* People typing or recording, right above the composer: never inside the agents' working line. */}
        {member && !awayAsk && !waitingFirst ? (
          <LiveTypingLine typing={live.typing} meId={meId} threadId={threadId} />
        ) : null}
        {/* The requests waiting for me here, over the field and wider than it: from the screen's sides down behind the
            field to the box's foot, a sheet the field stands in (`AskDock`). */}
        {member ? (
          <View style={styles.sheet}>
            <AskDock messages={asking} approvals={approvalsAway} onSee={seeWaiting} under={under} pad={bottomPad} />
          </View>
        ) : null}
        <View onLayout={onUnderLayout}>
          {org?.deletion ? (
            // Being deleted, it reads as ever and takes no message, nor anyone joining (ADR 0088 §7).
            <Text variant="footnote" tone="muted" style={styles.readOnly}>
              {t("deleting.composer")}
            </Text>
          ) : member && dmAgent && !canTalk(dmAgent) ? (
            <AgentLocked agent={dmAgent} />
          ) : member && dmAgent && !writesDm(org, dmAgent) ? (
            // My roles don't write to agents in DMs (ADR 0085 addendum of 2026-12-02): the history stays readable.
            <AgentNoDm agent={dmAgent} />
          ) : member && dmAgent && planKeepsOut(dmAgent) ? (
            // Its audience takes me, but its plan answers only its owner: why, and the way out, before I write.
            <AgentPlanOwnerOnly agent={dmAgent} />
          ) : member && channel?.can?.post === false ? (
            // The channel's exceptions keep me from sending here (ADR 0134): reading stays open.
            <Text variant="footnote" tone="muted" style={styles.readOnly}>
              {t("channel.perms.readOnlyComposer")}
            </Text>
          ) : member ? (
            <Animated.View style={capsuleRest}>
              <ChatComposer
                placeholder={placeholder}
                compactPlaceholder={t(threadId ? "mobile.chat.reply" : "messageRefs.message")}
                onSend={sendFromField}
                working={working}
                // GIFs and stickers in the "+", with the photos, and beside the mic in the empty field.
                onPlus={plusFromField}
                plusAnchor={plusAnchor}
                accent={sendTone}
                media={composerMedia}
                draftKey={threadId ? `${channelId}:${threadId}` : channelId}
                inputNativeID={COMPOSER_INPUT_ID}
                float={composerFloat}
                mentionAt={refQuery}
                insertMention={insertRef}
                prefill={prefill ?? captionBack}
                insert={quoteInsert}
                focusAt={replyAt}
                banner={composerBanner}
                attachments={composerAttachments}
                sendEmpty={pending.length > 0}
                {...(canAttach ? { onLongAsFile: longFromField } : {})}
                mention={mentionCard}
                onType={onType}
                onText={onText}
                onFocusField={onFocusField}
                orgId={orgId}
                channelId={channelId}
                threadId={threadId}
                agentId={dmAgentId}
                replyTo={quote?.id ?? null}
                authorId={meId ?? ""}
                voiceOn={voiceOn}
                onVoiceSent={afterVoice}
                prepareVoice={voiceFromField}
                voiceAsk={voiceAsk}
                onRecording={onRecording}
              />
            </Animated.View>
          ) : (
            <>
              {admin ? (
                <Text variant="footnote" tone="muted" style={styles.readOnly}>
                  {t("channel.adminReading")}
                </Text>
              ) : null}
              <Button
                variant="primary"
                wide
                label={t("mobile.chat.join")}
                disabled={join.isPending}
                onPress={() => join.mutate()}
              />
            </>
          )}
        </View>
      </DockBox>
    </KeyboardStickyView>
  );
}

/**
 * The composer's box: what stands over the field and the field (or what stands in its place), on the conversation's
 * own ground. The conversation fades under the box, no hard edge above it: over a background, into the background
 * itself (`wall`), lined up with the one behind as the keyboard moves the box; without one, a short fade (`DOCK_FADE`)
 * from the box's top, then the page: the first line over the field never sits over words.
 */
export function DockBox({
  ref,
  onLayout,
  bottomPad,
  lead = true,
  side,
  wall,
  boxHeight,
  keyboardAt,
  lift,
  children,
}: {
  ref?: RefObject<ComponentRef<typeof View> | null>;
  onLayout?: (e: LayoutChangeEvent) => void;
  /** Under the field: the home indicator's room (part of it hides behind the open keyboard, `lift`). */
  bottomPad: number;
  /**
   * The soft edge reaches `EDGE_LEAD` over the box's top; off, it starts at the top (the working line stands right
   * over it).
   */
  lead?: boolean;
  /** The box's sides past the fold (ADR 0212), when the conversation spans it. */
  side?: StyleProp<ViewStyle>;
  /** The conversation's background and the screen's size it is painted at; null without one. */
  wall: { wallpaper: Wallpaper; strength: number; size: { width: number; height: number } } | null;
  /** The box's height as laid out (`onLayout` sets it). */
  boxHeight: SharedValue<number>;
  keyboardAt: KeyboardValues;
  lift: number;
  children: ReactNode;
}) {
  const c = useColors();
  return (
    <View ref={ref} onLayout={onLayout} style={[styles.composer, { paddingBottom: bottomPad }, side]}>
      {/* Over a background: the blur under its ground, growing toward the foot (the ground's fade is its wash). */}
      {EDGE_BLUR && wall ? (
        <View pointerEvents="none" style={[styles.edge, lead ? styles.edgeAt : styles.edgeTop]}>
          <EdgeBlur edge="bottom" color={c.bg} hold={0} wash={false} style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
      {wall ? (
        <WallpaperUnder
          wallpaper={wall.wallpaper}
          strength={wall.strength}
          width={wall.size.width}
          height={wall.size.height}
          box={boxHeight}
          keyboard={keyboardAt}
          lift={lift}
        />
      ) : (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, lead && styles.groundLead]}>
          <View style={lead ? styles.fadeLead : styles.fadeBand}>
            <LinearGradient colors={[withOpacity(c.bg, 0), c.bg]} style={styles.grow} />
          </View>
          <View style={[styles.grow, { backgroundColor: c.bg }]} />
        </View>
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  edge: { position: "absolute", left: 0, right: 0 },
  // From `EDGE_LEAD` over the box's top down to where its ground is solid; or from the top.
  edgeAt: { top: -EDGE_LEAD, height: EDGE_LEAD + DOCK_FADE },
  edgeTop: { top: 0, height: DOCK_FADE },
  fadeBand: { height: DOCK_FADE },
  // The ground's fade from `EDGE_LEAD` over the box's top: solid where it was (`DOCK_FADE` under the top).
  groundLead: { top: -EDGE_LEAD },
  fadeLead: { height: EDGE_LEAD + DOCK_FADE },
  composer: { paddingHorizontal: DOCK_SIDE, paddingTop: BOX_TOP },
  // The requests' dock past the box's sides, to the screen's (or to the fold's, ADR 0212).
  sheet: { marginHorizontal: -DOCK_SIDE },
  readOnly: { textAlign: "center", paddingHorizontal: 16, paddingVertical: 12 },
  composerDock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // Over the list, at the dock's top right, centered over the capsule's last button under it (`JUMP_END`); the list
  // under the rest of its row still takes the touches.
  jumpAt: { alignSelf: "flex-end", marginRight: DOCK_SIDE + JUMP_END, marginBottom: 10 },
  // The composer's side inset, so the picker and the pills line up with the field under them.
  overDock: { zIndex: 1 },
  float: { paddingHorizontal: DOCK_SIDE },
});
