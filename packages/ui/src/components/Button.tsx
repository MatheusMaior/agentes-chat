import { Slot } from "radix-ui";
import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  createContext,
  forwardRef,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons/Icon";
import { Kbd } from "./Kbd";
import { Spinner } from "./Skeleton";

export type ButtonVariant = "default" | "primary" | "agent" | "danger" | "ghost" | "link" | "quiet" | "well" | "bare";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * `primary` at most once per area; `agent` only to ask an agent for
   * something ("Pedir à Ada": cut corner + agent icon); `danger` to refuse or
   * delete; `ghost` in toolbars; `link` for a row's or a card's quiet action ("Editar", "Mudar", "Ver"): the words
   * alone, with no box, so it takes no room but its text's (`size`, `block` and `iconOnly` don't apply); `quiet` for
   * muted words with no plate, ink on hover; `well` for the other choices beside a `tint`ed main action on a card (ADR
   * 0259, addendum of 2026-12-14): a plate in the card's well color, ink words, as tall as the main action; `bare` for a
   * block of the page's own words that opens what it says (a state that leads to what holds it): no box, no type, no
   * color of its own, its look the caller's.
   */
  variant?: ButtonVariant;
  /**
   * A main action in a color of its own (an agent asking a person, in its deep tone): a decision's button on a card,
   * 40 tall with the card's corner less the 8 around it, filled with it, white words, flat (ADR 0273, addendum of
   * 2026-12-14). The color must hold white words at 4.5:1; the caller picks it. Inside a `ButtonTint`, a `primary`
   * takes the place's color without saying it.
   */
  tint?: string;
  /** The control ruler: `md` 40 (default), `sm` 32 (toolbars, rows, composer), `lg` 48 (only a full screen's main action). */
  size?: "md" | "sm" | "lg";
  /**
   * Leading icon. With `iconOnly`, the only content (then `aria-label` is required); `iconOnly` with no `icon` shows
   * its child as the glyph (a stop square, an `Icon` of its own).
   */
  icon?: IconName;
  iconOnly?: boolean;
  block?: boolean;
  /** Keyboard hints after the label: `["⌘", "↵"]`. */
  kbd?: string[];
  /** An async action is running: inline spinner, same width, not clickable (`aria-busy`). */
  loading?: boolean;
  /**
   * It really stops what the `loading` button beside it runs (an upload's Cancel): it stays on in a `BusyRow`, whose
   * other buttons are off meanwhile.
   */
  stops?: boolean;
  /** Render the child element (e.g. a router link) with the button styles; `disabled` switches it off too. */
  asChild?: boolean;
  /**
   * The label wraps inside the button instead of running out of it: it carries a name someone set, of any length (an
   * agent's, a channel's), as the phone's `Button` does. A link's wraps by words within its line's width.
   */
  wrap?: boolean;
  children?: ReactNode;
}

const TintContext = createContext<string | null>(null);
/** The place's value when its main action keeps the kit's own face (`ButtonTint ink`): no color is written so. */
const INK = "ink:";

/**
 * A place whose buttons take its color (a request card's footer, where an agent asks a person): its `primary` is
 * filled with `color` (`tint`), and its other buttons with words (default, ghost, danger) turn `well`, plates of the
 * card's well beside it (ADR 0273, addendum of 2026-12-14). Icon buttons and links keep their own look. `color: null`
 * gives the buttons inside back their own. `ink`: the main action keeps the kit's own face, the one strong button of
 * the place, and the others still turn `well` (a request's decision, the addendum's second round).
 */
export function ButtonTint({
  color,
  ink = false,
  children,
}: {
  color: string | null;
  ink?: boolean;
  children?: ReactNode;
}) {
  return <TintContext.Provider value={ink ? INK : color}>{children}</TintContext.Provider>;
}

/** `null` in a dialog a row's button opened: a place of its own, where the row's state stops. */
export const BusyRowContext = createContext<{ busy: boolean; report: (by: 1 | -1) => void } | null>(null);

/**
 * A row of actions (a dialog's footer, a form's) with one job at a time: while a button in it is `loading`, or `busy`,
 * its other buttons are off, since a Cancel pressed then would look like it undid what is on its way.
 */
export function BusyRow({ busy = false, children }: { busy?: boolean; children?: ReactNode }) {
  const [loading, setLoading] = useState(0);
  const report = useCallback((by: 1 | -1) => setLoading((n) => n + by), []);
  const row = useMemo(() => ({ busy: busy || loading > 0, report }), [busy, loading, report]);
  return <BusyRowContext.Provider value={row}>{children}</BusyRowContext.Provider>;
}

/** Plain words, which a narrow place cuts with an ellipsis (`.ac-btn__label`); any element is left as it is written. */
const isWords = (children: ReactNode) =>
  (Array.isArray(children) ? children : [children]).every((c) => typeof c === "string" || typeof c === "number") &&
  children !== "";

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant: asked = "default",
    size = "md",
    icon,
    iconOnly,
    block,
    asChild,
    loading,
    kbd,
    tint,
    wrap,
    className,
    style,
    children,
    type = "button",
    disabled: asOff,
    stops,
    ...rest
  },
  ref,
) {
  const place = useContext(TintContext);
  const row = useContext(BusyRowContext);
  const report = row?.report;
  useLayoutEffect(() => {
    if (!loading || !report) return;
    report(1);
    return () => report(-1);
  }, [loading, report]);
  const disabled = asOff || (row?.busy && !stops);
  // In a `ButtonTint` a decision's buttons are their words alone (ADR 0273, addendum of 2026-12-14): an icon would
  // make one of two buttons side by side wrap first. An icon button keeps its icon.
  const worded = !iconOnly && ((children != null && children !== false && children !== "") || Boolean(kbd));
  const leading = place && worded ? undefined : asked === "agent" && !icon ? "agent" : icon;
  // An icon and nothing else is an icon button, said or not: square, as `ac-btn--icon` draws it.
  const onlyIcon =
    iconOnly || (Boolean(leading) && !asChild && (children == null || children === false || children === "") && !kbd);
  // In a `ButtonTint`, the main action takes the place's color and the others are plates of the card's well.
  const fill = onlyIcon
    ? undefined
    : (tint ?? (asked === "primary" && place !== INK ? (place ?? undefined) : undefined));
  const variant =
    place && !tint && !onlyIcon && (asked === "default" || asked === "ghost" || asked === "danger") ? "well" : asked;
  const classes =
    variant === "link"
      ? cx("ac-link", "ac-link--action", wrap && "ac-link--wrap", loading && "ac-link--loading", className)
      : variant === "bare"
        ? cx("ac-bare", className)
        : cx(
            "ac-btn",
            variant !== "default" && `ac-btn--${variant}`,
            fill && "ac-btn--tint",
            size !== "md" && `ac-btn--${size}`,
            onlyIcon && "ac-btn--icon",
            block && "ac-btn--block",
            wrap && "ac-btn--wrap",
            loading && "ac-btn--loading",
            className,
          );
  const looks = fill ? ({ ...style, "--btn-tint": fill } as CSSProperties) : style;
  if (asChild) {
    // A link has no `disabled` of its own: off, it follows no click (Enter is one) and is no stop for Tab.
    const off = disabled && {
      "aria-disabled": true,
      tabIndex: -1,
      onClick: (event: MouseEvent) => event.preventDefault(),
    };
    return (
      <Slot.Root ref={ref} className={classes} style={looks} {...rest} {...off}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      style={looks}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {/* The label stays (invisible) while loading, so the width never changes. */}
      {leading && <Icon name={leading} />}
      {(!iconOnly || !leading) && (isWords(children) ? <span className="ac-btn__label">{children}</span> : children)}
      {!iconOnly && kbd && kbd.length > 0 && (
        <span className="ac-btn__kbd" aria-hidden="true">
          {kbd.map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </span>
      )}
      {loading && <Spinner className="ac-btn__spinner" size={size === "sm" ? 14 : 16} />}
    </button>
  );
});

/**
 * A button's words that take turns ("Copiar link", then "Copiado"), each with its icon (in place of the button's own
 * `icon`): both stay in place, the other one unseen, so the button keeps the wider one's width and doesn't move under
 * the pointer when they change. The one shown sits in the middle with its icon beside it, the same padding at both ends.
 */
export function SwapLabel({
  label,
  alt,
  showAlt,
  icon,
  altIcon = icon,
}: {
  label: ReactNode;
  alt: ReactNode;
  showAlt: boolean;
  icon?: IconName;
  altIcon?: IconName;
}) {
  return (
    <span className="ac-swap">
      <span aria-hidden={showAlt || undefined}>
        {icon && <Icon name={icon} />}
        {label}
      </span>
      <span aria-hidden={!showAlt || undefined}>
        {altIcon && <Icon name={altIcon} />}
        {alt}
      </span>
    </span>
  );
}
