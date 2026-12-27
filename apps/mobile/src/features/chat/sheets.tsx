import {
  ApiError,
  type Channel,
  channelsQuery,
  type DirectMessage,
  dmsQuery,
  isPinnedSelection,
  keys,
  type Message,
  type Mission,
  messageLiveRef,
  type ReactionCount,
  resolvedOf,
  type ThreadInfo,
  useApi,
  useChannelThreads,
  useCloseMission,
  useFollowThread,
  useMissionControl,
  type usePinMessage,
  usePins,
  type useResolveComment,
  useSidebarView,
  useThreadInfo,
  useThreadMutation,
  type useToggleReaction,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatInt } from "@agenteschat/client/lib/format";
import { canForward } from "@agenteschat/client/lib/forward";
import { type WorkMove, workThreadAction } from "@agenteschat/client/lib/long-work";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { summaryParts } from "@agenteschat/client/lib/missions";
import { sectionOfChannel } from "@agenteschat/client/lib/sidebar-view";
import { stopThreadWork } from "@agenteschat/client/lib/threads";
import { listedText } from "@agenteschat/client/lib/voice";
import { conversationWallpaperOf } from "@agenteschat/client/lib/wallpaper";
import { chartBlocksOf } from "@agenteschat/ui/widgets/spec";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { type ReactNode, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import {
  CHROME_MAX_SCALE,
  Count,
  GroupedList,
  GroupedRow,
  type HeaderMenuItem,
  Icon,
  type IconName,
  PressScale,
  type SFSymbolName,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import type { MenuSymbol } from "@/ui/SystemMenu";
import { sectorHref } from "../channel-sectors/logic";
import { useMovesChannel } from "../channel-sectors/menus";
import { askThreadWork } from "../chats/thread-work";
import { type CodingRoot, codingSessionHref } from "../coding/logic";
import { setPinDraft } from "../dashboards/logic";
import { setForwarding } from "../forward/draft";
import { chatHref } from "../links/logic";
import { messageTalkFile } from "../live-files/talk/hooks";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { type Directory, useColors, useDirectory, useOrgId } from "../shared/hooks";
import { genderOf, previewOf } from "../shared/logic";
import { SheetTitle } from "../shared/PromptForm";
import { type ActionItem, ActionList, copyText, successHaptic, Tile, tapHaptic } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { useWallpaperName } from "./ChatWallpaper";
import { reactionName, reactionPills, threadMenuSubtitle } from "./logic";
import { OpenThreadsSheet } from "./OpenThreadsSheet";
import { answeredReport } from "./routine-report";
import { wallpaperHrefs } from "./wallpaper-logic";

// ── Long press on a message ──────────────────────────────────────────────────

/** What a message's menu is about, beyond the message: what the screen can do with it. */
export interface MessageActionsContext {
  message: Message;
  /** "Transformar em missão" is offered (a channel or a DM, not a mission thread). */
  canMission: boolean;
  /** The screen is the thread view (no "Responder em thread"). */
  inThread: boolean;
  thread: ThreadInfo | undefined;
  onMission: (goal: string, threadId: string) => void;
  /** "Lembrar disso": the screen opens the reminder sheet for this message. */
  onRemind: (m: Message) => void;
  /** "Responder": the next message answers this one, in the conversation (a quote). Absent where nothing can be written. */
  onReply?: ((m: Message) => void) | undefined;
  /**
   * "Select text": its words in a sheet of their own, to copy a passage, or quote it where I can write
   * (`SelectTextSheet`).
   */
  onSelectText?: ((m: Message) => void) | undefined;
  /** "+" beside the quick reactions: every other emoji, to react with (`ReactionPicker`). */
  onMoreReactions?: ((m: Message) => void) | undefined;
  /** Where the message's work posts its updates, changed: in a thread of its own or back here. Absent with `onReply`. */
  onMoveWork?: ((change: WorkMove) => void) | undefined;
  /** On a page, what a routine's message answers: its row shows it over the words. The other looks say it by the name. */
  onReport?: (() => void) | undefined;
}

/** One action of a message's menu: the sheet's row, with the system's symbol for the native menu. */
export interface MessageAction extends ActionItem {
  symbol?: MenuSymbol;
}

/** What a message's actions do their work with (`messageActionsOf`). */
export interface MessageActionHands {
  t: TFunction;
  orgId: string;
  meId: string | null;
  dir: Pick<Directory, "nameOf">;
  toast: ReturnType<typeof useToast>;
  qc: QueryClient;
  /** Adds or takes back a reaction of mine (`useToggleReaction`). */
  toggle: ReturnType<typeof useToggleReaction>["mutate"];
  /** Pins or unpins (`usePinMessage`). */
  pin: ReturnType<typeof usePinMessage>["mutateAsync"];
  /** Resolves a comment on a picture, a video or a PDF, or opens it again (`useResolveComment`, ADR 0208). */
  resolve: ReturnType<typeof useResolveComment>["mutateAsync"];
}

/**
 * A message's actions, as the menu of a held message lists them (`HoldMenu`, ADR 0310): the quick reactions, then the
 * actions in groups, as the hand expects them: answer (here, in a thread), keep (copy, pin, resolve a comment on a
 * file, remind, a mission), and the rest (where its work posts, its link, a chart to a dashboard, the agent who wrote
 * it). `close` runs before an action that opens something else, and runs its `then` once the menu is gone. A reaction
 * reads the message's reactions as they are when it is picked.
 */
export function messageActionsOf(
  context: MessageActionsContext,
  close: (then?: () => void) => void,
  hands: MessageActionHands,
) {
  const {
    message: m,
    canMission,
    inThread,
    thread,
    onMission,
    onRemind,
    onReply,
    onSelectText,
    onMoveWork,
    onReport,
  } = context;
  const { t, orgId, meId, dir, toast, qc, toggle, pin, resolve } = hands;
  const pinned = Boolean(m.pinned);
  const togglePin = () => {
    close();
    const next = !pinned;
    // The mark shows at once, and goes if the server refuses it (`usePinMessage`).
    pin({ channelId: m.channelId, messageId: m.id, pinned: next }).then(
      () => toast({ title: t(next ? "mobile.pins.pinned" : "mobile.pins.unpinned"), icon: "pin" }),
      (e) => {
        const full = e instanceof ApiError && e.code === "pins.limit";
        toast({ title: t(full ? "mobile.pins.full" : "mobile.app.failed"), icon: "x" });
      },
    );
  };
  // A comment with a pin on a picture, a video or a PDF (ADR 0208): Resolve takes its pin off the file, Reopen puts
  // it back; the message stays. At once here (`useResolveComment`), then as the server says (`message.resolved`).
  const resolvable = !m.local && isPinnedSelection(messageLiveRef(m)?.selection);
  const resolved = resolvable && resolvedOf(m.meta) !== null;
  const toggleResolved = () => {
    close();
    resolve({
      channelId: m.channelId,
      messageId: m.id,
      resolved: !resolved,
      by: { type: "person", id: meId ?? "" },
    }).catch(() => toast({ title: t("mobile.app.failed"), icon: "x" }));
  };
  const agentName = m.author.type === "agent" ? dir.nameOf(m.author) : "";
  const rootId = m.threadId ?? m.id;
  // Of a voice message only what was typed beside it: its words are the audio's.
  const text = previewOf(listedText(m.body, m.meta));
  // An agent's charts can be pinned to a dashboard as widgets (ADR 0135).
  const charts = m.local || m.author.type !== "agent" ? [] : chartBlocksOf(m.body);
  const pinChart = () => {
    close();
    setPinDraft({ messageId: m.id, agentId: m.author.id ?? "", blocks: charts });
    router.push("/widget-pin");
  };
  const react = (emoji: string) => {
    tapHaptic();
    toggle(reactionToggleOf(qc, orgId, m, meId, emoji));
    close();
  };
  // Copied: said by the app only where the system doesn't say it itself (`copyText`); a refusal, always.
  const copy = (text: string, title: string) =>
    void copyText(text, { confirm: () => toast({ title, icon: "copy" }) }).then(
      (ok) => ok || toast({ title: t("mobile.app.failed"), icon: "x" }),
    );
  const answer: MessageAction[] = [
    ...(!m.local && onReply
      ? [
          {
            key: "reply",
            icon: "replyTo" as const,
            symbol: "arrowshape.turn.up.left" as const,
            label: t("channel.reply"),
            onPress: () => {
              close();
              onReply(m);
            },
          },
        ]
      : []),
    ...(canForward(m)
      ? [
          {
            key: "forward",
            icon: "forward" as const,
            symbol: "arrowshape.turn.up.right" as const,
            label: t("forward.action"),
            // Its sheet opens once the menu is gone.
            onPress: () =>
              close(() => {
                setForwarding(m);
                router.push("/forward");
              }),
          },
        ]
      : []),
    // A message whose talk is its file's comments starts no thread: "Responder" opens them (ADR 0199). One it
    // started earlier stays open from here, the phone's only way back to it.
    ...(!inThread && !m.local && (thread || !messageTalkFile(qc, orgId, m))
      ? [
          {
            key: "thread",
            icon: "reply" as const,
            symbol: "bubble.left.and.bubble.right" as const,
            label: thread ? t("mobile.chat.openThread") : t("mobile.chat.replyInThread"),
            onPress: () => {
              close();
              router.push(chatHref(m.channelId, rootId));
            },
          },
        ]
      : []),
  ];
  const keep: MessageAction[] = [
    ...(text
      ? [
          {
            key: "copy",
            icon: "copy" as const,
            symbol: "doc.on.doc" as const,
            label: t("mobile.chat.copy"),
            onPress: () => {
              close();
              // Of one that only passes another on (ADR 0337), that one's words.
              copy(m.body.trim() ? m.body : listedText(m.body, m.meta), t("mobile.chat.copied"));
            },
          },
        ]
      : []),
    ...(text && onSelectText && !m.local
      ? [
          {
            key: "select",
            icon: "quote" as const,
            symbol: "text.quote" as const,
            label: t("channel.selectText"),
            // Its sheet opens once the menu is gone.
            onPress: () => close(() => onSelectText(m)),
          },
        ]
      : []),
    ...(!m.local
      ? [
          {
            key: "pin",
            icon: "pin" as const,
            symbol: (pinned ? "pin.slash" : "pin") as MenuSymbol,
            label: pinned ? t("mobile.pins.unpin") : t("mobile.pins.pin"),
            onPress: togglePin,
          },
          ...(resolvable
            ? [
                {
                  key: "resolve",
                  icon: "check" as const,
                  symbol: (resolved ? "arrow.uturn.backward" : "checkmark.circle") as MenuSymbol,
                  label: resolved ? t("files.comments.reopen") : t("files.comments.resolve"),
                  onPress: toggleResolved,
                },
              ]
            : []),
          {
            key: "remind",
            icon: "clock" as const,
            symbol: "clock" as const,
            label: t("mobile.remind.aboutThis"),
            // The reminder's sheet takes this one's place (no close in between).
            onPress: () => onRemind(m),
          },
        ]
      : []),
    ...(canMission && !m.local
      ? [
          {
            key: "mission",
            icon: "target" as const,
            symbol: "target" as const,
            label: t("mobile.chat.toMission"),
            onPress: () => onMission(text, rootId),
          },
        ]
      : []),
  ];
  // Offered on the message that carries the work: in the conversation, or as the root of the work's own thread. Who may
  // and when is the web card's rule (`workThreadAction`).
  const work = m.local || m.threadId || m.meta?.confidential ? null : m.longWork;
  const inWork = inThread && work?.threadId === m.id;
  const move = onMoveWork && work && (!inThread || inWork) ? workThreadAction(work, meId, inWork) : null;
  const rest: MessageAction[] = [
    ...(onMoveWork && move
      ? [
          {
            key: "work",
            icon: move.inThread ? ("reply" as const) : ("comment" as const),
            symbol: (move.inThread ? "bubble.left.and.bubble.right" : "bubble.left") as MenuSymbol,
            label: t(move.label),
            // It goes to where the work now posts, once the words are back in their place.
            onPress: () => close(() => onMoveWork(move)),
          },
        ]
      : []),
    ...(onReport && answeredReport(qc, orgId, m)
      ? [
          {
            key: "report",
            icon: "clock" as const,
            symbol: "doc.text" as const,
            label: t("channel.routineReport"),
            // It opens over the words: once they are back in their place.
            onPress: () => close(onReport),
          },
        ]
      : []),
    ...(!m.local
      ? [
          {
            key: "link",
            icon: "link" as const,
            symbol: "link" as const,
            label: t("messageRefs.copy"),
            onPress: () => {
              close();
              copy(`${serverUrl()}${messagePath(orgId, m)}`, t("contextMenu.linkCopied"));
            },
          },
        ]
      : []),
    ...(charts.length > 0 && m.author.id
      ? [
          {
            key: "dashboard",
            icon: "chart" as const,
            symbol: "chart.bar" as const,
            label: t("widgets.pin.label"),
            onPress: pinChart,
          },
        ]
      : []),
    ...(m.author.type === "agent" && m.author.id
      ? [
          {
            key: "agent",
            leading: <AgentFace agentId={m.author.id} size={20} live={false} />,
            symbol: "person.crop.square" as const,
            label: t("mobile.chat.seeAgent", { name: agentName }),
            onPress: () => {
              close();
              router.push(`/agent/${m.author.id}`);
            },
          },
        ]
      : []),
  ];
  const groups = [answer, keep, rest].filter((g) => g.length > 0);
  return { text, react, groups };
}

/** A reaction picked for a message: added, or taken back when it is already mine (as its pills show it now). */
export function reactionToggleOf(qc: QueryClient, orgId: string, m: Message, meId: string | null, emoji: string) {
  const reaction = reactionName(emoji);
  const now = qc.getQueryData<ReactionCount[]>(keys.reactions(orgId, m.id)) ?? m.reactions;
  const mine = reactionPills(now, meId).find((p) => p.reaction === reaction)?.mine ?? false;
  return { reaction, on: !mine };
}

// ── "+" in the composer ──────────────────────────────────────────────────────

export type PlusPick = "camera" | "photos" | "file" | "paste" | "media" | "summary" | "remind";

/**
 * The "+" of the chat: what goes with a message as tiles (camera, photos, file, the picture on the clipboard when
 * there is one and, where they can be sent, the GIFs and stickers, so the field itself only sends), then what to start
 * here, in words. The phone's text field can't take a pasted picture: the Paste tile is how one gets in.
 */
export function PlusActions({
  onPick,
  media = false,
  paste = false,
}: {
  onPick: (pick: PlusPick) => void;
  media?: boolean;
  /** A picture is on the clipboard. */
  paste?: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const tiles: { key: PlusPick; icon: "camera" | "image" | "file" | "paste" | "sticker"; label: string }[] = [
    { key: "camera", icon: "camera", label: t("mobile.plus.camera") },
    { key: "photos", icon: "image", label: t("mobile.plus.photos") },
    { key: "file", icon: "file", label: t("mobile.plus.file") },
    ...(paste ? [{ key: "paste" as const, icon: "paste" as const, label: t("mobile.plus.paste") }] : []),
    ...(media ? [{ key: "media" as const, icon: "sticker" as const, label: t("mobile.plus.media") }] : []),
  ];
  return (
    <>
      <View style={styles.tiles}>
        {tiles.map((x) => (
          <PressScale
            key={x.key}
            onPress={() => onPick(x.key)}
            accessibilityRole="button"
            accessibilityLabel={x.label}
            style={styles.tileBtn}
            contentStyle={[styles.tileIn, { backgroundColor: c.raised }]}
          >
            <Icon name={x.icon} size={24} />
            <Text variant="caption" tone="ink2" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {x.label}
            </Text>
          </PressScale>
        ))}
      </View>
      <ActionList
        items={[
          {
            key: "summary",
            icon: "sparkle",
            label: t("mobile.plus.summary"),
            hint: t("mobile.plus.summaryHint"),
            onPress: () => onPick("summary"),
          },
          {
            key: "remind",
            icon: "clock",
            label: t("mobile.plus.remind"),
            hint: t("mobile.plus.remindHint"),
            onPress: () => onPick("remind"),
          },
        ]}
      />
    </>
  );
}

// ── A conversation's options: its ⋯ sheet, and on iOS the menu of its bar's ⋯ ─────

/**
 * One of a conversation's options: a row of its "…" sheet (`ThreadOptions`, `ChannelOptions`) and, on iOS, a choice of
 * the system's menu its bar's "…" opens (`optionMenuItem`). One list, so both offer the same choices and do the same
 * thing; a choice that opens something else closes the sheet first, and from the menu there is no sheet to close.
 */
export interface OptionRow {
  key: string;
  icon: IconName;
  /** Its symbol in the system's menu (iOS). */
  sf: SFSymbolName;
  label: string;
  /** The sheet's line under it: what it does, or what it holds. */
  hint?: string | undefined;
  /** What it holds now, which the system's menu says under it too (the section it is in, "Nothing pinned yet"). */
  sub?: string | undefined;
  /** The sheet's own view in place of its icon (an agent's face). */
  leading?: ReactNode;
  /** The sheet's own view at its end (how many are pinned). */
  trailing?: ReactNode;
  /** A switch in the sheet, the system's checkmark in the menu. */
  checked?: boolean | undefined;
  disabled?: boolean | undefined;
  onPress: () => void;
}

/** A row as its sheet lists it (`ActionList`): its face or its icon, its line, its count or its switch. */
const sheetItem = (row: OptionRow): ActionItem => ({
  key: row.key,
  ...(row.leading ? { leading: row.leading } : { icon: row.icon }),
  label: row.label,
  ...(row.hint !== undefined ? { hint: row.hint } : {}),
  ...(row.trailing ? { trailing: row.trailing } : {}),
  ...(row.checked !== undefined ? { checked: row.checked } : {}),
  ...(row.disabled !== undefined ? { disabled: row.disabled } : {}),
  onPress: row.onPress,
});

/**
 * A row as the system's menu lists it (iOS: the bar's "…"), in `section` (each of the sheet's lists is a section of
 * the menu): its symbol, what it holds under it, its checkmark.
 */
export const optionMenuItem = (row: OptionRow, section: string): HeaderMenuItem => ({
  label: row.label,
  icon: row.icon,
  sf: row.sf,
  ...(row.sub ? { sub: row.sub } : {}),
  ...(row.checked !== undefined ? { checked: row.checked } : {}),
  ...(row.disabled ? { disabled: true } : {}),
  section,
  onPress: row.onPress,
});

// ── ⋯ of a thread or a mission ───────────────────────────────────────────────

/** What a thread's or a mission's options are about (`ThreadOptions`, `useThreadOptionRows`). */
export interface ThreadOptionsOf {
  thread: ThreadInfo;
  coding?: CodingRoot | null | undefined;
  readOnly?: boolean | undefined;
  mission: Mission | null;
  /** "Turn into a mission" (a plain thread). */
  onMission?: (() => void) | undefined;
  /** "Pinned" of the conversation. */
  onPins?: (() => void) | undefined;
}

/**
 * A thread's or a mission's options, in their two lists: following it, its pins and its mission (or making it one);
 * then concluding, closing or reopening it and archiving it, for who may. None for no thread (`of` null: a bar that
 * isn't a thread's reads its hooks all the same).
 */
export function useThreadOptionRows(of: ThreadOptionsOf | null): [OptionRow[], OptionRow[]] {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const sheet = useSheet();
  const qc = useQueryClient();
  const api = useApi();
  const mutate = useThreadMutation(orgId);
  const follow = useFollowThread(orgId);
  const live = useThreadInfo(orgId, of?.thread.id ?? null);
  const control = useMissionControl(orgId);
  const close = useCloseMission(orgId);
  if (!of) return [[], []];
  const { mission, onMission, onPins, coding } = of;
  // Its state and work as they are now: closed or stopped elsewhere (the Threads list, the task manager) shows here.
  const thread = live.data ?? of.thread;
  const following = Boolean(thread.following);
  const setFollowing = (next: boolean) => {
    const key = keys.threadInfo(orgId, thread.id);
    const put = (value: boolean) =>
      qc.setQueryData<ThreadInfo>(key, (cur) => (cur ? { ...cur, following: value } : cur));
    put(next);
    follow.mutate(
      { threadId: thread.id, following: next },
      {
        onError: () => {
          put(!next);
          fail();
        },
      },
    );
  };
  const name = mission ? (dir.agentById.get(mission.agentId)?.name ?? "") : "";
  const g = genderOf(name);
  const fail = () => toast({ title: t("mobile.app.failed"), icon: "x" });
  const run = (action: "close" | "reopen" | "archive") =>
    mutate.mutate(
      { type: "action", thread, action },
      {
        onSuccess: () => {
          sheet.close();
          toast({
            title: t(`mobile.thread.done.${action}`),
            ...(action === "close" ? { subtitle: t("mobile.thread.done.closeSub") } : {}),
            icon: action === "archive" ? "archive" : "check",
          });
          if (action !== "reopen" && router.canGoBack()) router.back();
        },
        onError: fail,
      },
    );
  // Work still on in it asks first, as the web and the Threads list do: stop it and close, or let it finish.
  const act = (action: "close" | "reopen" | "archive") =>
    action === "reopen"
      ? run(action)
      : askThreadWork(t, [thread], action, async (stop) => {
          if (stop && !(await stopThreadWork(api, orgId, [thread])))
            return toast({ title: t("agentComputer.kept.stopFailed"), icon: "x" });
          run(action);
        });
  const open =
    mission &&
    (mission.status === "active" ||
      mission.status === "paused" ||
      mission.status === "proposed" ||
      mission.status === "awaiting_close");
  return [
    [
      ...(coding
        ? [
            {
              key: "coding",
              icon: "code" as const,
              sf: "terminal" as const,
              label: t("coding.details"),
              onPress: () => {
                sheet.close();
                router.push(codingSessionHref(coding.id, { readOnly: !!of.readOnly || thread.state === "archived" }));
              },
            },
          ]
        : []),
      {
        key: "follow",
        icon: "bell",
        sf: "bell",
        label: t("mobile.thread.follow"),
        hint: t("mobile.thread.followHint"),
        checked: following,
        onPress: () => setFollowing(!following),
      },
      ...(onPins
        ? [{ key: "pins", icon: "pin" as const, sf: "pin" as const, label: t("mobile.pins.title"), onPress: onPins }]
        : []),
      ...(mission
        ? [
            {
              key: "plan",
              icon: "list" as const,
              sf: "list.bullet" as const,
              label: t("mobile.thread.seePlan"),
              onPress: () => {
                sheet.close();
                router.push(`/mission/${mission.id}`);
              },
            },
            ...(mission.canAct && mission.status === "active"
              ? [
                  {
                    key: "pause",
                    icon: "pause" as const,
                    sf: "pause" as const,
                    label: t("mobile.thread.pause"),
                    hint: t(`mobile.thread.pauseHint${g}`, { name }),
                    onPress: () =>
                      control.mutate(
                        { missionId: mission.id, action: "pause" },
                        {
                          onSuccess: () => {
                            sheet.close();
                            toast({ title: t("mobile.thread.done.paused"), agentId: mission.agentId });
                          },
                          onError: fail,
                        },
                      ),
                  },
                ]
              : []),
            ...(mission.canAct && mission.status === "paused"
              ? [
                  {
                    key: "resume",
                    icon: "sparkle" as const,
                    sf: "sparkles" as const,
                    label: t("mobile.thread.resume"),
                    onPress: () =>
                      control.mutate(
                        { missionId: mission.id, action: "resume" },
                        {
                          onSuccess: () => {
                            sheet.close();
                            toast({ title: t("mobile.thread.done.resumed"), agentId: mission.agentId });
                          },
                          onError: fail,
                        },
                      ),
                  },
                ]
              : []),
          ]
        : onMission
          ? [
              {
                key: "mission",
                icon: "target" as const,
                sf: "scope" as const,
                label: t("mobile.chat.toMission"),
                hint: t("mobile.thread.toMissionHint"),
                onPress: onMission,
              },
            ]
          : []),
    ],
    [
      ...(mission
        ? mission.canManage && open
          ? [
              {
                key: "done",
                icon: "check" as const,
                sf: "checkmark" as const,
                label: t("mobile.thread.conclude"),
                hint: t("mobile.thread.concludeHint"),
                onPress: () =>
                  close.mutate(
                    { missionId: mission.id, outcome: "done", saveToWiki: true },
                    {
                      onSuccess: () => {
                        sheet.close();
                        successHaptic();
                        toast({ title: t("mobile.thread.done.concluded"), agentId: mission.agentId });
                      },
                      onError: fail,
                    },
                  ),
              },
            ]
          : []
        : thread.canManage
          ? [
              thread.state === "closed"
                ? {
                    key: "reopen",
                    icon: "reply" as const,
                    sf: "text.bubble" as const,
                    label: t("mobile.thread.reopen"),
                    onPress: () => act("reopen"),
                  }
                : {
                    key: "close",
                    icon: "check" as const,
                    sf: "checkmark" as const,
                    label: t("mobile.thread.close"),
                    hint: t("mobile.thread.closeHint"),
                    onPress: () => act("close"),
                  },
            ]
          : []),
      ...(thread.canManage
        ? [
            {
              key: "archive",
              icon: "archive" as const,
              sf: "archivebox" as const,
              label: t("mobile.thread.archive"),
              hint: t("mobile.thread.archiveHint"),
              onPress: () => act("archive"),
            },
          ]
        : []),
    ],
  ];
}

export function ThreadOptions(of: ThreadOptionsOf) {
  const { t } = useTranslation();
  const { thread, mission } = of;
  const [first, second] = useThreadOptionRows(of);
  // A thread on a GIF or a sticker has no words of its own to title it (ADR 0091).
  const title = thread.title?.trim() || previewOf(thread.rootText) || t("mobile.chat.thread");
  const subtitle = threadMenuSubtitle(t, thread, Boolean(mission));
  return (
    <>
      <SheetTitle
        leading={<Tile icon={mission ? "target" : "reply"} />}
        title={title}
        {...(subtitle ? { subtitle } : {})}
      />
      <ActionList items={first.map(sheetItem)} />
      <ActionList items={second.map(sheetItem)} />
    </>
  );
}

// ── ⋯ of a channel or a DM ───────────────────────────────────────────────────

/** What a channel's or a DM's options are about (`ChannelOptions`, `useChannelOptionRows`). */
export interface ChannelOptionsOf {
  channelId: string;
  /** An agent's DM: "Profile". */
  agentId?: string | null | undefined;
  onPins: () => void;
  /** A channel: who is in it (and, for admins, adding and removing). */
  onMembers?: (() => void) | undefined;
  /** A DM: searching it (its header keeps the room for the name and the agent's own buttons). */
  onSearch?: (() => void) | undefined;
}

/**
 * A channel's or a DM's options: searching it (a DM), who is in it, its pins, its section, whether agents reply in
 * threads, its wallpaper and the agent's profile, each where it applies. None for `of` null (a bar that lists no
 * options, which reads its hooks all the same): its pins, the person's sections and its picks of the lists are not
 * asked for then (who may change it reads the channel list the conversation holds anyway), and the person's sections
 * only for a channel, the one whose row says its section.
 */
export function useChannelOptionRows(of: ChannelOptionsOf | null): OptionRow[] {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const channelId = of?.channelId ?? "";
  // A channel's: who is in it, its section, whether agents reply in threads.
  const channelRows = Boolean(of?.onMembers);
  // The timeline already reads this page. Opening the menu alone never fetches coding sessions.
  const threads = useChannelThreads(orgId, channelId, "all", false);
  const openCount = threads.isSuccess ? threads.data.threads.filter((row) => row.state === "open").length : 0;
  const more = threads.isSuccess && !!threads.data.nextCursor;
  const pins = usePins(orgId, channelId, of !== null);
  const count = pins.data?.length ?? 0;
  // Who may change the channel (its "reply in threads").
  const moves = useMovesChannel(channelId);
  // Only what this sheet reads of the lists (whether it is a DM): they are read again for any message.
  const api = useApi();
  const isDm = useCallback((all: DirectMessage[]) => all.some((d) => d.channelId === channelId), [channelId]);
  // "Agents reply in threads" (ADR 0214), for whoever may change the channel: undefined where it isn't a channel.
  const threadsOf = useCallback(
    (all: Channel[]) => {
      const c = all.find((x) => x.id === channelId);
      return c ? c.replyInThreads === true : undefined;
    },
    [channelId],
  );
  const replyInThreads = useQuery({ ...channelsQuery(api, orgId), select: threadsOf, enabled: channelRows }).data;
  const qc = useQueryClient();
  const toast = useToast();
  const setThreads = useMutation({
    mutationFn: (on: boolean) => api.chat.update(orgId, channelId, { replyInThreads: on }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.channels(orgId) }),
    onError: (e) => toast({ title: errorText(t, e, i18n.language), icon: "x" }),
  });
  // The person's own section it sits in (ADR 0260).
  const ownSections = useSidebarView(orgId, channelRows).sections ?? [];
  const sectionName = ownSections.find((s) => s.id === sectionOfChannel(ownSections, channelId))?.name;
  // This conversation's own background, mine alone; none of its own: it follows the others.
  const { org } = useOrg();
  const dm = useQuery({ ...dmsQuery(api, orgId), select: isDm, enabled: of !== null }).data === true;
  const ownWallpaper = conversationWallpaperOf(org?.chatPrefs, channelId);
  const nameOf = useWallpaperName();
  if (!of) return [];
  const { agentId, onPins, onMembers, onSearch } = of;
  const section = sectionName ?? t("mobile.sections.none");
  const wallpaper = ownWallpaper ? nameOf(ownWallpaper, dm) : t("settings.account.chat.wallpaper.sameShort");
  return [
    ...(onSearch
      ? [
          {
            key: "search",
            icon: "search" as const,
            sf: "magnifyingglass" as const,
            label: t("searchPage.searchHere"),
            onPress: onSearch,
          },
        ]
      : []),
    ...(onMembers
      ? [
          {
            key: "members",
            icon: "members" as const,
            sf: "person.2" as const,
            label: t("shell.members"),
            onPress: onMembers,
          },
        ]
      : []),
    ...((agentId || onMembers) && (openCount || more)
      ? [
          {
            key: "openThreads",
            icon: "reply" as const,
            sf: "text.bubble" as const,
            label: t("coding.openThreads"),
            ...(!more
              ? { sub: formatInt(i18n.language, openCount), trailing: <Count value={openCount} max={99} /> }
              : {}),
            onPress: () => sheet.push(<OpenThreadsSheet channelId={channelId} />),
          },
        ]
      : []),
    {
      key: "pins",
      icon: "pin",
      sf: "pin",
      label: t("mobile.pins.title"),
      ...(pins.isSuccess && count === 0 ? { hint: t("mobile.pins.none") } : {}),
      ...(count > 0 ? { trailing: <Count value={count} max={99} /> } : {}),
      // How many, as the sheet's count says it ("99+" past 99); none yet, as its line says it.
      sub:
        count > 0
          ? count > 99
            ? `${formatInt(i18n.language, 99)}+`
            : formatInt(i18n.language, count)
          : pins.isSuccess
            ? t("mobile.pins.none")
            : undefined,
      onPress: onPins,
    },
    ...(onMembers
      ? [
          {
            key: "sector",
            icon: "list" as const,
            sf: "list.bullet" as const,
            label: t("mobile.sections.title"),
            hint: section,
            sub: section,
            onPress: () => {
              sheet.close();
              router.push(sectorHref(channelId));
            },
          },
        ]
      : []),
    ...(onMembers && moves && replyInThreads !== undefined
      ? [
          {
            key: "threads",
            icon: "reply" as const,
            sf: "text.bubble" as const,
            // Where agents reply, said whichever it is: a check alone said nothing of the other side.
            label: t("channel.agentsReply"),
            hint: t(replyInThreads ? "channel.replyWhere.thread" : "channel.replyWhere.channel"),
            sub: t(replyInThreads ? "channel.replyWhere.thread" : "channel.replyWhere.channel"),
            disabled: setThreads.isPending,
            onPress: () => setThreads.mutate(!replyInThreads),
          },
        ]
      : []),
    {
      key: "wallpaper",
      icon: "image",
      sf: "photo",
      label: t("settings.account.chat.wallpaper.title"),
      hint: wallpaper,
      sub: wallpaper,
      onPress: () => {
        sheet.close();
        router.push(wallpaperHrefs.choose({ channelId }));
      },
    },
    ...(agentId
      ? [
          {
            key: "profile",
            icon: "person" as const,
            sf: "person.crop.circle" as const,
            leading: <AgentFace agentId={agentId} size={20} live={false} />,
            label: t("mobile.chat.profile"),
            onPress: () => {
              sheet.close();
              router.push(`/agent/${agentId}`);
            },
          },
        ]
      : []),
  ];
}

export function ChannelOptions({
  title,
  subtitle,
  leading,
  about,
  ...of
}: ChannelOptionsOf & {
  title: string;
  subtitle?: string;
  leading: ReactNode;
  /** Under the title: a person's status in a DM with them (ADR 0084). */
  about?: ReactNode;
}) {
  const rows = useChannelOptionRows(of);
  return (
    <>
      <SheetTitle leading={leading} title={title} {...(subtitle ? { subtitle } : {})} />
      {about}
      <ActionList items={rows.map(sheetItem)} />
    </>
  );
}

// ── /summary of a mission ────────────────────────────────────────────────────

/**
 * Where the mission stands (only for me), in the web card's lines, one fact a row: the server's `text` is English.
 * Loading, the rows' shape; failed, what happened and the way to ask again.
 */
export function MissionSummaryView({ missionId }: { missionId: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const summary = useQuery({
    queryKey: keys.missionPart(orgId, missionId, "summary"),
    queryFn: () => api.missions.summary(orgId, missionId),
    staleTime: 0,
  });
  return (
    <>
      <SheetTitle leading={<Tile icon="sparkle" />} title={t("mobile.plus.summary")} />
      {summary.isError ? (
        <LoadFailed onRetry={() => void summary.refetch()} />
      ) : !summary.data ? (
        <SkeletonList rows={2} />
      ) : (
        <GroupedList>
          {summaryParts(summary.data).map((p) => (
            <GroupedRow
              key={p.key}
              label={t(`missions.summary.${p.key}`, { count: p.count, total: p.total ?? 0 })}
              labelLines={0}
            />
          ))}
        </GroupedList>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: "row", gap: 8 },
  tileBtn: { flex: 1 },
  // The four share the list's width and edges (its sides are theirs), each a flat raised square as the list is.
  tileIn: {
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 76,
    paddingHorizontal: 4,
    borderRadius: 18,
    borderCurve: "continuous",
  },
});
