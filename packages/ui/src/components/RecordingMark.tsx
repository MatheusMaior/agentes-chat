import { cx } from "../cx";

export interface RecordingMarkProps {
  /** "Recording", from the app. */
  label: string;
  /** How long it has recorded ("12:04"), from the app's clock. Left out: the dot and the word alone. */
  time?: string;
  /** `sm`: in a bar or a small window. `dot`: the dot alone (a sidebar row, a small window's bar), its word for screen readers and on hover. */
  size?: "md" | "sm" | "dot";
  className?: string;
}

/**
 * A call is being recorded: a red dot that breathes, the word and how long. Everyone in the call sees it while the
 * recording runs. The time's digits are one width, so the ticking clock never moves what sits beside it.
 */
export function RecordingMark({ label, time, size = "md", className }: RecordingMarkProps) {
  // The dot alone names itself: no hidden words, which would read as a second line in a row of facts.
  if (size === "dot")
    return (
      <span
        className={cx("ac-rec-mark", "ac-rec-mark--dot", className)}
        data-recording-mark=""
        role="img"
        aria-label={label}
        title={label}
      >
        <span className="ac-rec-mark__dot" aria-hidden="true" />
      </span>
    );
  return (
    <span className={cx("ac-rec-mark", size !== "md" && `ac-rec-mark--${size}`, className)} data-recording-mark="">
      <span className="ac-rec-mark__dot" aria-hidden="true" />
      <span className="ac-rec-mark__label">{label}</span>
      {time !== undefined && (
        <span className="ac-rec-mark__time" aria-hidden="true">
          {time}
        </span>
      )}
    </span>
  );
}
