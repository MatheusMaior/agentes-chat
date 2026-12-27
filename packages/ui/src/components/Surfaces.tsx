import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
  useEffect,
  useState,
} from "react";
import { type StickerMood, WAVE_SECONDS } from "../agent/stickers";
import { cx } from "../cx";
import { Icon, type IconName, type IconTone } from "../icons/Icon";
import type { MeterSegment } from "../plan-state";
import type { AgentAppearance } from "./AgentLook";
import { AgentSticker } from "./AgentSticker";
import { InfoHint } from "./InfoHint";
import { SkyGlow } from "./PixelSky";
import { ProviderLogo } from "./ProviderLogo";
import { Spinner } from "./Skeleton";

/** Neutral card (`surface-raised` + `line`). State never tints it: use a Chip. */
export function Card({
  padded,
  className,
  as: Tag = "section",
  ...rest
}: HTMLAttributes<HTMLElement> & { padded?: boolean; as?: "section" | "div" | "article" }) {
  return <Tag className={cx("ac-card", padded && "ac-card--padded", className)} {...rest} />;
}

/**
 * A card's head: the icon on a key, the title (an `h2`, with `id` for `aria-labelledby`), an ⓘ hint after it, a
 * quiet line and an action.
 */
export function CardHeader({
  icon,
  mark,
  title,
  subtitle,
  action,
  id,
  hint,
}: {
  icon?: IconName;
  /** An official logo in place of the icon: a provider's (`ProviderLogo` id), or a service's own mark. */
  mark?: string | ReactElement;
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  id?: string;
  /** What the card is for (plain sentences), behind an ⓘ after the title. */
  hint?: { name: string; text: ReactNode };
}) {
  const heading = <h2 id={id}>{title}</h2>;
  return (
    <div className="ac-card__head ac-actline">
      <div className={cx("ac-card__lead", (icon || mark) && "ac-iconline")}>
        {(icon || mark) && (
          <span className="ac-card__key" aria-hidden="true">
            {typeof mark === "string" ? (
              <ProviderLogo id={mark} size="xs" />
            ) : (
              (mark ?? (icon && <Icon name={icon} size={16} />))
            )}
          </span>
        )}
        <div className="ac-card__heading">
          {/* Beside the h2, never in it: the heading's name stays the title alone. */}
          {hint ? (
            <span className="ac-hintline">
              {heading}
              <InfoHint name={hint.name}>{hint.text}</InfoHint>
            </span>
          ) : (
            heading
          )}
          {subtitle && <p className="ac-card__sub">{subtitle}</p>}
        </div>
      </div>
      {action && <span className="ac-card__action">{action}</span>}
    </div>
  );
}

/** Help text at the bottom of a card, in a well ("O contexto da org entra antes destas instruções"). */
export function CardFooter({ children, icon = "info" }: { children: ReactNode; icon?: IconName | null }) {
  return (
    <p className={cx("ac-card__foot", icon && "ac-iconline")}>
      {icon && <Icon name={icon} size={14} />}
      <span>{children}</span>
    </p>
  );
}

/**
 * A bordered list of rows (members, invitations, agents). The rows it opens with show at once (a page that fades its
 * rows in reads as slow); rows added once it is on screen rise in (`ac-list--settled`, a frame after mounting).
 */
export function List({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div className={cx("ac-list", settled && "ac-list--settled", className)} {...rest} />;
}

export interface ListRowProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  /** A small avatar or an icon, on the title's first line. */
  lead?: ReactNode;
  /** Whole: a long one wraps. */
  title: string;
  /** A quiet second line ("Hoje · 21:00"). */
  meta?: ReactNode;
  trailing?: ReactNode;
}

/**
 * A neutral clickable row for short side lists (Próximos, recent items):
 * lead, title and meta. No border bar, no tint: it only lifts on hover.
 */
export function ListRow({ lead, title, meta, trailing, className, type = "button", ...rest }: ListRowProps) {
  return (
    <button type={type} className={cx("ac-row", lead ? "ac-iconline" : undefined, className)} {...rest}>
      {lead && <span className="ac-row__lead">{lead}</span>}
      <span className="ac-row__text">
        <span className="ac-row__title">{title}</span>
        {meta && <span className="ac-row__meta">{meta}</span>}
      </span>
      {trailing}
    </button>
  );
}

export interface MediaRowButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "name"> {
  /** A face (an agent's, a person's) or a tile, at the row's face size. */
  face: ReactNode;
  name: ReactNode;
  /** Quiet words on the name's line (a role). */
  meta?: ReactNode;
  /** What ends the name's line (a time). */
  end?: ReactNode;
  /** What the row says under the name's line, at its full width. */
  children?: ReactNode;
  /** Its action runs: off, with the kit's loader at the end of the name's line. */
  busy?: boolean;
}

/**
 * A list row that is one action (invite this agent): MediaRow's face, then the name and its line, the whole row a
 * button with the soft plate under the pointer. A name and role on one line centre on the face; once they wrap, the
 * first line's capitals start level with the face's top. Every row keeps room for the loader at the end of the name's
 * first line, so a row that turns busy never moves a word; it stays, off, as the rows around it are while its action
 * runs (`Locked`).
 */
export function MediaRowButton({
  face,
  name,
  meta,
  end,
  busy = false,
  className,
  disabled,
  type = "button",
  children,
  ...rest
}: MediaRowButtonProps) {
  return (
    <button
      type={type}
      className={cx("ac-mediarow ac-mediarow--button", className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      <span className="ac-mediarow__face">{face}</span>
      <span className="ac-mediarow__head">
        <b>{name}</b>
        {meta && <span className="ac-mediarow__meta">{meta}</span>}
        <span className="ac-mediarow__busy" aria-hidden="true">
          {busy && <Spinner size={14} />}
        </span>
      </span>
      {end ? <span className="ac-mediarow__end">{end}</span> : <span className="ac-mediarow__end" aria-hidden="true" />}
      {children && <span className="ac-mediarow__body">{children}</span>}
    </button>
  );
}

/** The agent's side in CSS pixels: whole multiples of the sticker's 64-cell grid stay crisp. */
const EMPTY_AGENT = { page: 128, panel: 96 } as const;

export interface EmptyStateProps {
  icon?: IconName;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** An empty place (not an error): a dithered sky glow with a pixel agent instead of the icon. */
  sky?: boolean;
  /** A pixel picture instead of the icon (`AgentSearching`), with no dashed box. Decorative: the words say it. */
  art?: ReactNode;
  /**
   * The room it has, and with it no dashed box: `page` a page or tab, centered in what's left of it; `panel` a side
   * panel, column or card; `inline` a list inside a dropdown, sidebar or sheet, compact and never with an agent.
   * Without it, the dashed box, for an error or a notice in a frame.
   */
  size?: "page" | "panel" | "inline";
  /** The agent standing over the words, in its light: a place's own agent's look, or `true` for the default one. */
  agent?: AgentAppearance | true;
  /** What the agent does. A wave plays once and holds, the other moods loop. */
  mood?: StickerMood;
}

/**
 * What a place is for when nothing is in it. First use: `size` and `agent`, a title that says what the place gives,
 * one line, and one primary button (none for who can't do it: the line says who can). No results: `size` and a way
 * to clear, with no agent. All clear: `agent` with a happy mood and no button. Never for loading or an error.
 */
export function EmptyState({
  icon,
  title,
  children,
  actions,
  className,
  sky,
  art,
  size,
  agent,
  mood = "wave",
}: EmptyStateProps) {
  const stands = agent && size !== "inline";
  const look = agent === true ? undefined : agent;
  return (
    <div
      className={cx(
        "ac-empty",
        size && `ac-empty--${size}`,
        sky && "ac-empty--sky",
        !!art && "ac-empty--art",
        className,
      )}
    >
      {sky && <SkyGlow className="ac-empty__sky" surface="--empty-surface" />}
      {stands && (
        <div className="ac-empty__agent" aria-hidden="true">
          <SkyGlow bare color={look?.color ?? "sky"} surface="--empty-surface" />
          <AgentSticker
            appearance={look}
            mood={mood}
            size={EMPTY_AGENT[size === "panel" ? "panel" : "page"]}
            playFor={mood === "wave" ? WAVE_SECONDS : undefined}
          />
        </div>
      )}
      {!!art && (
        <div className="ac-empty__art" aria-hidden="true">
          {art}
        </div>
      )}
      {icon && !sky && !art && !stands && (
        <span className="ac-empty__icon">
          <Icon name={icon} />
        </span>
      )}
      {title && <p className="ac-empty__title">{title}</p>}
      {children && <p className="ac-empty__text">{children}</p>}
      {actions && <div className="ac-empty__actions">{actions}</div>}
    </div>
  );
}

/** A `Notice` of words alone, an error by default: `info` for a neutral one that suggests rather than warns. */
export function Alert({
  tone = "danger",
  icon = "alert",
  iconTone = tone === "neutral" ? "muted" : undefined,
  children,
  className,
}: {
  tone?: "danger" | "neutral";
  icon?: IconName;
  /** The icon's own tone on a neutral notice: `warn` for what to know before going on. */
  iconTone?: IconTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Notice tone={tone} icon={icon} iconTone={iconTone} className={cx("ac-alert", className)}>
      {children}
    </Notice>
  );
}

/**
 * A notice with its way out, over a conversation or above its composer: a failure and Try again, an agent with no AI
 * and Connect. The icon stays on the words' first line, a bold `title` leads them. The action sits beside the words
 * while they fit on one line, else under them; on a phone always under them, a lone button as wide as the notice.
 */
export function Notice({
  tone = "neutral",
  icon,
  iconTone,
  title,
  action,
  close,
  role = tone === "danger" ? "alert" : "status",
  children,
  className,
}: {
  tone?: "neutral" | "warn" | "danger";
  /** None where a sign beside the notice says its state already (a status pill). */
  icon?: IconName;
  /** The icon's own tone; the notice's without it. */
  iconTone?: IconTone;
  title?: ReactNode;
  /** One button, or a group of them in an `.ac-acts`. */
  action?: ReactNode;
  /** A `CloseButton`, for one the person may put away: at the end of the words' first line. */
  close?: ReactNode;
  /** `note` for one that is part of the page from the start: nothing announces it as news. */
  role?: "alert" | "status" | "note";
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div role={role} className={cx("ac-notice ac-actline", tone !== "neutral" && `ac-notice--${tone}`, className)}>
      <p className={cx("ac-notice__text", icon && "ac-iconline")}>
        {icon && <Icon name={icon} size={16} tone={iconTone} />}
        <span>
          {title && <b>{title}</b>}
          {title && children ? " " : null}
          {children}
        </span>
      </p>
      {action}
      {close && <span className="ac-notice__close">{close}</span>}
    </div>
  );
}

/**
 * Usage meter (budget). The bar is ink unless a plan meter sets `--meter-fill` (`.ac-planmeter`) or `fill` gives it
 * colours of its own; past `max` it is red, so spending over a limit never reads as exactly at it.
 */
export function Meter({
  value,
  max,
  label,
  marks,
  part,
  segments,
  fill,
  size = "md",
}: {
  value: number;
  max: number;
  label: string;
  /** Ticks on the track, in percent (e.g. 80 for "aviso em 80%"). */
  marks?: number[];
  /** A part of `value` in full ink, the rest of the bar lighter (one agent's share of a plan's use). */
  part?: number;
  /** `value` split into pieces from the left, each in its own colours (every agent's share); the rest lighter. */
  segments?: readonly MeterSegment[];
  /** The whole bar in colours of its own (one agent's, beside its face): `deep` on the light theme, `light` on the dark. */
  fill?: { light: string; deep: string };
  /** `sm`: as thin as a compact plan meter's, for a row of them (Uso's list by account, under each one's words). */
  size?: "sm" | "md";
}) {
  const exact = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const pct = Math.round(exact);
  const partPct = part !== undefined && max > 0 ? Math.min(pct, Math.round((part / max) * 100)) : null;
  const split = segments && segments.length > 0 && max > 0 ? segments : null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: the native <meter> has a native look we never show
    <div
      className={cx("ac-meter", size === "sm" && "ac-meter--sm", (partPct !== null || split) && "ac-meter--parts")}
      data-over={max > 0 && value > max ? "" : undefined}
      data-fill={fill ? "" : undefined}
      style={fill ? ({ "--meter-deep": fill.deep, "--meter-light": fill.light } as CSSProperties) : undefined}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
    >
      {/* Anything above zero keeps a visible sliver, so 0.9% doesn't read as empty. */}
      <div className="ac-meter__bar" style={exact > 0 ? { width: `${pct}%`, minWidth: 6 } : { width: 0 }} />
      {partPct !== null && part !== undefined && part > 0 && (
        <div className="ac-meter__part" style={{ width: `${partPct}%`, minWidth: 6 }} />
      )}
      {split && (
        <div className="ac-meter__segs">
          {split.map((s) => (
            <i
              key={s.key}
              className="ac-meter__seg"
              style={
                {
                  width: `${Math.min(100, (s.value * 100) / max)}%`,
                  "--seg-deep": s.deep,
                  "--seg-light": s.light,
                } as CSSProperties
              }
            />
          ))}
        </div>
      )}
      {marks?.map((m) => (
        <span key={m} className="ac-meter__mark" style={{ left: `${m}%` }} aria-hidden="true" />
      ))}
    </div>
  );
}

/** A selectable card (`aria-pressed`): role presets in onboarding and "Criar agente". */
export function OptionCard({
  pressed,
  onClick,
  agent,
  stacked,
  disabled,
  children,
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  pressed: boolean;
  onClick: () => void;
  /** Cut corner: the option creates an agent. */
  agent?: boolean;
  stacked?: boolean;
  /** Shown but not choosable now (its words say why). */
  disabled?: boolean;
  children: ReactNode;
  className?: string;
  /** A `Tip` in button mode hands its handlers and ref through here. */
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      {...rest}
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
      data-disabled={disabled || undefined}
      className={cx("ac-option", agent && "ac-option--agent", stacked && "ac-option--stacked", className)}
    >
      {children}
    </button>
  );
}

/**
 * Step bars + "Passo 2 de 4 · Contexto": `current` (from 1) is the step under way, the ones before it are done.
 * `centered`: the words centre under the bars and may run wider than them before they wrap (a wait in a square).
 */
export function Steps({
  current,
  total,
  label,
  centered,
}: {
  current: number;
  total: number;
  label: ReactNode;
  centered?: boolean;
}) {
  return (
    <div
      className={centered ? "ac-steps-block--centered" : undefined}
      style={{ display: "flex", flexDirection: "column", gap: 8 }}
    >
      <div className="ac-steps" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed number of bars
            key={i}
            className="ac-steps__bar"
            data-done={i < current - 1}
            data-current={i === current - 1 || undefined}
          />
        ))}
      </div>
      <span className="ac-eyebrow">{label}</span>
    </div>
  );
}
