/** A piece of a Jupyter notebook, in its order: the apps draw each as they draw the same thing anywhere else. */
export type NotebookPart =
  | { kind: "markdown" | "output"; text: string }
  | { kind: "code"; text: string; lang: string }
  /** A plot: a `data:` address, only ever for a picture element. */
  | { kind: "image"; src: string; width?: number; height?: number };

/** Notebooks keep a text whole or as its lines; anything else among them, a list in a list without end, is no words. */
const joined = (v: unknown, by = "") =>
  Array.isArray(v) ? v.filter((line) => typeof line === "string").join(by) : typeof v === "string" ? v : "";
const record = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown) => (Array.isArray(v) ? v.map(record) : []);
/** The colors a terminal's error text carries. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it removes
const COLORS = /\u001b\[[0-9;]*m/g;

/** A PNG's sides, from its first bytes: what keeps its place before it is drawn. */
function pngSize(base64: string): { width?: number; height?: number } {
  try {
    const head = atob(base64.slice(0, 32));
    const side = (at: number) => [0, 1, 2, 3].reduce((n, i) => n * 256 + head.charCodeAt(at + i), 0);
    return head.startsWith("\x89PNG") && side(16) && side(20) ? { width: side(16), height: side(20) } : {};
  } catch {
    return {};
  }
}

/** A notebook file's cells and what they printed, or null when the text is no notebook. */
export function notebookParts(text: string): NotebookPart[] | null {
  let book: Record<string, unknown>;
  try {
    book = record(JSON.parse(text));
  } catch {
    return null;
  }
  if (!Array.isArray(book.cells)) return null;
  const lang = joined(record(record(book.metadata).language_info).name) || "python";
  const parts: NotebookPart[] = [];
  for (const cell of list(book.cells)) {
    const source = joined(cell.source);
    if (source.trim()) {
      if (cell.cell_type === "code") parts.push({ kind: "code", text: source, lang });
      else parts.push({ kind: cell.cell_type === "markdown" ? "markdown" : "output", text: source });
    }
    for (const out of list(cell.outputs)) {
      const data = record(out.data);
      const type = ["image/png", "image/jpeg"].find((t) => data[t]);
      const said = joined(out.text) || joined(data["text/plain"]) || joined(out.traceback, "\n") || joined(out.evalue);
      if (type) {
        const bytes = joined(data[type]).replace(/\s/g, "");
        parts.push({ kind: "image", src: `data:${type};base64,${bytes}`, ...pngSize(bytes) });
      } else if (said.trim()) parts.push({ kind: "output", text: said.replace(COLORS, "").trimEnd() });
    }
  }
  return parts;
}
