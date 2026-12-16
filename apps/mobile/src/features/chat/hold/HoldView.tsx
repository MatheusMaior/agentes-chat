import { usePinMessage, useResolveComment, useToggleReaction } from "@agenteschat/client";
import {
  Blur,
  Canvas,
  Group,
  LinearGradient,
  Mask,
  Rect,
  type SkImage,
  Image as SkiaImage,
  vec,
} from "@shopify/react-native-skia";
import { useQueryClient } from "@tanstack/react-query";
import { BlurView } from "expo-blur";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackHandler, type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { GestureDetector, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  interpolate,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { CHROME_MAX_SCALE, Glass, haptics, Icon, type IconName, PressScale, Text, useTheme, useToast } from "@/ui";
import { withAlpha } from "@/ui/palette";
import { RowPressable } from "@/ui/RowPressable";
import { useSaveAll } from "../../files/actions";
import { useOrgId } from "../../shared/hooks";
import { QUICK_REACTIONS } from "../logic";
import { type MessageAction, messageActionsOf } from "../sheets";
import {
  albumActionsOf,
  albumWordOf,
  type HoldBox,
  type HoldTarget,
  holdMenuOf,
  holdMostOf,
  holdRowsFor,
  placeHold,
} from "./logic";
import { snapshotOf } from "./snapshot";
import { endHold, type Held, holdHover, holdTargets, type NativeView, setHoldPicker } from "./store";

const ANDROID = Platform.OS === "android";
const AnimatedBlur = Animated.createAnimatedComponent(BlurView);

/** The reactions' capsule (the prototype's, each system's): its height, its sides, each emoji's room and the "+". */
const REACTIONS = ANDROID
  ? { height: 56, pad: 8, size: 44, apart: 2, plus: 44, plusApart: 4, plusIcon: 24 }
  : { height: 52, pad: 6, size: 42, apart: 2, plus: 36, plusApart: 4, plusIcon: 22 };
/**
 * The menu as each system draws its own: iOS's (24 corners, 7 above and under its rows of 44, the icon 18 in and 13
 * from its words, a hairline 18 in with 6 around it) and Material 3's (4 corners, 8 above and under its rows of 48,
 * 12 in and between, a full-width divider with 8 around it).
 */
const MENU = ANDROID
  ? { radius: 4, pad: 8, row: 48, start: 12, end: 12, apart: 12, icon: 24, rule: 8, ruleSide: 0, min: 248, max: 280 }
  : { radius: 24, pad: 7, row: 44, start: 18, end: 20, apart: 13, icon: 22, rule: 6, ruleSide: 18, min: 250, max: 300 };
const RULE = ANDROID ? 1 : StyleSheet.hairlineWidth;
/** Between the reactions, the message and the menu, and from the screen's sides and its bars. */
const GAP = 8;
/** The fade at the foot of a tall message's lifted start. */
const FADE = 40;
/** A long message's start, lifted in place of the whole of it: a card as wide as a bubble can be. */
const PREVIEW_MAX = 420;
const PREVIEW_LINES = 8;
/** Quick and settled, never past its mark (the lift and the menu coming in). */
const SPRING_IN = { mass: 0.75, damping: 300, stiffness: 1200, overshootClamping: true };
const OUT = { duration: 180, easing: Easing.out(Easing.cubic) };
const QUIET = { duration: 120 };
/** The conversation's picture under the menu, blurred on Android (iOS blurs the screen itself). */
const BLUR = 18;
/** The veil over the blur, in the theme's ground: the menu reads over any conversation. */
const VEIL = { light: 0.32, dark: 0.38 };
/** The blur's strength once in, in each theme (iOS). */
const BLURRED = { light: 40, dark: 50 };

type Lit = {
  key: string;
  label: string;
  icon?: IconName | undefined;
  leading?: ReactNode;
  danger?: boolean | undefined;
};
type Card = "reactions" | "menu";

/**
 * A held message lifted (ADR 0310): over the blurred conversation, where it was, moved only as far as its reactions
 * above and its menu under it need; a tap outside, Back or a pick closes it, and it lands back in its row.
 */
export function HoldView({ held, behind }: { held: Held; behind: RefObject<NativeView | null> | null }) {
  const { t } = useTranslation();
  const { colors, scheme, reducedMotion, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const qc = useQueryClient();
  const orgId = useOrgId();
  const m = held.context.message;
  const toggle = useToggleReaction(orgId, m.id).mutate;
  const pin = usePinMessage(orgId).mutate;
  const resolve = useResolveComment(orgId).mutate;
  const saveAll = useSaveAll();
  const root = useRef<NativeView>(null);
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const [menuSize, setMenuSize] = useState<{ width: number; height: number } | null>(null);
  const [previewHeight, setPreviewHeight] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [backdrop, setBackdrop] = useState<SkImage | null>(null);
  const progress = useSharedValue(0);
  /** Where the lifted message lands as it closes: the row's place then. */
  const landing = useSharedValue<number | null>(null);
  const closing = useRef(false);
  const after = useRef<(() => void)[]>([]);

  const finish = useCallback(() => {
    endHold(held.id);
    for (const then of after.current.splice(0)) then();
  }, [held.id]);
  // Closes it, then runs `then` once the menu is gone from the screen (the words to select, a sheet to open). The
  // lifted message lands where its row is then: the keyboard going down may have moved it.
  const close = useLatestCallback((then?: () => void) => {
    if (then) after.current.push(then);
    if (closing.current) return;
    closing.current = true;
    setHoldPicker(null);
    holdTargets.value = [];
    holdHover.value = null;
    const out = () => {
      progress.value = withTiming(0, reducedMotion ? QUIET : OUT, (done) => {
        if (done) scheduleOnRN(finish);
      });
    };
    held.measure().then((now) => {
      if (now && origin) landing.value = now.y + held.top - origin.y;
      out();
    }, out);
  });

  const actions = messageActionsOf(held.context, close, {
    t,
    orgId,
    meId: held.meId,
    dir: held.dir,
    toast,
    qc,
    toggle,
    pin,
    resolve,
  });
  // The album's own, first under Reply: see them all (its screen, or the lightbox for two or three), save them all.
  const album = held.album;
  const count = album?.files.length ?? 0;
  const albumActions: MessageAction[] = albumActionsOf(count).map((key) =>
    key === "album"
      ? {
          key,
          icon: ANDROID ? "photos" : "apps",
          label: t(`mobile.chat.hold.${albumWordOf(album?.files ?? [])}`, { count }),
          onPress: () => close(album?.open),
        }
      : {
          key,
          icon: ANDROID ? "download" : "photos",
          label: t("mobile.files.album.saveAll", { count }),
          onPress: () => {
            close();
            if (album) void saveAll.save(album.files);
          },
        },
  );
  const all = [...actions.groups.flat(), ...albumActions];
  const reactions = !m.local;

  const run = useLatestCallback((key: string) => {
    if (key.startsWith("react:")) {
      const emoji = key.slice("react:".length);
      if (emoji !== "+") {
        actions.react(emoji);
        return;
      }
      const others = held.context.onMoreReactions;
      close(others ? () => others(m) : undefined);
      return;
    }
    if (key === "more") {
      haptics.selection();
      setMore(true);
      return;
    }
    if (key === "less") {
      setMore(false);
      return;
    }
    const action = all.find((a) => a.key === key);
    if (!action) return;
    action.onPress?.();
    // An action that opens what takes its place (a reminder's sheet, a mission) leaves the menu to go now.
    close();
  });
  useEffect(() => {
    setHoldPicker(run);
  }, [run]);

  // The host's place in the window, and its size: the row was measured in the window.
  const onRoot = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setArea({ width, height });
    root.current?.measureInWindow((x, y) => setOrigin({ x, y }));
  }, []);

  // Android: the app under the menu, drawn once and blurred, faded in as soon as it's there.
  useEffect(() => {
    if (!ANDROID || !behind) return;
    let live = true;
    snapshotOf(behind)
      .then((image) => {
        if (live && image) setBackdrop(image);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [behind]);

  const frame: HoldBox | null = origin
    ? { x: held.frame.x - origin.x, y: held.frame.y - origin.y, width: held.frame.width, height: held.frame.height }
    : null;
  const left = held.anchor.left - (origin?.x ?? 0);
  const right = held.anchor.right - (origin?.x ?? 0);
  // A long message's start, as wide as its bubble (inside the screen).
  const previewWidth = area ? Math.min(right - left, area.width - 2 * GAP, PREVIEW_MAX) : 0;
  const previewX = held.mine ? right - previewWidth : left;
  // Without the face beside someone's bubble and the empty gap above the row.
  const lifted: HoldBox | null = frame
    ? held.image
      ? {
          x: frame.x + held.crop,
          y: frame.y + held.top,
          width: frame.width - held.crop,
          height: frame.height - held.top,
        }
      : previewHeight !== null
        ? { x: previewX, y: frame.y + held.top, width: previewWidth, height: previewHeight }
        : null
    : null;
  // As many actions before "More" as leave the whole message in sight (fewer for a tall one), once it is measured.
  const most =
    lifted && area
      ? holdRowsFor({
          actions: all,
          room: area.height - insets.top - insets.bottom - 2 * GAP,
          reactions: reactions ? REACTIONS.height : 0,
          message: lifted.height,
          gap: GAP,
          menu: { row: MENU.row, pad: MENU.pad, rule: RULE + 2 * MENU.rule },
        })
      : null;
  const menu = holdMenuOf(all, most ?? holdMostOf(all));
  const place =
    lifted && area && menuSize && most !== null
      ? placeHold({
          screen: area,
          clear: { top: insets.top + GAP, bottom: insets.bottom + GAP },
          row: lifted,
          anchor: { left, right },
          mine: held.mine,
          reactions: reactions ? { width: reactionsWidth(held), height: REACTIONS.height } : { width: 0, height: 0 },
          menu: menuSize,
          gap: GAP,
          side: GAP,
        })
      : null;
  const placed = place !== null;

  // In once placed: the row's own copy goes as the lifted one is there.
  useEffect(() => {
    if (!placed) return;
    held.hide();
    progress.value = reducedMotion ? withTiming(1, QUIET) : withSpring(1, SPRING_IN);
  }, [placed, held, progress, reducedMotion]);

  // Back, a tap outside and the screen reader's escape close it (or close "More" first).
  const back = useLatestCallback(() => {
    if (more) setMore(false);
    else close();
  });
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => sub.remove();
  }, [back]);

  // A finger sliding onto another reaction or row is felt each time.
  const feel = useCallback(() => haptics.selection(), []);
  useAnimatedReaction(
    () => holdHover.value,
    (now, before) => {
      if (now && now !== before) scheduleOnRN(feel);
    },
  );

  // What the finger can reach, in the window: each part's place in its card, the card's place known once placed.
  const boxes = useRef(new Map<string, { card: Card; box: HoldBox }>());
  const publish = useLatestCallback(() => {
    if (!origin || !place) return;
    const list: HoldTarget[] = [];
    for (const [key, { card, box }] of boxes.current) {
      const at = card === "reactions" ? place.reactions : place.menu;
      list.push({ key, x: origin.x + at.x + box.x, y: origin.y + at.y + box.y, width: box.width, height: box.height });
    }
    holdTargets.value = list;
  });
  const target = useCallback(
    (key: string, card: Card) => (e: LayoutChangeEvent) => {
      boxes.current.set(key, { card, box: e.nativeEvent.layout });
      publish();
    },
    [publish],
  );
  // Published again whenever the cards move.
  const cardsAt =
    place && origin
      ? [origin.x, origin.y, place.reactions.x, place.reactions.y, place.menu.x, place.menu.y].join()
      : "";
  useEffect(() => {
    if (cardsAt) publish();
  }, [cardsAt, publish]);

  const tap = useTapGesture({
    onDeactivate: (e) => {
      "worklet";
      if (!e.canceled) scheduleOnRN(back);
    },
  });

  const fromY = lifted?.y ?? 0;
  const toY = place?.rowY ?? 0;
  const preview = !held.image;
  const strength = BLURRED[scheme];
  const veil = useAnimatedStyle(() => ({ opacity: progress.value }));
  const blurProps = useAnimatedProps(() => ({ intensity: progress.value * strength }));
  const lift = useAnimatedStyle(() => {
    // A long message's start comes in where it shows; a message lifted whole rises from its row and lands back there.
    const from = preview ? toY : (landing.value ?? fromY);
    return {
      opacity: preview ? progress.value : 1,
      transform: [{ translateY: from + (toY - from) * progress.value }],
    };
  });
  const reactionsIn = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: interpolate(progress.value, [0, 1], [0.6, 1]) }],
  }));
  const menuIn = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: interpolate(progress.value, [0, 1], [0.7, 1]) }],
  }));
  const side = held.mine ? "right" : "left";
  const shadow = ANDROID ? shadows.e2 : shadows.e3;

  // The rows in order, a rule before each group but the first (its key the row after it).
  const rows: ({ rule: true; key: string } | (Lit & { rule?: false }))[] = [];
  menu.groups.forEach((group, g) => {
    group.forEach((a, i) => {
      if (g > 0 && i === 0) rows.push({ rule: true, key: `rule:${a.key}` });
      rows.push(litOf(a));
    });
  });
  const moreRows = menu.more.map(litOf);

  return (
    <View
      ref={root}
      collapsable={false}
      onLayout={onRoot}
      style={StyleSheet.absoluteFill}
      accessibilityViewIsModal
      onAccessibilityEscape={back}
    >
      {/* The conversation under it: blurred and veiled, closing it on a tap. */}
      <GestureDetector gesture={tap}>
        <Animated.View
          style={[StyleSheet.absoluteFill, veil]}
          accessible
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.close")}
        >
          {ANDROID ? (
            backdrop && area ? (
              <Canvas style={StyleSheet.absoluteFill}>
                <SkiaImage image={backdrop} x={0} y={0} width={area.width} height={area.height} fit="cover">
                  <Blur blur={BLUR} mode="clamp" />
                </SkiaImage>
              </Canvas>
            ) : null
          ) : (
            <AnimatedBlur
              animatedProps={blurProps}
              tint={scheme === "dark" ? "systemUltraThinMaterialDark" : "systemUltraThinMaterialLight"}
              style={StyleSheet.absoluteFill}
            />
          )}
          <View style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(colors.bg, VEIL[scheme]) }]} />
        </Animated.View>
      </GestureDetector>

      {/* The message, where it was, moved only as far as its reactions and its menu need. */}
      {frame && lifted && held.image ? (
        <Animated.View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[
            styles.at,
            { left: lifted.x, top: 0, width: lifted.width, height: place?.shown ?? lifted.height },
            place ? lift : styles.unseen,
          ]}
        >
          <Lifted
            image={held.image}
            crop={held.crop}
            top={held.top}
            row={frame}
            width={lifted.width}
            shown={place?.shown ?? lifted.height}
          />
        </Animated.View>
      ) : null}
      {frame && !held.image && held.preview ? (
        // A message too tall to lift whole: who wrote it and its start, measured unseen first (its height places it).
        <Animated.View
          pointerEvents="none"
          onLayout={(e) => setPreviewHeight(Math.ceil(e.nativeEvent.layout.height))}
          style={[
            styles.at,
            styles.preview,
            { left: previewX, top: 0, width: previewWidth, backgroundColor: colors.raised },
            place ? lift : styles.unseen,
          ]}
        >
          <Text variant="footnote" tone="ink2" numberOfLines={1}>
            {held.preview.name}
          </Text>
          <Text variant="body" numberOfLines={PREVIEW_LINES}>
            {held.preview.words}
          </Text>
        </Animated.View>
      ) : null}

      {/* The quick reactions over it, as large as a finger, and "+" for every other. */}
      {reactions && place ? (
        <Animated.View
          style={[
            styles.at,
            styles.capsule,
            {
              left: place.reactions.x,
              top: place.reactions.y,
              height: REACTIONS.height,
              borderRadius: REACTIONS.height / 2,
              paddingHorizontal: REACTIONS.pad,
              transformOrigin: `${side} bottom`,
              boxShadow: shadow,
            },
            ANDROID ? { backgroundColor: scheme === "dark" ? colors.raised2 : colors.bg } : null,
            reactionsIn,
          ]}
        >
          {ANDROID ? null : (
            <Glass
              liquid
              interactive={false}
              style={[StyleSheet.absoluteFill, { borderRadius: REACTIONS.height / 2 }]}
            />
          )}
          {QUICK_REACTIONS.map((emoji, i) => (
            <Reaction
              key={emoji}
              hoverKey={`react:${emoji}`}
              label={t("mobile.chat.reactWith", { emoji })}
              onPress={() => run(`react:${emoji}`)}
              onLayout={target(`react:${emoji}`, "reactions")}
              apart={i > 0 ? REACTIONS.apart : 0}
            >
              <Text variant="display2" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.emoji}>
                {emoji}
              </Text>
            </Reaction>
          ))}
          {held.context.onMoreReactions ? (
            <Reaction
              hoverKey="react:+"
              label={t("mobile.chat.hold.moreReactions")}
              onPress={() => run("react:+")}
              onLayout={target("react:+", "reactions")}
              size={REACTIONS.plus}
              apart={REACTIONS.plusApart}
              plate
            >
              <Icon name="smile" size={REACTIONS.plusIcon} color={colors.ink} />
            </Reaction>
          ) : null}
        </Animated.View>
      ) : null}

      {/* The actions under it, once the message is measured: measured unseen first, then placed. */}
      {most !== null ? (
        <Animated.View
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            setMenuSize((s) => (s && s.width === width && s.height === height ? s : { width, height }));
          }}
          style={[
            styles.at,
            {
              left: place ? place.menu.x : 0,
              top: place ? place.menu.y : 0,
              minWidth: MENU.min,
              maxWidth: MENU.max,
              transformOrigin: `${side} top`,
            },
            place ? menuIn : styles.unseen,
          ]}
        >
          <MenuCard dim={more} shadow={shadow}>
            {rows.map((row) =>
              row.rule ? (
                <Rule key={row.key} />
              ) : (
                <MenuRow key={row.key} item={row} onPress={() => run(row.key)} onLayout={target(row.key, "menu")} />
              ),
            )}
            {moreRows.length > 0 ? (
              <>
                <Rule />
                <MenuRow
                  item={{ key: "more", label: t("mobile.chat.hold.more"), icon: "more" }}
                  trailing="right"
                  onPress={() => run("more")}
                  onLayout={target("more", "menu")}
                />
              </>
            ) : null}
          </MenuCard>
          {/* "More": the rest in a card of its own over the menu's foot, as the system's own menus open a submenu. */}
          {more ? (
            <MoreCard
              rows={moreRows}
              title={t("mobile.chat.hold.more")}
              menuHeight={menuSize?.height ?? 0}
              floor={area && place ? area.height - insets.bottom - GAP - place.menu.y : Number.POSITIVE_INFINITY}
              shadow={shadow}
              onBack={() => run("less")}
              onRun={run}
            />
          ) : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** A function that keeps its identity and runs what the latest render made. */
function useLatestCallback<A extends unknown[], R>(fn: (...args: A) => R) {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** The capsule's width: its six reactions, and "+" where the conversation can pick another. */
function reactionsWidth(held: Held) {
  const quick = QUICK_REACTIONS.length * REACTIONS.size + (QUICK_REACTIONS.length - 1) * REACTIONS.apart;
  const plus = held.context.onMoreReactions ? REACTIONS.plusApart + REACTIONS.plus : 0;
  return 2 * REACTIONS.pad + quick + plus;
}

function litOf(a: MessageAction): Lit {
  return { key: a.key, label: a.label, icon: a.icon, leading: a.leading, danger: a.danger };
}

/**
 * The held row's picture, without the face beside someone's bubble and the gap above it; a tall one's start, fading at
 * its foot.
 */
function Lifted({
  image,
  crop,
  top,
  row,
  width,
  shown,
}: {
  image: SkImage;
  crop: number;
  top: number;
  row: HoldBox;
  width: number;
  shown: number;
}) {
  const picture = <SkiaImage image={image} x={-crop} y={-top} width={row.width} height={row.height} fit="fill" />;
  return (
    <Canvas style={{ width, height: shown }}>
      {shown < row.height - top ? (
        <Mask
          mask={
            <Rect x={0} y={0} width={width} height={shown}>
              <LinearGradient start={vec(0, shown - FADE)} end={vec(0, shown)} colors={["black", "transparent"]} />
            </Rect>
          }
        >
          {picture}
        </Mask>
      ) : (
        <Group>{picture}</Group>
      )}
    </Canvas>
  );
}

/** The menu's card: the system's glass on iOS (the blur before iOS 26), Material's surface on Android. */
function MenuCard({ dim, shadow, children }: { dim: boolean; shadow: string; children: ReactNode }) {
  const { colors } = useTheme();
  const faded = useSharedValue(dim ? 1 : 0);
  useEffect(() => {
    faded.value = withTiming(dim ? 1 : 0, { duration: 160 });
  }, [dim, faded]);
  const style = useAnimatedStyle(() => ({
    opacity: 1 - faded.value * 0.6,
    transform: [{ scale: 1 - faded.value * 0.04 }],
  }));
  return (
    <Animated.View
      pointerEvents={dim ? "none" : "auto"}
      importantForAccessibility={dim ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={dim}
      style={[{ borderRadius: MENU.radius, boxShadow: shadow }, style]}
    >
      <View
        style={[
          styles.card,
          { borderRadius: MENU.radius, paddingVertical: MENU.pad },
          ANDROID ? { backgroundColor: colors.chrome } : null,
        ]}
      >
        {ANDROID ? null : (
          <Glass liquid interactive={false} style={[StyleSheet.absoluteFill, { borderRadius: MENU.radius }]} />
        )}
        {children}
      </View>
    </Animated.View>
  );
}

/**
 * "More" opened: its rows in a card over the menu's foot, under a head that goes back. Longer than the menu, it rises
 * over the message rather than past the screen's foot (`floor`, from the menu's top).
 */
function MoreCard({
  rows,
  title,
  menuHeight,
  floor,
  shadow,
  onBack,
  onRun,
}: {
  rows: Lit[];
  title: string;
  menuHeight: number;
  floor: number;
  shadow: string;
  onBack: () => void;
  onRun: (key: string) => void;
}) {
  const [height, setHeight] = useState(0);
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = withSpring(1, SPRING_IN);
  }, [shown]);
  const style = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (1 - shown.value) * 12 }, { scale: interpolate(shown.value, [0, 1], [0.96, 1]) }],
  }));
  // Its foot near the menu's, a little in from its side.
  const top = Math.min(Math.max(0, menuHeight - height - GAP), floor - height);
  return (
    <Animated.View
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
      style={[styles.more, { top, left: GAP, right: -GAP }, style]}
    >
      <MenuCard dim={false} shadow={shadow}>
        <MenuRow item={{ key: "less", label: title, icon: "chev" }} strong onPress={onBack} />
        <Rule />
        {rows.map((it) => (
          <MenuRow key={it.key} item={it} onPress={() => onRun(it.key)} />
        ))}
      </MenuCard>
    </Animated.View>
  );
}

/** One of the menu's rows: lit under a finger that slides onto it, pressed as the system's lists press. */
function MenuRow({
  item,
  trailing,
  strong = false,
  onPress,
  onLayout,
}: {
  item: Lit;
  trailing?: IconName;
  strong?: boolean;
  onPress: () => void;
  onLayout?: ((e: LayoutChangeEvent) => void) | undefined;
}) {
  const { colors } = useTheme();
  const key = item.key;
  const lit = useAnimatedStyle(() => ({ opacity: holdHover.value === key ? 1 : 0 }));
  const ink = item.danger ? colors.danger : colors.ink;
  return (
    <View onLayout={onLayout}>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: ANDROID ? colors.ripple : colors.rowLit }, lit]}
      />
      <RowPressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={item.label}
        style={[styles.row, { minHeight: MENU.row, paddingLeft: MENU.start, paddingRight: MENU.end, gap: MENU.apart }]}
      >
        {item.leading ? (
          <View style={[styles.center, { width: MENU.icon }]}>{item.leading}</View>
        ) : item.icon ? (
          <Icon name={item.icon} size={MENU.icon} color={ANDROID && !item.danger ? colors.muted : ink} />
        ) : null}
        <Text
          variant={ANDROID ? "label" : "body"}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[styles.grow, { color: ink }, strong ? styles.strong : null]}
        >
          {item.label}
        </Text>
        {trailing ? <Icon name={trailing} size={ANDROID ? 24 : 16} color={colors.faint} /> : null}
      </RowPressable>
    </View>
  );
}

function Rule() {
  const { colors } = useTheme();
  return (
    <View
      style={{
        height: RULE,
        marginVertical: MENU.rule,
        marginHorizontal: MENU.ruleSide,
        backgroundColor: ANDROID ? colors.line2 : colors.separator,
      }}
    />
  );
}

/** A reaction in the capsule: grows under a finger that slides onto it. */
function Reaction({
  hoverKey,
  label,
  onPress,
  onLayout,
  size = REACTIONS.size,
  apart,
  plate = false,
  children,
}: {
  hoverKey: string;
  label: string;
  onPress: () => void;
  onLayout: (e: LayoutChangeEvent) => void;
  size?: number;
  apart: number;
  plate?: boolean;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const grown = useAnimatedStyle(() => ({
    transform: [{ scale: withSpring(holdHover.value === hoverKey ? 1.25 : 1, { damping: 18, stiffness: 320 }) }],
  }));
  return (
    <Animated.View onLayout={onLayout} style={[{ marginLeft: apart }, grown]}>
      <PressScale
        to={0.88}
        haptic={false}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        contentStyle={[
          styles.center,
          { width: size, height: size, borderRadius: size / 2 },
          plate ? { backgroundColor: colors.tonal } : null,
        ]}
      >
        {children}
      </PressScale>
    </Animated.View>
  );
}

const PREVIEW_PAD = { x: 16, y: 12, lines: 4 };

const styles = StyleSheet.create({
  at: { position: "absolute" },
  unseen: { opacity: 0 },
  capsule: { flexDirection: "row", alignItems: "center" },
  emoji: { textAlign: "center" },
  center: { alignItems: "center", justifyContent: "center" },
  card: { overflow: "hidden" },
  more: { position: "absolute" },
  row: { flexDirection: "row", alignItems: "center" },
  grow: { flex: 1 },
  strong: { fontWeight: "600" },
  preview: {
    borderRadius: 18,
    paddingHorizontal: PREVIEW_PAD.x,
    paddingVertical: PREVIEW_PAD.y,
    gap: PREVIEW_PAD.lines,
  },
});
