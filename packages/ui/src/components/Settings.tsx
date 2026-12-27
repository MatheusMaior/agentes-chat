import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode, useId } from "react";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons/Icon";
import { Switch } from "./Checkbox";
import { InfoHint } from "./InfoHint";
import { useKitWords } from "./KitWords";

/**
 * Settings in a dialog or a page: sections grouped by space, rows with a control at the end and quiet notes under a
 * list ("Advanced" is the `Disclosure`). One rhythm (8/12/16/24), body 14px, meta 13px, few boxes.
 */

/**
 * A group of settings or content: a title (an ⓘ and an action on its line, optional), then what it holds 12 under it.
 * Sections stand 24 apart, grouped by space alone; `divider` adds a hairline with 16 on each side. Lays out the same in
 * a card, a page or a dialog.
 */
export function Section({
  title,
  info,
  action,
  divider = false,
  alignRows = false,
  className,
  children,
}: {
  title?: ReactNode;
  /** What the section is for, behind an ⓘ beside its title. */
  info?: { name: string; text: ReactNode };
  /** One action at the end of the title's line ("Add", "Edit"). */
  action?: ReactNode;
  divider?: boolean;
  /** Direct SettingRows share columns for one action group, a value and an optional Switch. */
  alignRows?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      className={cx("ac-section", divider && "ac-section--divider", alignRows && "ac-section--aligned", className)}
      aria-labelledby={title ? id : undefined}
    >
      {title && (
        <div className="ac-section__head ac-actline">
          <h3 className="ac-section__title ac-hintline" id={id}>
            <span>{title}</span>
            {info && <InfoHint name={info.name}>{info.text}</InfoHint>}
          </h3>
          {action && <span className="ac-section__action ac-acts">{action}</span>}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * A quiet line with an icon under a list (an example, a rule that always holds, a count, a lock reason). `action`: its
 * one way out (a button), laid out as an action line: beside the words while they fit on one line, else under them.
 */
export function SettingNote({
  icon,
  quiet,
  live,
  className,
  action,
  children,
}: {
  icon: IconName;
  /** Fainter (a count). */
  quiet?: boolean;
  /** It changes with the choice above (announced politely, fades in). */
  live?: boolean;
  className?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const note = (
    <p
      className={cx("ac-setnote ac-iconline", quiet && "ac-setnote--quiet", live && "ac-setnote--live", className)}
      aria-live={live ? "polite" : undefined}
    >
      <Icon name={icon} size={14} />
      <span>{children}</span>
    </p>
  );
  if (!action) return note;
  return (
    <div className="ac-actline ac-setnote-line">
      {note}
      <span>{action}</span>
    </div>
  );
}

type SettingRowHelp =
  | {
      /**
       * What the setting does, behind an ⓘ beside the title: plain sentences only. Its name is "About <title>" in the
       * person's language, or `name` when given.
       */
      hint?: ReactNode | { name: string; text: ReactNode };
      sub?: never;
    }
  | {
      /** A line under the title that must stay in sight (what a choice is): never with a `hint` too. */
      sub: ReactNode;
      hint?: never;
    };

export type SettingRowProps = SettingRowHelp & {
  title: ReactNode;
  /** The row's own id, the base of its ⓘ's and status's ids (default: generated). */
  id?: string;
  /** A face or a maker's logo before the title. Never an icon tile. */
  lead?: ReactNode;
  /**
   * A tile (36) the row's words stand beside, for a card whose rows are things of their own (an agent's apps): every
   * row of it takes one, so names share an edge and rows a height, with a `status` or without. In a narrow card the
   * value starts the quiet line under the title. Never with a `lead` or an `under` too.
   */
  mark?: ReactNode;
  /** Why the control is off, what it waits on, what the row opens to: stays in sight under the title. */
  status?: ReactNode;
  /** A value before the control (the plan a row uses, a card's day and hour, who a switch is for). */
  value?: ReactNode;
  /** The control's id: the title becomes its label. A `Switch` needs none: the row is its label. */
  htmlFor?: string;
  /** What opens under the row (a list, a field), at the row's full width from its own start edge. */
  under?: ReactNode;
  /** The whole row is a button that opens something, a chevron at its end. It takes no ⓘ (a button can't hold one). */
  onOpen?: () => void;
  /**
   * A setting that only applies while the row above is on: on that row's edge, its title in the body's weight; in
   * `SettingRows` the two are one group, a step of room apart from the rows around them.
   */
  nested?: boolean;
  /**
   * The end beside the words only while the title and each line under it fit on one line beside it; else on its own
   * line under them (a group with its choice, in a narrow dialog).
   */
  fit?: boolean;
  className?: string;
  /** The control (a switch, a select) or the row's actions, at its end; several wrap rather than squeeze. */
  children?: ReactNode;
};

const ENGLISH_ABOUT = (label: string) => `About ${label}`;

const isHintNamed = (h: unknown): h is { name: string; text: ReactNode } =>
  typeof h === "object" && h !== null && !isValidElement(h) && !Array.isArray(h) && "text" in h;

/**
 * The one settings row of web and desktop: an optional face or logo, its title (with an ⓘ, or a line under it), a
 * state line, a value, and its control or actions at the end, centred on each other. Too narrow for both, the end goes
 * under the words on the same side. A row with a `Switch` is the switch's label: a press anywhere on it toggles. With
 * `onOpen` the row is a button with a chevron. `under` holds what belongs to the row at its full width. In a card,
 * rows go in `SettingRows` (hairlines between, each the card's width).
 */
export function SettingRow({
  id,
  title,
  hint,
  sub,
  lead,
  mark,
  status,
  value,
  htmlFor,
  under,
  onOpen,
  nested = false,
  fit = false,
  className,
  children,
}: SettingRowProps) {
  const words = useKitWords();
  const generated = useId();
  const base = id ?? `setrow${generated.replace(/[^\w-]/g, "")}`;
  // A switch among the row's controls makes the row its label.
  const isSwitch = (c: unknown): c is ReactElement<{ id?: string; "aria-describedby"?: string }> =>
    isValidElement(c) && c.type === Switch;
  const controls = Children.toArray(children);
  const sw = controls.find(isSwitch);
  const toggle = sw !== undefined;
  const switchId = sw ? (sw.props.id ?? `${base}-switch`) : undefined;
  const help = onOpen ? undefined : hint;
  const statusId = status ? `${base}-status` : undefined;
  const helpId = help ? `${base}-help` : undefined;
  const described = [helpId, statusId].filter(Boolean).join(" ") || undefined;
  const end = sw
    ? Children.map(children, (c) =>
        isSwitch(c) ? cloneElement(c, { id: switchId, "aria-describedby": described }) : c,
      )
    : children;
  const labelFor = switchId ?? htmlFor;
  const label = labelFor ? (
    <label className={cx("ac-setrow__title", toggle && "ac-setrow__hit")} htmlFor={labelFor}>
      {title}
    </label>
  ) : (
    <b className="ac-setrow__title">{title}</b>
  );
  const named = isHintNamed(help)
    ? help
    : help
      ? { name: (words.about ?? ENGLISH_ABOUT)(typeof title === "string" ? title : ""), text: help }
      : null;
  const heading = named ? (
    // The ⓘ sits outside the <label>: pressing it never reaches the control.
    <span className="ac-hintline">
      {label}
      <InfoHint id={helpId} name={named.name}>
        {named.text}
      </InfoHint>
    </span>
  ) : (
    label
  );
  const state = status && (
    <small className="ac-setrow__status" id={statusId}>
      {status}
    </small>
  );
  const shown = Boolean(value) && <span className="ac-setrow__value">{value}</span>;
  const body = (
    <>
      {mark != null && <span className="ac-setrow__mark">{mark}</span>}
      <span className="ac-setrow__text">
        {lead != null ? (
          // The face or logo and the title share one line; what goes under the title starts at the face's edge.
          <span className="ac-setrow__head">
            <span className="ac-setrow__lead">{lead}</span>
            {heading}
          </span>
        ) : (
          heading
        )}
        {sub && <small className="ac-setrow__sub">{sub}</small>}
        {mark == null ? (
          state
        ) : state || shown ? (
          // Where the row is narrow the value and the state line are one line of words.
          <span className="ac-setrow__line">
            {state}
            {shown}
          </span>
        ) : null}
      </span>
      {(Boolean(value) || controls.length > 0 || onOpen) && (
        <span className="ac-setrow__end">
          {mark == null && shown}
          {onOpen ? <Icon name="chevronRight" size={16} className="ac-setrow__chevron" /> : end}
        </span>
      )}
      {under && <div className="ac-setrow__under">{under}</div>}
    </>
  );
  const classes = cx(
    "ac-setrow",
    lead != null && "ac-setrow--lead",
    mark != null && "ac-setrow--mark",
    toggle && "ac-setrow--toggle",
    onOpen && "ac-setrow--open",
    nested && "ac-setrow--nested",
    fit && "ac-setrow--fit",
    className,
  );
  if (onOpen)
    return (
      <button type="button" className={classes} onClick={onOpen} aria-describedby={statusId}>
        {body}
      </button>
    );
  return <div className={classes}>{body}</div>;
}

/**
 * Settings rows in a card: hairlines between them, each the card's full width, so a row's hover reaches the card's
 * edges. Under a card's head the rows start below it; over its foot the last ends on the foot's hairline. `dialog`:
 * no card, in a dialog's body after its fields or in its list: the rows on the dialog's inset and its full width, the
 * last on a body's bottom edge.
 */
export function SettingRows({
  className,
  dialog,
  children,
}: {
  className?: string;
  dialog?: boolean;
  children: ReactNode;
}) {
  return <div className={cx("ac-setrows", dialog && "ac-setrows--dialog", className)}>{children}</div>;
}
