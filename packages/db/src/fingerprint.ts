// What Postgres reads as one piece, each to its end or the statement's: an E'…' string (the only kind where a backslash
// escapes), any other string, $tag$…$tag$, a quoted name, a comment, and a bare word. Bare words are matched because
// they may hold a `$` or end in an `e`: in some$e'…' and a$x$ the name is one piece, and no string starts inside it.
const PIECES =
  /[eE]'(?:[^'\\]|''|\\[\s\S])*(?:'|$)|'(?:[^']|'')*(?:'|$)|\$((?:[A-Za-z_\u0080-￿][\w\u0080-￿]*)?)\$[\s\S]*?(?:\$\1\$|$)|"(?:[^"]|"")*(?:"|$)|--[^\n\r]*|\/\*[\s\S]*?(?:\*\/|$)|[A-Za-z_\u0080-￿][\w$\u0080-￿]*/g;
/** A number on its own, never a digit of a name or a `$1` parameter. */
const NUMBER = /(?<![\w$.])\d+(?:\.\d+)?(?:e[+-]?\d+)?(?![\w$])/gi;
/** Characters of a fingerprint at most. */
export const FINGERPRINT_CHARS = 500;

/**
 * A statement with every value it carries taken out: each string and number a `?`, each comment gone, its names and
 * words kept, spaces made one. Null for one with a comment inside another, which the pattern can't follow, so
 * something past the inner one's end would be read as words.
 */
export function sqlFingerprint(statement: string): string | null {
  let nested = false;
  const stripped = statement.replace(PIECES, (piece) => {
    if (piece.startsWith("/*")) nested ||= piece.includes("/*", 2);
    if (piece.startsWith("/*") || piece.startsWith("--")) return " ";
    if (piece.startsWith("'") || piece.startsWith("$") || piece[1] === "'") return "?";
    return piece;
  });
  if (nested) return null;
  return stripped.replace(NUMBER, "?").replace(/\s+/g, " ").trim().slice(0, FINGERPRINT_CHARS);
}
