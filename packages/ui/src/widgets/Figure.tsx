import { Fragment } from "react";
import { figurePieces, scoreDigits } from "./look";

/**
 * A large number's text with its separators apart (`.wk-sep`, `figurePieces`): in the dots voice the card draws a
 * round dot of its own in their place (ADR 0324 §1), the mark kept for copying and for screen readers.
 */
export function Figure({ text }: { text: string }) {
  return (
    <>
      {figurePieces(text).map((piece, i) =>
        piece.sep ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the figure's pieces, in order
          <span key={i} className="wk-sep">
            <span>{piece.text}</span>
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the figure's pieces, in order
          <Fragment key={i}>{piece.text}</Fragment>
        ),
      )}
    </>
  );
}

/** Each wheel sits on its own pin. Keep the complete number as a single accessible reading. */
export function ScoreDigits({ text }: { text: string }) {
  const digits = scoreDigits(text);
  if (!digits)
    return (
      <span>
        <Figure text={text} />
      </span>
    );
  return (
    <span className="wk-wheels" role="img" aria-label={text}>
      {digits.map((digit, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: one position per wheel
        <span className="wk-wheel" aria-hidden="true" key={i}>
          <span>{digit}</span>
        </span>
      ))}
    </span>
  );
}
