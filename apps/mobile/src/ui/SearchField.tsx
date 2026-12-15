import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Keyboard,
  Platform,
  Pressable,
  Text as RNText,
  TextInput,
  type TextInputInstance,
  type TextInputProps,
  View,
} from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { FadeInRight, FadeOutRight, LinearTransition } from "react-native-reanimated";
import { searchBarSurface } from "./field-surface";
import { Icon, type IconName } from "./Icon";
import { controlRadius } from "./radius";
import { TOUCH } from "./rhythm";
import { rippleOf } from "./ripple";
import { searchCancelVisible } from "./searchMode";
import { systemText } from "./Text";
import { motion, useTheme } from "./theme";
import { CHROME_MAX_SCALE } from "./type-scale";

/**
 * "Cancelar" comes in from the right as the field gives it room (the field's width moves on screen: ease-in-out) and
 * leaves faster than it came. Built once: a builder made in render is a new animation on every render.
 */
const FIELD_MOVE = LinearTransition.duration(motion.panel).easing(motion.easeInOut);
const CANCEL_IN = FadeInRight.duration(motion.panel).easing(motion.easeOut);
const CANCEL_OUT = FadeOutRight.duration(motion.base).easing(motion.easeOut);

const ANDROID = Platform.OS === "android";
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Android Back can hide the keyboard without blurring the field. In that case TextInput.focus() does nothing. */
export function focusSearchField(field: TextInputInstance | null) {
  if (ANDROID && field?.isFocused() && !Keyboard.isVisible()) KeyboardController.setFocusTo("current");
  else field?.focus();
}

/**
 * Android's field is Material 3's search bar (SearchBarTokens): 56 tall with the kit's corners, its 24dp icons 16 from its
 * ends, the words 16 after the leading icon in BodyLarge (16/24, 0.5 of tracking). The icon buttons in it (back and
 * clear) are 24dp glyphs whose target grows to Material's 48 (12 each way), with a 40dp ripple. Its fill is the tonal
 * step (`tonal`): Material's container-high, one step off whatever it sits on, a page, the grouped gray or a sheet (the
 * bars' own tone is the grouped gray's and the sheets', and the bar vanished there).
 */
export const SEARCH_BAR = { height: 56, side: 16, gap: 16, icon: 24, slop: 12, ripple: 20 } as const;

export const SEARCH_RADIUS = controlRadius(ANDROID ? SEARCH_BAR.height : TOUCH);

export interface SearchFieldProps extends Omit<TextInputProps, "style"> {
  value: string;
  onChangeText: (text: string) => void;
  ref?: Ref<TextInputInstance | null>;
  /**
   * Turns on the "Cancelar" button to the right of the field (like iOS's search bar): tapping it clears the
   * words, drops the keyboard and calls this (the screen goes back to its list). On Android the back arrow that
   * takes the magnifier's place does the same.
   */
  onCancel?: () => void;
  /** Forces the cancel button on or off; by default it shows while the field is focused or has words. */
  showCancel?: boolean;
  /**
   * On the grouped gray, the field is white with a hairline (the system's search over grouped lists): the default
   * gray fill would sink into the gray around it. On Android it is white with no line.
   */
  raised?: boolean;
  /** The address field in a new message. iOS shows "To:" in place of the magnifier. */
  recipientLabel?: string;
  /**
   * Android: the bar's row with no container of its own, for a screen that draws the bar's shape around it (the search
   * tab's, which grows into its search view).
   */
  bare?: boolean;
}

/**
 * The search box: sunken, a magnifier, a clear button when there is text, and "Cancelar" with `onCancel`. On Android,
 * Material's search bar (`SEARCH_BAR`): no "Cancelar", the magnifier turns into a back arrow while the search is on
 * (`searchCancelVisible`), which clears it, and a tap anywhere on the bar puts the cursor in it.
 */
export function SearchField({
  value,
  onChangeText,
  placeholder,
  ref,
  onCancel,
  showCancel,
  raised = false,
  recipientLabel,
  bare = false,
  onFocus,
  onBlur,
  ...rest
}: SearchFieldProps) {
  const { colors, reducedMotion, fieldEdges } = useTheme();
  const { t } = useTranslation();
  const input = useRef<TextInputInstance | null>(null);
  useImperativeHandle(ref, () => input.current as TextInputInstance, []);
  const [focused, setFocused] = useState(false);
  const hint = placeholder ?? t("mobile.search.placeholder");
  const cancelShown = Boolean(onCancel) && searchCancelVisible({ focused, value, showCancel });
  const focus = () => focusSearchField(input.current);
  const clear = () => {
    onChangeText("");
    focus();
  };
  const cancel = () => {
    onChangeText("");
    input.current?.blur();
    Keyboard.dismiss();
    setFocused(false);
    onCancel?.();
  };
  const field = (
    <TextInput
      accessibilityLabel={hint}
      {...rest}
      ref={input}
      value={value}
      onChangeText={onChangeText}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      placeholder={hint}
      placeholderTextColor={ANDROID ? colors.muted : colors.faint}
      returnKeyType="search"
      autoCorrect={false}
      style={
        ANDROID
          ? {
              flex: 1,
              fontSize: systemText("body").fontSize,
              letterSpacing: 0.5,
              color: colors.ink,
              paddingVertical: 8,
              paddingHorizontal: 0,
            }
          : { flex: 1, fontSize: systemText("body").fontSize, color: colors.ink, paddingVertical: 8 }
      }
    />
  );
  if (ANDROID) {
    const back = searchCancelVisible({ focused, value, showCancel });
    return (
      <Pressable
        // The whole bar is the field: a tap on its icon or its ends puts the cursor in it too.
        onPress={focus}
        accessible={false}
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            gap: SEARCH_BAR.gap,
            minHeight: SEARCH_BAR.height,
            paddingHorizontal: SEARCH_BAR.side,
          },
          bare
            ? null
            : { borderRadius: SEARCH_RADIUS, ...searchBarSurface(colors, fieldEdges, raised ? "raised" : "bar") },
        ]}
      >
        {/* The leading icon in ink (Material's on-surface), the trailing one muted (on-surface variant). */}
        {back ? (
          <BarButton icon="back" label={t("mobile.common.cancel")} color={colors.ink} onPress={cancel} />
        ) : (
          <Icon name="search" size={SEARCH_BAR.icon} color={colors.ink} />
        )}
        {field}
        {value ? (
          <BarButton icon="x" label={t("mobile.a11y.clearSearch")} color={colors.muted} onPress={clear} />
        ) : null}
      </Pressable>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <AnimatedPressable
        accessible={false}
        onPress={focus}
        layout={reducedMotion ? undefined : FIELD_MOVE}
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: TOUCH,
          paddingHorizontal: 12,
          borderRadius: SEARCH_RADIUS,
          // The system's fill (a gray at 10%) on white; white with a hairline on the grouped gray.
          backgroundColor: raised ? colors.raised : colors.plate,
          ...(fieldEdges?.shadow ?? (raised ? { boxShadow: `0px 0px 0px 0.5px ${colors.line2}` } : null)),
        }}
      >
        {recipientLabel ? (
          <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[systemText("body"), { color: colors.muted }]}>
            {recipientLabel}
          </RNText>
        ) : (
          <Icon name="search" size={18} color={colors.faint} />
        )}
        {field}
        {value ? (
          <Pressable
            onPress={clear}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.a11y.clearSearch")}
            style={({ pressed }) => ({
              width: TOUCH,
              minHeight: TOUCH,
              marginRight: -12,
              marginLeft: -8,
              alignItems: "center",
              justifyContent: "center",
              opacity: pressed ? 0.4 : 1,
            })}
          >
            <Icon name="x" size={16} color={colors.faint} />
          </Pressable>
        ) : null}
      </AnimatedPressable>
      {cancelShown ? (
        <Animated.View
          entering={reducedMotion ? undefined : CANCEL_IN}
          exiting={reducedMotion ? undefined : CANCEL_OUT}
        >
          <Pressable
            onPress={cancel}
            accessibilityRole="button"
            hitSlop={8}
            style={({ pressed }) => ({ paddingLeft: 12, paddingVertical: 8, opacity: pressed ? 0.4 : 1 })}
          >
            <RNText
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              style={[systemText("body"), { color: colors.ink }]}
            >
              {t("mobile.common.cancel")}
            </RNText>
          </Pressable>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** One of the Android bar's icon buttons: a 24dp glyph, a 48 target, the ripple's 40 circle around it. */
function BarButton({
  icon,
  label,
  color,
  onPress,
}: {
  icon: IconName;
  label: string;
  color: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={SEARCH_BAR.slop}
      android_ripple={rippleOf(colors.ripple, { borderless: true, radius: SEARCH_BAR.ripple })}
    >
      <Icon name={icon} size={SEARCH_BAR.icon} color={color} />
    </Pressable>
  );
}
