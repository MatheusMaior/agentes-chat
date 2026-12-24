import { type ComponentRef, forwardRef } from "react";
import { Platform, TextInput, type TextInputProps } from "react-native";
import { systemText } from "../Text";
import { useTheme } from "../theme";

/**
 * The one input of an auth screen: raised, large, 16-point text (no zoom on iOS). `paddingRight` leaves room for a
 * button inside; `minHeight` for a few lines of a `multiline` one. `code`: a code typed back, its digits spaced out in
 * tabular figures, from the left as every field's words (a centred placeholder read unlike the other fields'). On
 * Android it keeps a 1 dp border, strong on the white page. Dark fields use the same relief on both systems.
 */
export const AuthField = forwardRef<
  ComponentRef<typeof TextInput>,
  Omit<TextInputProps, "style"> & { paddingRight?: number; minHeight?: number; code?: boolean }
>(function AuthField({ paddingRight = 16, minHeight = 52, code = false, ...props }, ref) {
  const { colors, shadows, fieldEdges } = useTheme();
  const fontSize = systemText("body").fontSize ?? 17;
  const spacing = code && props.value ? Math.round(fontSize * 0.3) : 0;
  return (
    <TextInput
      ref={ref}
      placeholderTextColor={colors.faint}
      {...props}
      style={{
        minHeight,
        borderRadius: 15,
        paddingLeft: 16,
        paddingRight,
        backgroundColor: colors.raised,
        ...(Platform.OS === "android"
          ? { borderWidth: 1, borderColor: colors.outline, ...fieldEdges?.border }
          : (fieldEdges?.shadow ?? { boxShadow: `${shadows.e1}, ${shadows.top}` })),
        paddingVertical: 12,
        // A box of a few lines starts its words at the top, as a text area does (Android centred them).
        textAlignVertical: props.multiline ? "top" : undefined,
        fontSize,
        color: colors.ink,
        letterSpacing: spacing || undefined,
        fontWeight: spacing ? "600" : undefined,
        // An empty list, never undefined: iOS closes the app when a variant it had is taken away.
        fontVariant: spacing ? ["tabular-nums"] : [],
      }}
    />
  );
});
