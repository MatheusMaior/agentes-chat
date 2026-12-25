import { memo, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { findNodeHandle, Platform, StyleSheet, TextInput, type TextInputInstance, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { focusField, Glass, Icon, PressScale, useTheme } from "@/ui";
import { liftedSurface } from "@/ui/field-surface";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { fieldText } from "@/ui/Text";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { openNew } from "../shared/tabHeader";
import { AlongFace } from "../work-along/WorkAlong";
import { BAR, endMark } from "./bar";
import { type BarControl, useBarState } from "./control";
import type { BarMotion } from "./use-bar-motion";

const ANDROID = Platform.OS === "android";
/** The "+", as far from the field's end as from its top. */
const PLUS = 36;
const PLUS_ROOM = (BAR.field - PLUS) / 2;
const MAGNIFIER = 20;
/** From the field's start to its magnifier, and past it to the words. */
const MARK_X = SPACE[4];
const WORDS_X = MARK_X + MAGNIFIER + SPACE[2];

/**
 * The search's field at the tabs' foot, always there, over whatever place is in front: a tap opens the search where the
 * thumb already is. On the iPhone it is the system's Liquid Glass (iOS 26), the list passing behind it; elsewhere the
 * app's lifted fill. At its end, who is at work, then "+": the root's own (a file in the Drive, an agent in Agents) or
 * the app's "New". While the search is open the "+" is a × (`endMark`).
 */
export const BarField = memo(function BarField({
  control,
  motion,
  glass,
}: {
  control: BarControl;
  motion: BarMotion;
  glass: boolean;
}) {
  const { t } = useTranslation();
  const { colors, scheme, fieldEdges } = useTheme();
  const searching = useBarState(control, (s) => s.searching);
  const words = useBarState(control, (s) => s.words);
  const input = useRef<TextInputInstance>(null);
  const { rides, fieldTag } = motion;
  useEffect(() => {
    fieldTag.set(findNodeHandle(input.current) ?? -1);
    return control.field.hand({
      focus: () => focusField(input.current),
      blur: () => input.current?.blur(),
      focused: () => input.current?.isFocused() ?? false,
    });
  }, [control, fieldTag]);
  const hint = t("mobile.tabs.search");
  return (
    <Glass
      liquid={glass}
      solid={!glass}
      style={[styles.field, glass ? styles.clear : liftedSurface(colors, fieldEdges)]}
    >
      <TextInput
        ref={input}
        value={words}
        onChangeText={control.type}
        onFocus={() => {
          rides.set(true);
          control.open();
        }}
        onSubmitEditing={control.submit}
        accessibilityLabel={hint}
        placeholder={hint}
        placeholderTextColor={colors.muted}
        keyboardAppearance={scheme}
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        style={[styles.words, { color: colors.ink }]}
      />
      <View style={styles.magnifier}>
        <Icon name="search" size={MAGNIFIER} color={colors.ink} weight="medium" />
      </View>
      {searching ? null : <AlongFace />}
      <Plus control={control} motion={motion} searching={searching} words={words} />
    </Glass>
  );
});

/** "New", in the ink, and in the search a quiet × (`endMark`): one mark that turns from one to the other. */
function Plus({
  control,
  motion,
  searching,
  words,
}: {
  control: BarControl;
  motion: BarMotion;
  searching: boolean;
  words: string;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const own = useBarState(control, (s) => s.create);
  const typing = useKeyboardState((s) => s.isVisible);
  const does = endMark(searching, typing, words);
  const off = does === "new" && own?.disabled === true;
  const press = () => {
    if (does === "new") control.create(openNew);
    else if (does === "close") control.close();
    else {
      control.type("");
      control.field.get()?.focus();
    }
  };
  const label =
    does === "new"
      ? (own?.label ?? t("mobile.new.title"))
      : t(does === "clear" ? "mobile.a11y.clearSearch" : "mobile.common.close");
  const { search } = motion;
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: `${45 * search.get()}deg` }] }));
  const strong = useAnimatedStyle(() => ({ opacity: 1 - search.get() }));
  const quiet = useAnimatedStyle(() => ({ opacity: search.get() }));
  return (
    <PressScale
      to={0.92}
      disabled={off}
      onPress={press}
      hitSlop={PLUS_REACH}
      accessibilityRole="button"
      accessibilityState={{ disabled: off }}
      accessibilityLabel={label}
      ripple={{ borderless: true, radius: TOUCH / 2 }}
      style={[styles.plus, off ? styles.off : null]}
    >
      <Animated.View style={[styles.mark, { backgroundColor: colors.ink }, strong]} />
      <Animated.View style={[styles.mark, { backgroundColor: colors.tonal }, quiet]} />
      <Animated.View style={[styles.mark, turn]}>
        <Animated.View style={[styles.mark, strong]}>
          <Icon name="plus" size={22} color={colors.bg} weight="semibold" />
        </Animated.View>
        <Animated.View style={[styles.mark, quiet]}>
          <Icon name="plus" size={22} color={colors.ink} weight="semibold" />
        </Animated.View>
      </Animated.View>
    </PressScale>
  );
}

/** Past the "+" to the field's edges and a little over them: a finger's whole target. */
const PLUS_REACH = { top: PLUS_ROOM, bottom: PLUS_ROOM, left: SPACE[1], right: PLUS_ROOM };

const styles = StyleSheet.create({
  field: {
    height: BAR.field,
    borderRadius: BAR.field / 2,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
    paddingEnd: PLUS_ROOM,
  },
  // Not clipped to its box: the shadow the system draws around its glass is what lifts it.
  clear: { overflow: "visible" },
  // The words' own box is the whole field from its start, so a tap on the magnifier puts the cursor in it too.
  words: {
    ...fieldText("body"),
    flex: 1,
    height: BAR.field,
    paddingStart: WORDS_X,
    paddingVertical: 0,
    ...(ANDROID ? { textAlignVertical: "center" as const, includeFontPadding: false } : null),
  },
  magnifier: { position: "absolute", left: MARK_X, top: (BAR.field - MAGNIFIER) / 2, pointerEvents: "none" },
  plus: { width: PLUS, height: PLUS, borderRadius: PLUS / 2 },
  off: { opacity: 0.4 },
  mark: { ...StyleSheet.absoluteFill, borderRadius: PLUS / 2, alignItems: "center", justifyContent: "center" },
});
