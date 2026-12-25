/**
 * The most UTF-8 bytes of text one command-line argument carries: Linux refuses to start a program with a single
 * argument of 128 KiB or more (`MAX_ARG_STRLEN`, `E2BIG`). Under it, so what goes around the text still fits.
 */
export const ARGUMENT_MAX_BYTES = 120_000;

/** How many bytes `text` takes inside a TOML or JSON string (Codex's `-c key="…"`), quotes included. */
const quotedBytes = (text: string) => Buffer.byteLength(JSON.stringify(text));

/**
 * An agent's instructions as Codex's command line can carry them (`-c developer_instructions="…"`): `head` fits in the
 * argument and `rest` is what doesn't, for the turn's first prompt, which Codex reads on stdin (`withRestOfInstructions`).
 * Cut where a paragraph ends, or else a line. Nothing is dropped.
 */
export function splitInstructions(text: string, max = ARGUMENT_MAX_BYTES): { head: string; rest: string } {
  const whole = text.trim();
  if (quotedBytes(whole) <= max) return { head: whole, rest: "" };
  let low = 0;
  let high = whole.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (quotedBytes(whole.slice(0, mid)) <= max) low = mid;
    else high = mid - 1;
  }
  // Never between the two halves of one character (an emoji).
  if (/[\uD800-\uDBFF]/.test(whole.charAt(low - 1))) low--;
  // The last end of a paragraph or a line, when it doesn't leave half of the room unused.
  const at = ["\n\n", "\n"].map((end) => whole.lastIndexOf(end, low)).find((i) => i > low / 2) ?? low;
  return { head: whole.slice(0, at).trimEnd(), rest: whole.slice(at).trim() };
}

/** A new thread's first prompt with the end of its instructions ahead of it (`splitInstructions`). */
export const withRestOfInstructions = (rest: string, prompt: string) =>
  rest
    ? `Your instructions go on here, from where your developer instructions end. They count the same:\n\n${rest}\n\nYour instructions end here. This is the turn:\n\n${prompt}`
    : prompt;
