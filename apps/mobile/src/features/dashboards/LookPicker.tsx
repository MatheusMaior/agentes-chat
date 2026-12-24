import { widgetLookWords } from "@agenteschat/client";
import {
  groundTones,
  readingLayoutOf,
  WIDGET_TEXTURES,
  WIDGET_VOICES,
  type WidgetLook,
  type WidgetReadingLayout,
  type WidgetTexture,
  type WidgetVoice,
  withGround,
  withReadingLayout,
} from "@agenteschat/ui/widgets/look";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { GroupedField, GroupedList, PressScale, Segmented, useTheme } from "@/ui";
import { type LookChoice, lookChoices, voiceNameInFullInk, type WidgetTone, widgetTones } from "./logic";
import { voiceFace } from "./WidgetLook";

/** The grounds on a phone's row: six to a line, Standard first. */
const COLUMNS = 6;
/** Between two swatches, each way. */
const SWATCH_GAP = 8;
/** The chosen one's ring: this far out, this thick. */
const RING_OUT = 4;
const RING_W = 2;

/** The swatch's corners: the agent's shape, three round ones and the cut one. */
const SWATCH_ROUND = 14;
const SWATCH_CUT = 4;

/**
 * A widget's look on the phone (ADR 0324 §1), for whoever edits it, as the web's picker: Standard or one of the
 * grounds, each a small card in its colors with its accent in the corner (Standard's is the agent's tone, as its charts
 * are), then its type and its texture, which belong to a ground (on Standard they aren't offered). Choices show
 * at once on the preview above. What a look does on a board is behind the ⓘ.
 */
export function LookPicker({
  look,
  color,
  layouts = [],
  disabled = false,
  onChange,
}: {
  look: WidgetLook | null;
  layouts?: readonly WidgetReadingLayout[];
  /** The widget's agent's tone: Standard's accent. */
  color: WidgetTone;
  disabled?: boolean;
  onChange: (look: WidgetLook | null) => void;
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const words = useMemo(() => widgetLookWords(t), [t]);
  const label = t("widgets.look.label");
  const current: LookChoice = look?.ground ?? "standard";
  const pick = (choice: LookChoice) => onChange(withGround(look, choice));
  return (
    <GroupedList>
      <GroupedField
        label={words.ground}
        stacked
        hint={{ name: t("common.about", { label }), text: t("widgets.look.hint") }}
      >
        <Grounds current={current} color={color} words={words} disabled={disabled} onPick={pick} />
      </GroupedField>
      {layouts.length > 0 ? (
        <GroupedField label={words.layout} stacked>
          <Segmented
            wide
            value={readingLayoutOf(look, layouts)}
            onChange={(layout) => onChange(withReadingLayout(look, layout as WidgetReadingLayout))}
            items={layouts.map((key) => ({ key, label: words.layouts[key], disabled }))}
          />
        </GroupedField>
      ) : null}
      {look ? (
        <GroupedField label={words.voice} stacked>
          <Segmented
            wide
            value={look.voice}
            onChange={(voice) => onChange({ ...look, voice: voice as WidgetVoice })}
            items={WIDGET_VOICES.map((v) => ({
              key: v,
              // Each type's name in its own type, the dots one in full ink while it isn't taken.
              label: (
                <RNText style={[voiceFace(v), voiceNameInFullInk(v, look.voice, disabled) ? { color: c.ink } : null]}>
                  {words.voices[v]}
                </RNText>
              ),
              accessibilityLabel: words.voices[v],
              disabled,
            }))}
          />
        </GroupedField>
      ) : null}
      {look ? (
        <GroupedField label={words.texture} stacked>
          <Segmented
            wide
            value={look.texture}
            onChange={(texture) => onChange({ ...look, texture: texture as WidgetTexture })}
            items={WIDGET_TEXTURES.map((x) => ({ key: x, label: words.textures[x], disabled }))}
          />
        </GroupedField>
      ) : null}
    </GroupedList>
  );
}

/**
 * The grounds as one choice: small cards in the agent's shape (three round corners and the cut one), each in its
 * ground with its edge and its accent in the corner; the chosen one ringed in ink, a gap of the row's own color between.
 */
function Grounds({
  current,
  color,
  words,
  disabled,
  onPick,
}: {
  current: LookChoice;
  color: WidgetTone;
  words: ReturnType<typeof widgetLookWords>;
  disabled: boolean;
  onPick: (choice: LookChoice) => void;
}) {
  const { colors: c, scheme } = useTheme();
  const dark = scheme === "dark";
  const accent = widgetTones(color, dark).stroke;
  const rows = useMemo(() => lookChoices(COLUMNS), []);
  return (
    <View style={styles.grounds} accessibilityRole="radiogroup" accessibilityLabel={words.ground}>
      {rows.map((row, r) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the swatches' rows, in order
        <View key={r} style={styles.row}>
          {row.map((choice, i) => {
            if (!choice)
              // biome-ignore lint/suspicious/noArrayIndexKey: an empty place at a row's end keeps the columns
              return <View key={`pad${i}`} style={styles.slot} />;
            const tones = choice === "standard" ? null : groundTones(choice, dark);
            const name = choice === "standard" ? words.standard : words.grounds[choice];
            const chosen = choice === current;
            return (
              <View key={choice} style={styles.slot}>
                <PressScale
                  onPress={() => onPick(choice)}
                  disabled={disabled}
                  accessibilityRole="radio"
                  accessibilityLabel={name}
                  accessibilityState={{ checked: chosen, disabled }}
                  style={[
                    styles.swatch,
                    {
                      backgroundColor: tones ? tones.ground : c.surfaceRaised,
                      borderColor: tones ? tones.ring : c.lineStrong,
                    },
                  ]}
                >
                  <View style={[styles.accent, { backgroundColor: tones ? tones.accent : accent }]} />
                </PressScale>
                {chosen ? <View pointerEvents="none" style={[styles.ring, { borderColor: c.ink }]} /> : null}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grounds: {
    gap: SWATCH_GAP,
    paddingVertical: 8,
  },
  row: { flexDirection: "row", gap: SWATCH_GAP },
  slot: { flex: 1, aspectRatio: 1 },
  // The agent's shape: three corners 30% of its side, the cut one small (the card's).
  swatch: {
    flex: 1,
    borderTopLeftRadius: SWATCH_ROUND,
    borderTopRightRadius: SWATCH_ROUND,
    borderBottomRightRadius: SWATCH_ROUND,
    borderBottomLeftRadius: SWATCH_CUT,
    borderWidth: 1,
    overflow: "hidden",
  },
  // Its accent in the corner, as the web's: 28% of its side, 18% in from the corner.
  accent: { position: "absolute", right: "18%", bottom: "18%", width: "28%", aspectRatio: 1, borderRadius: 2 },
  ring: {
    position: "absolute",
    top: -RING_OUT,
    left: -RING_OUT,
    right: -RING_OUT,
    bottom: -RING_OUT,
    borderWidth: RING_W,
    borderTopLeftRadius: SWATCH_ROUND + RING_OUT,
    borderTopRightRadius: SWATCH_ROUND + RING_OUT,
    borderBottomRightRadius: SWATCH_ROUND + RING_OUT,
    borderBottomLeftRadius: SWATCH_CUT + RING_OUT,
  },
});
