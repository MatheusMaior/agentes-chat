import type { Ref } from "react";
import { Text as RNText, StyleSheet, TextInput, type TextInputInstance, type TextInputProps, View } from "react-native";
import { fonts, useTheme } from "./theme";

export interface SecretInputProps extends Omit<TextInputProps, "secureTextEntry" | "multiline" | "ref"> {
  value: string;
  /** It may hold several lines (a private key, a JSON credential), which a one-line field joins as it takes them. */
  lines?: boolean;
  ref?: Ref<TextInputInstance | null>;
}

const HIDDEN = {
  textContentType: "none",
  autoComplete: "off",
  autoCapitalize: "none",
  autoCorrect: false,
  spellCheck: false,
} as const;
/** More than fits any field: the row of dots is cut at its end. */
const DOTS = 200;

/**
 * A field whose value never shows. The system hides a one-line field alone (`secureTextEntry` does nothing with
 * `multiline`), so with `lines` the words are transparent, under one row of dots: one line tall, the rest scrolled.
 * Return still sends (`submitBehavior`); only a paste brings line breaks.
 */
export function SecretInput({ lines = false, value, style, ref, ...props }: SecretInputProps) {
  const { colors } = useTheme();
  if (!lines) return <TextInput ref={ref} {...HIDDEN} {...props} value={value} style={style} secureTextEntry />;
  const dots = "•".repeat(Math.min(value.length, DOTS));
  return (
    <View style={styles.box}>
      <TextInput
        ref={ref}
        {...HIDDEN}
        submitBehavior="submit"
        {...props}
        value={value}
        multiline
        // Android learns no words from this kind of field.
        keyboardType="visible-password"
        selectionColor={colors.ink}
        accessibilityValue={{ text: dots }}
        style={[style, styles.mono, styles.unseen]}
      />
      <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
        <RNText numberOfLines={1} ellipsizeMode="clip" style={[style, styles.mono, { color: colors.ink }]}>
          {dots}
        </RNText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  // The caret stands after the dots: a dot is as wide as the letter it covers.
  mono: { fontFamily: fonts.mono },
  unseen: { color: "transparent", maxHeight: 44, textAlignVertical: "top" },
});
