/** Measure at the inline width even after the buttons move down, or a soft wrap can undo itself. */
export function composerLayout(
  text: string,
  wraps: boolean,
  plus: boolean,
  inset: number,
  button: number,
  gap: number,
) {
  const end = inset + button + gap;
  return {
    stacked: text.trim().length > 0 && (wraps || text.includes("\n")),
    left: plus ? end : 16,
    right: end,
  };
}

/** Whether each whole hint fitted its field on this phone, so a conversation opened again starts with the right one. */
const hintsMeasured = new Map<string, boolean>();
/** Whether the whole hint fits its field's one line; undefined before it is laid out there once. */
export const hintFits = (hint: string) => hintsMeasured.get(hint);
/** What the whole hint took of the field, laid out in its room: more than its one line is a hint cut. */
export function noteHint(hint: string, lines: number): boolean {
  hintsMeasured.set(hint, lines <= 1);
  return lines <= 1;
}

/**
 * The empty field's words: whole where they are known to fit, else the short ones, also while nobody knows yet. So the
 * first look at a conversation says "Mensagem" and then goes on, and a long name is never shown cut and then taken away.
 */
export const hintWords = (hint: string, short: string | null, o: { large: boolean; fits: boolean | undefined }) =>
  short !== null && (o.large || !o.fits) ? short : hint;

/**
 * A held take can use the faded rows over the field's words (`tray`: a quote, its files) for its hints. Leave the last
 * line to the mic and waveform.
 */
export function recordingHintInset(
  fieldHeight: number,
  { glass, holding, tray }: { glass: boolean; holding: boolean; tray: boolean },
) {
  return glass && holding && tray ? { bottom: fieldHeight } : null;
}
