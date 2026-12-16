import { type Artifact, type ArtifactDetail, useFileUnread } from "@agenteschat/client";
import { activityText } from "@agenteschat/client/lib/activity";
import { textOrMedia } from "@agenteschat/client/lib/media";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  CHROME_MAX_SCALE,
  Count,
  Glass,
  Icon,
  PressScale,
  padPastFold,
  SCREEN_X,
  Text,
  TOUCH,
  useFoldRoom,
  useTheme,
} from "@/ui";
import { nameInk, workingEntries } from "../../chat/logic";
import { Face } from "../../shared/Face";
import { useDirectory, useOrgId } from "../../shared/hooks";
import { agentLook } from "../../shared/logic";
import { MentionCount } from "../../shared/parts";
import { useOpenFileTalk, useTalkMessages, useTalkRuns } from "./hooks";
import { talkKindOf, talkLine } from "./logic";

/** The line's height, and the least room under it (over a phone with no home indicator). */
export const TALK_LINE_H = 56;
const SIDE = 12;
/** Faces of who took part, at most, their side and the ring that parts them. */
const FACES = 3;
const FACE = 24;
const RING = 2;

type TalkFile = Pick<Artifact, "id" | "kind" | "title" | "conversation" | "createdBy"> & {
  content?: ArtifactDetail["content"];
};

/** The room the line takes at the bottom of a file's screen, the home indicator's with it: what floats clears it. */
export function useTalkLineRoom(): number {
  const insets = useSafeAreaInsets();
  return TALK_LINE_H + Math.max(insets.bottom, SIDE) + 8;
}

/**
 * The conversation under a live file (ADR 0199, the task's conversation row in glass), a picture, a video or a PDF
 * (ADR 0208): the faces of who took part, the agent at work there first in its aura (ADR 0084 §26), then what it is
 * doing in its color ("Atlas is making images…"), else the last message ("Atlas: Done, summed by status."), else
 * "Talk about this canvas"; how many, my mentions in red, and the chevron. A tap pushes the conversation over the file
 * (ADR 0208), the only way into it from the file. It floats over the file at the bottom (`floating`), sits in a bar of
 * the screen's own (`viewer`: a compact button in the media toolbar) or closes the screen's column;
 * with the keyboard up it goes, and comes back when it goes down. `onOpen`: what a tap does instead. Folded like a
 * book, the line keeps to the half past the fold rather than across it (ADR 0212); a bar it sits in keeps it there
 * itself.
 */
export function FileTalkLine({
  file,
  floating = false,
  viewer,
  look,
  onOpen,
}: {
  file: TalkFile | undefined;
  floating?: boolean;
  viewer?: "preview" | "label" | "icon";
  /**
   * Over a picture or a video (the viewer's bottom bar, the approved look): on iOS a capsule of glass as tall as the bar
   * buttons beside it, its count a filled pill; on Android Material 3's tonal button in the floating toolbar.
   */
  look?: "media";
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const { colors: c, scheme, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const orgId = useOrgId();
  const dir = useDirectory();
  const keyboardUp = useKeyboardState((state) => state.isVisible);
  const talk = file?.conversation ?? null;
  const messages = useTalkMessages(talk);
  const runs = useTalkRuns(file?.id ?? "", talk);
  const { mentions } = useFileUnread(orgId, file?.id ?? "");
  const open = useOpenFileTalk(file);
  const foldSide = useFoldRoom();

  const line = useMemo(() => {
    const entries = workingEntries(runs, [], (id) => dir.anyAgent(id)?.name ?? "");
    const agent = entries.find((e) => e.type === "agent");
    const last = messages.at(-1);
    return talkLine({
      count: talk?.count ?? messages.length,
      working: agent ? { agentId: agent.id, text: activityText(t, entries) } : null,
      last: last ? { name: dir.nameOf(last.author), text: textOrMedia(t, last.body, last.meta) } : null,
    });
  }, [runs, messages, talk?.count, dir, t]);

  if (keyboardUp) return null;
  const kind = talkKindOf(file);
  // Not known yet: the home indicator's room, where the line will be (a floating one waits unseen).
  if (!file || !kind) return floating || viewer ? null : <View style={{ height: Math.max(insets.bottom, SIDE) + 8 }} />;
  // The agent at work leads the faces, in its aura: the one sign of its work.
  const worker = line.state === "working" ? line.agentId : null;
  const took = talk?.participants ?? [];
  const people = (
    worker
      ? [{ type: "agent" as const, id: worker }, ...took.filter((p) => !(p.type === "agent" && p.id === worker))]
      : took
  ).slice(0, FACES);
  const workingAgent = worker ? dir.agentById.get(worker) : undefined;
  const color = agentLook(workingAgent).color;
  const ink = workingAgent ? nameInk(color, scheme === "dark") : c.agent;
  const words =
    line.state === "start"
      ? t("mobile.live.talk.start", { what: t(`live.conversation.this.${kind}`) })
      : line.text || t(`live.conversation.title.${kind}`);
  const label = [
    t(`live.conversation.title.${kind}`),
    words,
    line.count > 0 ? t("live.conversation.toggle", { count: line.count }) : null,
    mentions > 0 ? t("shell.unreadMentions", { count: mentions }) : null,
  ]
    .filter(Boolean)
    .join(", ");
  const press = onOpen ?? (() => open({ selection: null }));
  if (viewer && look === "media") {
    const content = (
      <>
        {worker ? (
          <Face who={{ type: "agent", id: worker }} size={FACE} live={false} mode="run" />
        ) : (
          <Icon name="chat" size={20} color={c.ink} />
        )}
        <Text
          variant={Platform.OS === "android" ? "label" : "title"}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          numberOfLines={1}
          style={[styles.mediaText, worker && { color: ink }]}
        >
          {t("live.conversation.button")}
        </Text>
        {mentions > 0 ? (
          <MentionCount count={mentions} />
        ) : line.count > 0 ? (
          <Count value={line.count} max={99} inverted fill={c.ink} color={c.bg} />
        ) : null}
      </>
    );
    const pressing = {
      haptic: false,
      onPress: press,
      accessibilityRole: "button" as const,
      accessibilityLabel: label,
      accessibilityHint: t("mobile.live.talk.openHint"),
    };
    return Platform.OS === "android" ? (
      <PressScale
        {...pressing}
        ripple={{ borderless: false }}
        style={[styles.tonal, { backgroundColor: c.tonal }]}
        contentStyle={styles.mediaContent}
      >
        {content}
      </PressScale>
    ) : (
      <PressScale {...pressing} style={styles.capsule}>
        <Glass liquid interactive={false} style={[styles.capsule, styles.mediaContent, styles.capsulePad]}>
          {content}
        </Glass>
      </PressScale>
    );
  }
  if (viewer) {
    const preview = viewer === "preview" && line.state !== "start";
    return (
      <PressScale
        haptic={false}
        onPress={press}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t("mobile.live.talk.openHint")}
        style={[styles.viewer, { backgroundColor: c.glassSolid }]}
        contentStyle={[styles.viewerContent, viewer === "icon" && styles.iconContent]}
      >
        {worker && viewer !== "icon" ? (
          <Face who={{ type: "agent", id: worker }} size={FACE} live={false} mode="run" />
        ) : (
          <Icon name="chat" size={20} color={worker ? ink : c.ink} />
        )}
        {viewer !== "icon" ? (
          <Text
            variant="subhead"
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            numberOfLines={1}
            style={[styles.viewerText, worker && { color: ink }]}
          >
            {preview ? words : t("live.conversation.button")}
          </Text>
        ) : null}
        {mentions > 0 ? (
          <MentionCount count={mentions} />
        ) : line.count > 0 ? (
          <Count value={line.count} max={99} color={c.ink2} />
        ) : null}
      </PressScale>
    );
  }
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.at,
        floating && styles.floating,
        { paddingBottom: Math.max(insets.bottom, SIDE) },
        !floating && { backgroundColor: c.bg },
        foldSide && padPastFold(foldSide, SCREEN_X),
      ]}
    >
      <PressScale
        haptic={false}
        onPress={press}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t("mobile.live.talk.openHint")}
        style={Platform.OS === "android" ? { borderRadius: TALK_LINE_H / 2, boxShadow: shadows.e1 } : undefined}
      >
        <Glass
          liquid
          interactive={false}
          intensity={70}
          // Android's glass is an opaque near-white: its edge is a 1 dp outline, as Material marks one, or the pill
          // vanished into the white page.
          style={[
            styles.pill,
            Platform.OS === "android" ? { borderWidth: 1, borderColor: c.separator } : { borderColor: c.line2 },
          ]}
        >
          {people.length > 0 ? (
            <View style={styles.faces}>
              {people.map((p, i) => {
                const atWork = p.type === "agent" && p.id === worker;
                return (
                  <View
                    key={`${p.type}:${p.id}`}
                    style={[
                      styles.face,
                      atWork && styles.aura,
                      i > 0 && styles.faceOver,
                      p.type === "agent" ? styles.tile : styles.round,
                      { borderColor: c.glassSolid },
                    ]}
                  >
                    <Face who={p} size={FACE} live={false} mode={atWork ? "run" : "idle"} />
                  </View>
                );
              })}
            </View>
          ) : (
            <Icon name="chat" size={20} color={c.muted} />
          )}
          <View style={styles.words}>
            {line.state === "working" ? (
              <Text variant="body" numberOfLines={1} style={[styles.working, { color: ink }]}>
                {words}
              </Text>
            ) : (
              <Text variant="body" tone={line.state === "start" ? "muted" : "ink2"} numberOfLines={1}>
                {words}
              </Text>
            )}
          </View>
          {line.count > 0 ? (
            <Text variant="subhead" tone="faint" style={styles.count}>
              {line.count}
            </Text>
          ) : null}
          <MentionCount count={mentions} />
          <Icon name="right" size={16} color={c.faint} />
        </Glass>
      </PressScale>
    </View>
  );
}

const styles = StyleSheet.create({
  // Over a picture: iOS's capsule as tall as the bar buttons (16 at its start, 10 past a count), Android's tonal button
  // (Material 3's 48, its icon 16 from its start and its words 24 from its end).
  capsule: { height: TOUCH, borderRadius: TOUCH / 2 },
  capsulePad: { paddingLeft: 16, paddingRight: 12 },
  tonal: { height: 48, borderRadius: 24, paddingLeft: 16, paddingRight: 24 },
  mediaContent: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  mediaText: { flexShrink: 1 },
  // On the page's own sides, as the slides, pages and cells over it.
  viewer: { height: TOUCH, borderRadius: TOUCH / 2 },
  viewerContent: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 8 },
  iconContent: { paddingHorizontal: 4, gap: 4 },
  viewerText: { flexShrink: 1, fontWeight: "600" },
  at: { paddingHorizontal: SCREEN_X, paddingTop: 8 },
  floating: { position: "absolute", left: 0, right: 0, bottom: 0 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: TALK_LINE_H,
    paddingHorizontal: 12,
    borderRadius: TALK_LINE_H / 2,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  faces: { flexDirection: "row", alignItems: "center" },
  face: { borderWidth: RING, overflow: "hidden" },
  // The face at work keeps its aura past its ring (the pill's own height has room for it).
  aura: { overflow: "visible" },
  faceOver: { marginLeft: -6 },
  round: { borderRadius: (FACE + RING * 2) / 2 },
  // An agent's tile keeps its corner: 30% of the side, as every face tile.
  tile: { borderRadius: Math.round((FACE + RING * 2) * 0.3) },
  words: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  working: { flexShrink: 1, fontWeight: "600" },
  count: { fontWeight: "600" },
});
