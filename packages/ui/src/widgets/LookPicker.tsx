import { type CSSProperties, type KeyboardEvent, useRef } from "react";
import { Field, useFieldControl } from "../components/Field";
import { Segmented } from "../components/Segmented";
import { Tip } from "../components/Tip";
import { useDarkTheme } from "../hooks/useDarkTheme";
import {
  groundTones,
  readingLayoutOf,
  WIDGET_GROUNDS,
  WIDGET_TEXTURES,
  WIDGET_VOICES,
  type WidgetGround,
  type WidgetLook,
  type WidgetLookWords,
  type WidgetReadingLayout,
  type WidgetTexture,
  type WidgetVoice,
  withGround,
  withReadingLayout,
} from "./look";
import { type WidgetColor, widgetTones } from "./tiles";

type Choice = WidgetGround | "standard";
const CHOICES: readonly Choice[] = ["standard", ...WIDGET_GROUNDS];

/**
 * A widget's look, picked (ADR 0324 §1): Standard or one of the grounds, each a small card in its colours with its
 * accent in the corner (Standard's is the agent's tone, as its charts are), then its type and its texture. The type
 * and the texture belong to a ground: on Standard they aren't offered.
 */
export function WidgetLookPicker({
  look,
  color,
  onChange,
  words,
  hint,
  layouts = [],
  disabled = false,
}: {
  look: WidgetLook | null;
  layouts?: readonly WidgetReadingLayout[];
  /** The widget's agent's tone, Standard's accent. */
  color: WidgetColor;
  onChange: (look: WidgetLook | null) => void;
  words: WidgetLookWords;
  hint?: { name: string; text: string };
  disabled?: boolean;
}) {
  const pick = (choice: Choice) => onChange(withGround(look, choice));
  return (
    <div className="wlp">
      <Field label={words.ground} group {...(hint ? { hint } : {})}>
        <Grounds current={look?.ground ?? "standard"} color={color} words={words} disabled={disabled} onPick={pick} />
      </Field>
      {layouts.length > 0 && (
        <Field label={words.layout} group>
          <Segmented<WidgetReadingLayout>
            label={words.layout}
            size="sm"
            block
            disabled={disabled}
            value={readingLayoutOf(look, layouts)}
            onValueChange={(layout) => onChange(withReadingLayout(look, layout))}
            options={layouts.map((value) => ({ value, label: words.layouts[value] }))}
          />
        </Field>
      )}
      {look && (
        <Field label={words.voice} group>
          <Segmented<WidgetVoice>
            label={words.voice}
            size="sm"
            block
            disabled={disabled}
            value={look.voice}
            onValueChange={(voice) => onChange({ ...look, voice })}
            options={WIDGET_VOICES.map((v) => ({
              value: v,
              label: (
                <span className="wlp__voice" data-voice={v}>
                  {words.voices[v]}
                </span>
              ),
            }))}
          />
        </Field>
      )}
      {look && (
        <Field label={words.texture} group>
          <Segmented<WidgetTexture>
            label={words.texture}
            size="sm"
            block
            disabled={disabled}
            value={look.texture}
            onValueChange={(texture) => onChange({ ...look, texture })}
            options={WIDGET_TEXTURES.map((v) => ({ value: v, label: words.textures[v] }))}
          />
        </Field>
      )}
    </div>
  );
}

/** The grounds as one radio group: arrows move and choose, as a segmented control's do. */
function Grounds({
  current,
  color,
  words,
  disabled,
  onPick,
}: {
  current: Choice;
  color: WidgetColor;
  words: WidgetLookWords;
  disabled: boolean;
  onPick: (choice: Choice) => void;
}) {
  const dark = useDarkTheme();
  const field = useFieldControl({});
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(0, CHOICES.indexOf(current));
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
    const back = e.key === "ArrowLeft" || e.key === "ArrowUp";
    if ((!forward && !back) || disabled) return;
    e.preventDefault();
    const next = (at + (forward ? 1 : -1) + CHOICES.length) % CHOICES.length;
    const choice = CHOICES[next];
    if (!choice) return;
    onPick(choice);
    refs.current[next]?.focus();
  };
  const accent = widgetTones(color, dark).stroke;
  return (
    <div
      role="radiogroup"
      className="wlp__grounds"
      {...(field.labelledBy ? { "aria-labelledby": field.labelledBy } : { "aria-label": words.ground })}
      aria-disabled={disabled || undefined}
      onKeyDown={move}
    >
      {CHOICES.map((choice, i) => {
        const tones = choice === "standard" ? null : groundTones(choice, dark);
        const name = choice === "standard" ? words.standard : words.grounds[choice];
        return (
          <Tip key={choice} button look="ac-msg__tip" tip={name}>
            {/* biome-ignore lint/a11y/useSemanticElements: a roving-focus radio group of swatches (arrow keys) */}
            <button
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={choice === current}
              aria-label={name}
              tabIndex={i === at ? 0 : -1}
              className="wlp__ground"
              data-standard={choice === "standard" || undefined}
              disabled={disabled}
              style={
                {
                  ...(tones ? { "--wlp-ground": tones.ground, "--wlp-ring": tones.ring } : null),
                  "--wlp-accent": tones?.accent ?? accent,
                } as CSSProperties
              }
              onClick={() => choice !== current && onPick(choice)}
            />
          </Tip>
        );
      })}
    </div>
  );
}
