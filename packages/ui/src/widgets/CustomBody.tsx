import { type CSSProperties, type ReactNode, useEffect, useId, useState } from "react";
import { Checkbox } from "../components/Checkbox";
import { useDarkTheme } from "../hooks/useDarkTheme";
import { Icon, type IconName } from "../icons/Icon";
import { DitherLine } from "./ChartPieces";
import {
  type CustomAction,
  type CustomButton,
  type CustomPart,
  type CustomPress,
  type CustomValue,
  type CustomWidgetSpec,
  type CustomWords,
  checksOf,
  clockOf,
  countdownDelay,
  customActionKind,
  fillText,
  initialsOf,
  namesOf,
  numberOf,
  primaryIndex,
  textOf,
} from "./custom";
import { Figure, ScoreDigits } from "./Figure";
import { formatWidgetNumber, isMarkUnit, useCountUp, widgetDigits } from "./format";
import type { WidgetSpec } from "./spec";
import { ditherTile, goalFill, type WidgetColor, widgetTones } from "./tiles";

/** What a custom widget's buttons and ticks do (ADR 0324 §5): the app's to carry out. */
export interface CustomHandlers {
  /** A change (a button's `set`, `add` or `pick`, a checklist's tick): the app sends it. Without it, they wait. */
  press?: (press: CustomPress) => void;
  /**
   * A button that opens an address, a place in the app or an agent's conversation, an `ask`'s words already filled
   * from the widget's data. Without it, it waits.
   */
  go?: (action: CustomAction, button: CustomButton) => void;
  /** Whether this person can carry it out here (the agent is one they talk to, the channel one they see): else no button. */
  can?: (action: CustomAction) => boolean;
  /** The face of the agent a button asks or opens, drawn in place of its icon: null for any other button. */
  face?: (action: CustomAction) => ReactNode;
  /** A change on its way: the buttons and ticks wait for it. */
  pending?: boolean;
}

const ACTION_ICONS: Record<ReturnType<typeof customActionKind>, IconName | null> = {
  open: "external",
  go: "arrowRight",
  ask: "message",
  change: null,
};

/**
 * A custom widget (ADR 0324 §4): its parts top to bottom, then its buttons. On a card (`apart`) the card draws its
 * buttons under its body (`CustomButtons`) and its tape along its own foot, so a cut never hides them. Its large
 * numbers and words speak in the widget's voice (the card's `data-voice`); its charts take `color` as every kind's do.
 */
export function CustomBody({
  spec,
  color,
  locale,
  words,
  handlers,
  apart = false,
  score = false,
}: {
  spec: CustomWidgetSpec;
  color: WidgetColor;
  locale: string;
  words?: CustomWords | undefined;
  handlers?: CustomHandlers | undefined;
  apart?: boolean;
  score?: boolean;
}) {
  return (
    <div className="wc">
      {spec.parts.map((part, i) =>
        apart && part.type === "tape" ? null : (
          <Part
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts, in order
            key={i}
            score={score}
            part={part}
            data={spec.data}
            color={color}
            locale={locale}
            words={words}
            handlers={handlers}
          />
        ),
      )}
      {!apart && <CustomButtons spec={spec} locale={locale} handlers={handlers} />}
    </div>
  );
}

/** Whether a custom widget draws a striped tape along its foot. */
export const hasTape = (spec: WidgetSpec | null): boolean =>
  spec?.kind === "custom" && spec.parts.some((part) => part.type === "tape");

/**
 * A custom widget's buttons (ADR 0324 §5), the main one filled. One this person can't carry out here isn't drawn, as
 * Ask isn't for who can't talk to its agent; without handlers (a preview) they show and wait, and a change waits for
 * the one on its way.
 */
export function CustomButtons({
  spec,
  locale,
  handlers,
}: {
  spec: CustomWidgetSpec;
  locale: string;
  handlers?: CustomHandlers | undefined;
}) {
  const format = (n: number) => formatWidgetNumber(n, locale);
  const primary = primaryIndex(spec.buttons ?? []);
  const shown = (spec.buttons ?? [])
    .map((button, index) => ({ button, index }))
    .filter(({ button }) => handlers?.can?.(button.action) !== false);
  if (shown.length === 0) return null;
  return (
    <div className="wc-acts">
      {shown.map(({ button, index }) => {
        const kind = customActionKind(button.action);
        const icon = "pick" in button.action ? "shuffle" : ACTION_ICONS[kind];
        const does = kind === "change" ? handlers?.press : handlers?.go;
        const face = kind === "change" ? null : handlers?.face?.(button.action);
        return (
          <button
            key={index}
            type="button"
            className="wc-btn"
            data-primary={index === primary || undefined}
            disabled={!does || (kind === "change" && handlers?.pending)}
            onClick={(e) => {
              e.stopPropagation();
              if (kind === "change") handlers?.press?.({ button: index });
              else handlers?.go?.(filledAction(button.action, spec.data, format), button);
            }}
          >
            {face ? (
              <span className="wc-btn__face" aria-hidden="true">
                {face}
              </span>
            ) : (
              icon && <Icon name={icon} size={16} />
            )}
            <span>{fillText(button.label, spec.data, format)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** An `ask`'s words with the widget's data in them ("{left} left": "3 left"), as the button shows them. */
function filledAction(
  action: CustomAction,
  data: Record<string, CustomValue> | undefined,
  format: (n: number) => string,
): CustomAction {
  return "ask" in action ? { ...action, text: fillText(action.text, data, format) } : action;
}

function Part({
  score,
  part,
  data,
  color,
  locale,
  words,
  handlers,
}: {
  score: boolean;
  part: CustomPart;
  data: Record<string, CustomValue> | undefined;
  color: WidgetColor;
  locale: string;
  words: CustomWords | undefined;
  handlers: CustomHandlers | undefined;
}) {
  const format = (n: number) => formatWidgetNumber(n, locale);
  switch (part.type) {
    case "number": {
      const n = numberOf(part, data);
      return n === null ? null : (
        <CustomNumber score={score} value={n} prefix={part.prefix} unit={part.unit} locale={locale} />
      );
    }
    case "word": {
      const text = textOf(part, data);
      return text ? <p className="wc-word">{fillText(text, data, format)}</p> : null;
    }
    case "caption":
      return <p className="wc-cap">{fillText(part.text, data, format)}</p>;
    case "countdown": {
      const to = textOf(part, data);
      return to ? <Countdown to={to} done={part.done} words={words} /> : null;
    }
    case "progress": {
      const n = numberOf(part, data) ?? 0;
      const max = part.max && part.max > 0 ? part.max : 100;
      const pct = Math.max(0, Math.min(100, (n / max) * 100));
      const fill = goalFill(pct);
      return (
        <div
          className="wk-goal__track wc-prog"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={n}
        >
          <div className="wk-goal__fill" style={fill.style} data-part={fill.part || undefined} />
        </div>
      );
    }
    case "bars":
      return <CustomBars values={part.values} labels={part.labels} locale={locale} />;
    case "line":
      return part.values.length > 1 ? (
        <DitherLine className="wc-line" values={part.values} color={color} height={56} dot />
      ) : null;
    case "dots":
      return <CustomDots values={part.values} columns={part.columns} color={color} />;
    case "list":
      return (
        <ul className="wk-list">
          {part.rows.map((row, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows, in order
            <li key={i}>
              <Icon name={row.tone === "warn" ? "alert" : row.tone === "ok" ? "check" : "document"} size={16} />
              <span className="wk-list__t">{row.text}</span>
              {row.meta && (
                <span className="wk-list__s" data-tone={row.tone}>
                  {row.meta}
                </span>
              )}
            </li>
          ))}
        </ul>
      );
    case "checklist":
      return <Checklist listKey={part.key} data={data} words={words} handlers={handlers} />;
    case "people": {
      const names = namesOf(part, data);
      if (names.length === 0 && !part.caption) return null;
      return (
        <div className="wc-people">
          {names.length > 0 && (
            <span className="wc-faces">
              {names.slice(0, 5).map((name, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the names, in order
                <span key={i} className="wc-face" aria-hidden="true">
                  {initialsOf(name)}
                </span>
              ))}
              <span className="ac-visually-hidden">{names.join(", ")}</span>
            </span>
          )}
          {part.caption && <span className="wc-cap">{fillText(part.caption, data, format)}</span>}
        </div>
      );
    }
    case "stars": {
      const n = numberOf(part, data) ?? 0;
      const value = Math.max(0, Math.min(5, Math.round(n)));
      return (
        <div className="wc-stars" role="img" aria-label={words?.stars(formatWidgetNumber(value, locale))}>
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} data-on={i < value || undefined}>
              <Icon name="star" size={20} />
            </span>
          ))}
        </div>
      );
    }
    case "tape":
      return <span className="wc-tape" aria-hidden="true" />;
  }
}

/** A number part: its prefix and unit beside it, as a number widget writes them, counting up when it changes. */
function CustomNumber({
  score,
  value,
  prefix,
  unit,
  locale,
}: {
  score: boolean;
  value: number;
  prefix?: string | undefined;
  unit?: string | undefined;
  locale: string;
}) {
  const shown = useCountUp(value);
  const digits = widgetDigits(value);
  const chars = formatWidgetNumber(value, locale, digits).length;
  const before = prefix ? prefix.length * 10 + 6 : 0;
  const fit = { "--wk-fit": `calc((100cqi - ${before}px) / ${chars * 0.56})` } as CSSProperties;
  return (
    <div className="wk-num wc-num" data-value={value} style={fit}>
      {prefix && <small className={isMarkUnit(prefix) ? "wk-num__pre wk-num__mark" : "wk-num__pre"}>{prefix}</small>}
      {score && !prefix && !unit ? (
        <ScoreDigits text={formatWidgetNumber(value, locale, digits)} />
      ) : (
        <span>
          <Figure text={formatWidgetNumber(shown, locale, digits)} />
        </span>
      )}
      {unit && <small className={isMarkUnit(unit) ? "wk-num__suf wk-num__mark" : "wk-num__suf"}>{unit}</small>}
    </div>
  );
}

/** The labels stay in the same row beneath the clock when days give way to hours. */
function Countdown({ to, done, words }: { to: string; done?: string | undefined; words: CustomWords | undefined }) {
  const at = Date.parse(to);
  const [now, setNow] = useState(() => Date.now());
  const left = Number.isNaN(at) ? 0 : at - now;
  useEffect(() => {
    const delay = Number.isNaN(at) ? null : countdownDelay(left);
    if (delay === null) return;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [at, left]);
  const clock = clockOf(left, words);
  const text = clock?.label ?? done ?? words?.leftDone;
  if (!text) return null;
  return (
    <p className="wc-count" data-clock={clock ? "" : undefined}>
      <time dateTime={Number.isNaN(at) ? undefined : new Date(at).toISOString()}>
        {clock ? (
          <>
            <span className="ac-visually-hidden">{text}</span>
            <span
              className="wc-clock"
              aria-hidden="true"
              dir="ltr"
              style={{ "--wc-chars": clock.chars } as CSSProperties}
            >
              {clock.groups.map(({ key, digits, unit }) => (
                <span className="wc-group" key={key}>
                  <span className="wc-digits">{digits}</span>
                  {unit && <small>{unit}</small>}
                </span>
              ))}
            </span>
          </>
        ) : (
          text
        )}
      </time>
    </p>
  );
}

/** Bars of their own: dithered in the widget's tone, the highest one solid, the labels under them. */
function CustomBars({ values, labels, locale }: { values: number[]; labels?: string[] | undefined; locale: string }) {
  const max = Math.max(0, ...values) || 1;
  const top = values.indexOf(Math.max(...values));
  return (
    <div className="wc-bars">
      <div className="wc-bars__row">
        {values.map((v, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: the bars, in order
            key={i}
            className="wc-bar"
            data-top={i === top || undefined}
            style={{ height: `${Math.max(6, (Math.max(0, v) / max) * 100)}%` }}
          >
            <span className="ac-visually-hidden">
              {labels?.[i] ? `${labels[i]}: ` : ""}
              {formatWidgetNumber(v, locale)}
            </span>
          </span>
        ))}
      </div>
      {labels && labels.length > 0 && (
        <div className="wk-axis" aria-hidden="true">
          {values.map((_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
            <span key={i}>{labels[i] ?? ""}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/** A row of results or a grid of hours: each cell solid at 1, empty at 0, dithered between. */
function CustomDots({
  values,
  columns,
  color,
}: {
  values: number[];
  columns?: number | undefined;
  color: WidgetColor;
}) {
  const dark = useDarkTheme();
  const { fill } = widgetTones(color, dark);
  const cols = Math.max(1, Math.min(columns ?? values.length, 24));
  return (
    <div className="wc-dots" style={{ "--wc-cols": cols } as CSSProperties} aria-hidden="true">
      {values.map((v, i) => {
        const level = Math.max(0, Math.min(1, v));
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: the cells, in order
            key={i}
            data-level={level >= 1 ? "full" : level > 0 ? "part" : undefined}
            style={level > 0 && level < 1 ? { background: `${ditherTile(fill, level)} 0 0 / 8px 8px` } : undefined}
          />
        );
      })}
    </div>
  );
}

/** A checklist: each item ticks for whoever sees the board (`handlers.press`), its person's initials beside it. */
function Checklist({
  listKey,
  data,
  words,
  handlers,
}: {
  listKey: string;
  data: Record<string, CustomValue> | undefined;
  words: CustomWords | undefined;
  handlers: CustomHandlers | undefined;
}) {
  const id = useId();
  const items = checksOf(listKey, data);
  const done = items.filter((c) => c.done).length;
  if (items.length === 0) return null;
  return (
    <ul className="wc-checks" aria-label={words?.checked(done, items.length)}>
      {items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the items, in order
        <li key={i} data-done={item.done || undefined}>
          <Checkbox
            id={`${id}-${i}`}
            checked={item.done}
            disabled={!handlers?.press || handlers.pending}
            onClick={(e) => e.stopPropagation()}
            onCheckedChange={() => handlers?.press?.({ check: { key: listKey, index: i } })}
          />
          <label htmlFor={`${id}-${i}`}>{item.text}</label>
          {item.who && (
            <span className="wc-who">
              <span className="wc-face" aria-hidden="true">
                {initialsOf(item.who)}
              </span>
              <span className="ac-visually-hidden">{item.who}</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
