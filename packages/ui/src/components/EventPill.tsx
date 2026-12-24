import { type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode, useRef } from "react";
import { cx } from "../cx";
import { Icon } from "../icons/Icon";
import { useMorph } from "../motion";
import { Button } from "./Button";

export interface EventPillProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** A request waiting for someone: its words in ink (the pulsing mark and a `primary` action say the rest). */
  waiting?: boolean;
  /** The event's mark (an `Icon`, `PixelStop`), quiet. None where the sentence carries its own (faces by names). */
  mark?: ReactNode;
  /** One sentence: what happened ("You stopped Ada", "Routine «Sentry» delivered a report"). */
  children: ReactNode;
  time?: string;
  /** Its `EventPillAction`s and `EventPillMore`: words after the sentence, set apart by space. */
  actions?: ReactNode;
  /** Under the frame: the opened text, a reason's field. */
  below?: ReactNode;
  /** The pill drawn in its place by another component once its state changes (a request decided) glides and fades
   * from this one: the same key on both. */
  morphKey?: string;
}

/**
 * The one automatic line of a conversation (an agent stopped, a follow-up set, a request decided, one agent asking
 * another): centred, no frame and no hairlines, its sentence and what can be done about it as words. Never a voice,
 * never a card.
 */
export function EventPill({
  mark,
  children,
  time,
  actions,
  below,
  waiting = false,
  className,
  morphKey,
  ...rest
}: EventPillProps) {
  const ref = useRef<HTMLDivElement>(null);
  // A size or state change glides and fades in place (a request decided, a stop continued).
  useMorph(ref, { key: morphKey, live: waiting });
  return (
    <div ref={ref} className={cx("ac-eventpill", waiting && "ac-eventpill--waiting", className)} {...rest}>
      <span className="ac-eventpill__frame">
        <span className="ac-eventpill__main">
          {mark && <span className="ac-eventpill__mark">{mark}</span>}
          <span className="ac-eventpill__text">{children}</span>
          {time && <span className="ac-eventpill__time">{time}</span>}
        </span>
        {actions && <span className="ac-eventpill__actions ac-acts">{actions}</span>}
      </span>
      {below}
    </div>
  );
}

export interface EventPillActionProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  lead?: ReactNode;
  /** What a request waiting for the viewer asks for ("Connect", "Try again"): the kit's small button. */
  primary?: boolean;
  /** Render the child (a router link) as the action. */
  asChild?: boolean;
}

/** One action of an `EventPill` ("Continue", "Cancel", "Show"): the house link, set apart from the next by space. */
export function EventPillAction({ lead, primary = false, className, children, ...rest }: EventPillActionProps) {
  // A plated button like every other (32 tall, 8 from a tab's edges), so the geometry check's `edge` rule holds it too.
  if (primary)
    return (
      <Button size="sm" className={cx("ac-eventpill__action--primary", className)} {...rest}>
        {lead}
        {children}
      </Button>
    );
  return (
    <Button variant="link" className={cx("ac-eventpill__action", className)} {...rest}>
      {lead ? (
        <>
          {lead}
          {children}
        </>
      ) : (
        children
      )}
    </Button>
  );
}

/** The action that opens what the line leaves out ("Show", "See details") under the pill; its chevron turns. */
export function EventPillMore({
  open,
  className,
  children,
  ...rest
}: Omit<EventPillActionProps, "lead" | "primary" | "asChild"> & { open: boolean }) {
  return (
    <EventPillAction aria-expanded={open} className={cx("ac-eventpill__more", className)} {...rest}>
      {children}
      <Icon name="chevronRight" size={14} className="ac-eventpill__chev" />
    </EventPillAction>
  );
}
