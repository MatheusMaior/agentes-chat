import {
  CHAT_RHYTHM,
  type ChatStyle,
  type ChatTone,
  chatLookOf,
  facesShown,
  textSizeOf,
} from "@agenteschat/client/lib/chat-look";
import {
  hasWallpaper,
  resolveWallpaper,
  type Wallpaper,
  wallpaperFor,
  wallpaperHueOf,
} from "@agenteschat/client/lib/wallpaper";
import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import { wallpaperStrength } from "@agenteschat/ui/sky/wallpaper";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import { type LayoutChangeEvent, type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import { useOrg } from "@/providers/org";
import { type ChipLine, useTextScale, useTheme } from "@/ui";
import { cardEdge, type Scheme } from "@/ui/palette";
import { usePane } from "@/ui/pane";
import type { Corners } from "@/ui/radius";
import { BUBBLE_X, SPACE } from "@/ui/rhythm";
import { os, type TextVariant, variantStyle } from "@/ui/Text";
import { BUBBLE_PART_CORNERS, BUBBLE_RADIUS, MESSAGE_CARD_CORNERS, useBubblePart } from "../shared/bubble-part";
import { BUBBLE_PAD_V } from "./bubble-cap";
import { keepSize, keptSize } from "./kept-sizes";
import {
  BUBBLE_LEAD,
  BUBBLES_EDGE,
  BUBBLES_END,
  bubbleFill,
  type CardPlace,
  CHAT_TEXT,
  CHAT_TEXT_MAX_SCALE,
  COMPACT_FACE,
  COMPACT_GAP,
  cardMaterial,
  incomingFill,
  MSG_INSET,
  quietInset,
  ROW_BODY_INSET,
  rowBodyInset,
} from "./logic";
import { useRowEnv } from "./row-env";
import { wallpaperKey } from "./wallpaper-logic";

/** How this conversation's rows are drawn (`chatLookOf`, as on the web's `MessageLook`). */
export interface RowLook {
  style: ChatStyle;
  tone: ChatTone;
  /** My bubble in `bubbles`; null: the app's gray. */
  fill: string | null;
  /** False where the name says nothing (a DM's two speakers). */
  names: boolean;
  /** False where the sides say who spoke (`facesShown`, a DM with mine on the right): no face on the other side's rows. */
  faces: boolean;
  /** The words per the person's Tamanho do texto (`CHAT_TEXT`); null outside a conversation: the page's own body. */
  text: { fontSize: number; lineHeight: number } | null;
  /**
   * A background behind the rows (`ChatWallpaper`): someone else's bubble is lifted off it (`WALLPAPER_LIFT`) and
   * every bubble takes the cards' light edge (`liftedEdge`), so none fades into it. Rows with no bubble stay as they
   * are (the background is at half behind them).
   */
  wallpaper?: boolean;
}

export const ROW_LOOK_DEFAULT: RowLook = {
  style: "comfortable",
  tone: "light",
  fill: null,
  names: true,
  faces: true,
  text: null,
};
export const RowLookContext = createContext<RowLook>(ROW_LOOK_DEFAULT);
export const useRowLook = () => useContext(RowLookContext);

/**
 * The line a chip in a message's words stands in (`InlineChip`), as the words' `Text` sets it: a conversation's words
 * (`text`), else `variant` on its line (`lineHeight`, else the variant's own) grown by the person's text size.
 */
export function chipLineOf(
  text: RowLook["text"],
  variant: TextVariant,
  lineHeight: number | undefined,
  textScale: number,
): ChipLine {
  if (text) return { ...text, cap: CHAT_TEXT_MAX_SCALE };
  const own = variantStyle(variant);
  return {
    fontSize: Math.round((own.fontSize ?? 17) * textScale),
    lineHeight: Math.round((lineHeight ?? own.lineHeight ?? 22) * textScale),
  };
}

/** The line of a chip whose words don't say theirs (`chipLineOf`): a conversation's words, else the body's. */
export function useChipLine(line: ChipLine | undefined): ChipLine {
  const text = useRowLook().text;
  const textScale = useTextScale();
  return line ?? chipLineOf(text, "body", undefined, textScale);
}

/** In a narrow bubble use the face's natural spacing for prose, including voice transcripts. */
export const rowText = (style: ChatStyle, text: NonNullable<RowLook["text"]>) =>
  style === "bubbles" && os === "android" ? { ...text, letterSpacing: 0 } : text;

/**
 * The conversation's look. When I choose a color, it follows the agent in a DM and the workspace’s sky elsewhere.
 * `channelId`: the conversation, whose background (its own, or the one behind every conversation) lifts its bubbles.
 */
export function useConversationLook(dm: boolean, agentColor?: AgentColorName, channelId?: string | null): RowLook {
  const { org } = useOrg();
  const { colors, scheme } = useTheme();
  const { style, tone } = chatLookOf(org?.chatPrefs, dm);
  const text = CHAT_TEXT[textSizeOf(org?.chatPrefs)];
  const fill = bubbleFill(agentColor ?? "sky", tone, colors, scheme === "dark");
  const wallpaper = Boolean(channelId) && hasWallpaper(wallpaperFor(org?.chatPrefs, channelId));
  return useMemo(
    () => ({
      style,
      tone,
      fill,
      names: !dm,
      faces: facesShown(style, dm),
      wallpaper,
      text: rowText(style, text),
    }),
    [style, tone, fill, dm, text, wallpaper],
  );
}

/**
 * The background a conversation shows, mine alone (its own, else the one behind every conversation), "auto" made its color: the
 * agent's in a DM with one, the workspace's sky elsewhere; and how strong, in its look (half where there are no
 * bubbles). Stable while the choice stays the same, so what paints it never redraws for the conversation.
 */
export function useConversationWallpaper(
  dm: boolean,
  channelId: string | null | undefined,
  agentColor?: AgentColorName,
): { wallpaper: Wallpaper; strength: number } {
  const { org } = useOrg();
  const { style } = chatLookOf(org?.chatPrefs, dm);
  const chosen = wallpaperFor(org?.chatPrefs, channelId);
  const own = dm ? wallpaperHueOf(agentColor) : null;
  const strength = wallpaperStrength(style === "bubbles");
  const key = wallpaperKey(chosen);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new copy of the same choice paints the same thing
  return useMemo(() => ({ wallpaper: resolveWallpaper(chosen, own), strength }), [key, own, strength]);
}

/** This conversation's rhythm: every row and line of its list takes its room from here. */
export const useRhythm = () => CHAT_RHYTHM[useRowLook().style];

/**
 * What a row's measured size depends on besides its content, for the sizes kept across the list's unmounts
 * (`kept-sizes.ts`): the width it lays out in (the window's, or its pane's), the system's text size, the person's
 * Tamanho do texto and the conversation's look (its insets and faces).
 */
export function useLayoutKey(): string {
  // The window's, read once for every row (`RowEnv`); a conversation in a pane (ADR 0212) lays out at the pane's width.
  const { width: windowWidth, fontScale } = useRowEnv();
  const pane = usePane();
  const width = pane ? pane.width : windowWidth;
  const { style, faces, text } = useRowLook();
  return `${Math.round(width)}:${fontScale}:${style}:${faces ? 1 : 0}:${text?.fontSize ?? 0}`;
}

/**
 * The width a part of a row has (its pictures' room), kept across the list's unmounts (`kept-sizes.ts`): a row coming
 * back lays out at its size from its first frame, never at a guess first. 0 until it is first measured.
 */
export function useKeptWidth(part: string): [number, (e: LayoutChangeEvent) => void] {
  const key = `${part}:${useLayoutKey()}`;
  const [width, setWidth] = useState(() => keptSize(key) ?? 0);
  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const measured = e.nativeEvent.layout.width;
      keepSize(key, measured);
      setWidth(measured);
    },
    [key],
  );
  return [width, onLayout];
}

/**
 * In a message's body, which sets what stands between its parts: the value is how far past that gap a card stands off
 * the words above it (`CHAT_RHYTHM`'s `card` past its `part`, 0 with no words). Null outside a body.
 */
export const RowPartContext = createContext<number | null>(null);

/** A part's own top, for where it also stands alone (a mission's screen): in a message's body the body sets it. */
export const useOwnTop = (marginTop: number) => (useContext(RowPartContext) === null ? { marginTop } : undefined);

/** `useOwnTop` for a card, the one thing in a body with room of its own: `CHAT_RHYTHM`'s `card` under words. */
export const useCardTop = (marginTop = 0) => ({ marginTop: useContext(RowPartContext) ?? marginTop });

/**
 * A request or work update follows the speaker's run. Other parts of the message and white cards in the
 * other looks stand apart. Outside a body (a mission's screen, the inbox) the card keeps its own corners.
 */
export function useMessageCardCorners(): Corners | null {
  const part = useBubblePart();
  const inBody = useContext(RowPartContext) !== null;
  if (part) return part.corners ?? BUBBLE_PART_CORNERS;
  return inBody ? MESSAGE_CARD_CORNERS : null;
}

/** Where a card stands (`cardMaterial`): a bubble of a message, a message's card in the other looks, or away. */
export function useCardPlace(): CardPlace {
  const part = useBubblePart();
  const inBody = useContext(RowPartContext) !== null;
  return part ? "bubbles" : inBody ? "lines" : "away";
}

/**
 * The one frame of a card that shows in a message, spread last over the card's own (`cardMaterial`): in a conversation
 * of bubbles the bubbles' own material, someone else's bubble's gray with no hairline (and its light edge over a
 * background), so a turn reads as one stack of the same frames; in the other looks a white card with the cards' ring
 * (iOS's `e1`; on Android, whose elevations have no ring, a hairline), every corner round; outside a message (a
 * mission's screen, the inbox) the app's raised card with its shadow, at the card's own corners. `fill`: the color
 * behind its content, for what fades into it or rings a face on it; `well`: what a part inside it stands on (a detail,
 * an option, a field, a tile); `bubble`: whether it is a bubble part.
 */
export function useMessageCardFrame(): {
  style: StyleProp<ViewStyle>;
  fill: string;
  well: string;
  bubble: boolean;
  face?: ReactNode;
} {
  const { colors, shadows, scheme } = useTheme();
  const part = useBubblePart();
  const place = useCardPlace();
  const cardCorners = useMessageCardCorners();
  const lifted = useRowLook().wallpaper === true;
  return useMemo(() => {
    const { fill, well } = cardMaterial(place, colors, scheme, lifted);
    // Some standalone cards have their own hairline. Clear it here before applying a wallpaper's edge.
    if (part)
      return {
        style: [{ backgroundColor: part.fill, borderWidth: 0 }, cardCorners, part.edge],
        fill: part.fill,
        well,
        bubble: true,
        face: part.face,
      };
    // The block's hairline in the edge's color: unset, it was drawn black (a request's "How it got here").
    const style =
      place === "lines"
        ? {
            backgroundColor: fill,
            borderColor: colors.line2,
            boxShadow: shadows.e1,
            borderWidth: os === "android" ? StyleSheet.hairlineWidth : 0,
          }
        : { backgroundColor: fill, borderColor: colors.line2, boxShadow: `${shadows.e1}, ${shadows.top}` };
    return { style: [style, cardCorners], fill, well, bubble: false };
  }, [part, place, cardCorners, colors, scheme, lifted, shadows]);
}

/** What a part inside a message's card stands on (`useMessageCardFrame`'s `well`), for a part drawn apart from it. */
export const useCardWell = () => useMessageCardFrame().well;

/**
 * The frame of a table or code card in a message's words (`TableCard`, `CodeCard`): in a conversation of bubbles a
 * sheet in the page's color with a hairline, standing on the bubble (the sunken gray on the bubble's gray read as one
 * gray inside another, ADR 0259); in the other looks the sunken plate on the page.
 */
export function useWordsCard(): { fill: string; edge: string } {
  const { colors } = useTheme();
  const bubbled = useRowLook().style === "bubbles";
  return bubbled ? { fill: colors.bg, edge: colors.line2 } : { fill: colors.sunken, edge: colors.line };
}

/**
 * The one color under a message's words, said by its row (`MessageRow`): someone else's bubble, a mention's amber over
 * it, or the screen. Null where no row says it.
 */
export const WordsSurfaceContext = createContext<string | null>(null);

/**
 * What a block lying flat on a message's words paints where it must hide what is under it (a chart's open points, a
 * table's standing column and its fade): the color its row says, else the look's own (the bubble's gray, lifted over a
 * background, or the screen with no bubbles).
 */
export function useWordsSurface(): string {
  const said = useContext(WordsSurfaceContext);
  const { colors, scheme } = useTheme();
  const look = useRowLook();
  if (said) return said;
  if (look.style !== "bubbles") return colors.bg;
  return incomingFill(colors, scheme, look.wallpaper);
}

/**
 * Where a plate standing on its own among the rows starts and ends (the agents' talk quoted with no reply here): in a
 * conversation of bubbles on the bubbles' own column, as wide as one, so it never stands a step in from them and past
 * their end; in the other looks at `start` (the words' column), with the room a bubble leaves at the end.
 */
export function plateInset(look: RowLook, start: number): { paddingLeft: number; paddingRight: number } {
  if (look.style !== "bubbles") return { paddingLeft: start, paddingRight: 48 };
  const body = rowBodyInset(look);
  return { paddingLeft: body.left, paddingRight: body.right };
}

/** `quietInset` in this conversation's look. */
export const useQuietInset = () => quietInset(useRowLook());

/**
 * A bubble's edge over a background (`RowLook.wallpaper`): the cards' light edge (`cardEdge`), outside the bubble as
 * their ring is, so nothing in it moves. The shadow's blurred layer barely shows over a background, and as a
 * `boxShadow` it cost each bubble two masked layers, drawn again on every frame of a scroll. None on Android, whose
 * cards carry no ring.
 */
export function liftedEdge(scheme: Scheme): ViewStyle | null {
  return cardEdge(scheme, os);
}

/** The rows' frames per style. */
export const lookRows = StyleSheet.create({
  myBubbles: { paddingLeft: "15%", paddingRight: BUBBLES_EDGE },
  bubblesRow: { paddingLeft: BUBBLES_EDGE, paddingRight: BUBBLES_END },
  bubbleTurn: { paddingLeft: ROW_BODY_INSET.bubbles.left },
  bubbleFace: { position: "absolute", left: -BUBBLE_LEAD, bottom: 0 },
  bubbleLabel: { paddingLeft: BUBBLE_X },
  bubbleHead: { flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingLeft: SPACE[1] },
  bubbleAuthor: { flexShrink: 1, minWidth: 0 },
  compactRow: { paddingLeft: MSG_INSET, paddingRight: 12, gap: COMPACT_GAP },
  compactSlot: { width: COMPACT_FACE, paddingTop: 1 },
  // At the default text size one line is 39 points tall.
  bubble: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingVertical: BUBBLE_PAD_V,
    paddingHorizontal: BUBBLE_X,
    borderRadius: BUBBLE_RADIUS,
  },
});
