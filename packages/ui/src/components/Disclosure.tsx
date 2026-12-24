import type { ReactNode } from "react";
import { cx } from "../cx";
import { Icon } from "../icons/Icon";
import { Button } from "./Button";

interface DisclosureProps {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** "Back to defaults" for what it holds. */
  reset?: { label: string; onReset: () => void; disabled?: boolean };
  /** A row's face or logo, before its name. */
  face?: ReactNode;
  /** A row's line under its name, at the row's full width, above what ends the line once it wraps. */
  meta?: ReactNode;
  /** What ends a row's line (a count, a state word). */
  end?: ReactNode;
  className?: string;
}

/** A card with a separate header action and a measured body keeps the trigger beside that action. */
interface DisclosureTriggerProps {
  controls: string;
  summary: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
}

/**
 * The one fold ("Advanced", "Details", a list row that opens in place): what most people never need, behind one line
 * that opens it where it is. Closed by default, every time. A native `<details>`: the keyboard, screen readers and
 * find-in-page work as they do on any page. `reset` puts "Back to defaults" inside it, under what it holds.
 * `onOpenChange` for a caller that shows more while it is open (an account's bars split by agent); with `open` too, the
 * caller holds its state (one fold of several open at a time).
 *
 * As a list's row (`face`, `meta` or `end`): its line is the row's (`.ac-foldrow__head`, a MediaRow with the chevron last),
 * the summary the name. Closed, the rest is out of reach, so whatever needs the person is said on the line itself (a
 * pill, a short word). `end` goes under the name when the list is narrow.
 */
export function Disclosure(props: DisclosureProps | DisclosureTriggerProps) {
  if ("controls" in props) {
    return (
      <Button
        variant="bare"
        className={props.className}
        aria-expanded={props.open}
        aria-controls={props.controls}
        onClick={() => props.onOpenChange(!props.open)}
      >
        <Icon name={props.open ? "chevronDown" : "chevronRight"} size={16} />
        {props.summary}
      </Button>
    );
  }
  const { summary, children, defaultOpen = false, open, onOpenChange, reset, face, meta, end, className } = props;
  const row = face !== undefined || meta !== undefined || end !== undefined;
  return (
    <details
      className={cx("ac-disclosure", row && "ac-list__row ac-disclosure--row", className)}
      open={(open ?? defaultOpen) || undefined}
      onToggle={(e) => onOpenChange?.(e.currentTarget.open)}
    >
      <summary className={cx("ac-disclosure__summary", row && "ac-foldrow__head ac-mediarow")}>
        {row ? (
          <>
            {face && <span className="ac-mediarow__face">{face}</span>}
            <span className="ac-mediarow__head">{typeof summary === "string" ? <b>{summary}</b> : summary}</span>
            {meta && <span className="ac-mediarow__body">{meta}</span>}
            {end && <span className="ac-mediarow__end ac-mediarow__end--wrap">{end}</span>}
          </>
        ) : (
          <span>{summary}</span>
        )}
        <Icon name="chevronRight" size={16} className="ac-disclosure__chevron" />
      </summary>
      <div className="ac-disclosure__body">
        {children}
        {reset && (
          <span className="ac-disclosure__reset">
            <Button variant="link" disabled={reset.disabled} onClick={reset.onReset}>
              {reset.label}
            </Button>
          </span>
        )}
      </div>
    </details>
  );
}
