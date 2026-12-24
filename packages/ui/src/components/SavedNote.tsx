import { cx } from "../cx";
import { Icon } from "../icons/Icon";

/**
 * "✓ Salvo" beside what a person edits in place and saves on leaving the field (a channel's name and description,
 * a task's title): it fades in when `shown`, the caller turns it off a moment later. The span stays in the page so a
 * screen reader hears it appear.
 */
export function SavedNote({
  shown,
  label,
  className,
  iconOnly = false,
}: {
  shown: boolean;
  label: string;
  className?: string;
  /** Reserve just the check's space in a narrow toolbar. Its label is still announced on save. */
  iconOnly?: boolean;
}) {
  return (
    <span
      className={cx("ac-saved", !iconOnly && "ac-iconline", className)}
      data-show={shown || undefined}
      aria-live="polite"
    >
      {(shown || iconOnly) && <Icon name="check" size={iconOnly ? 18 : undefined} />}
      {shown && (iconOnly ? <span className="ac-visually-hidden">{label}</span> : label)}
    </span>
  );
}
