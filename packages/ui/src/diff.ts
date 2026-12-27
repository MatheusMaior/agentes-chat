export type DiffKind = "same" | "add" | "del";
export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/**
 * Line diff of two texts (longest common subsequence), for before/after
 * proposals. Equal lines are kept, removed lines come before added ones.
 */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  const n = before.length;
  const m = after.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const row = lcs[i] as number[];
      row[j] =
        before[i] === after[j]
          ? ((lcs[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((lcs[i + 1] as number[])[j] as number, row[j + 1] as number);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      out.push({ kind: "same", text: before[i] as string });
      i++;
      j++;
    } else if (
      i < n &&
      (j >= m || ((lcs[i + 1] as number[])[j] as number) >= ((lcs[i] as number[])[j + 1] as number))
    ) {
      out.push({ kind: "del", text: before[i] as string });
      i++;
    } else {
      out.push({ kind: "add", text: after[j] as string });
      j++;
    }
  }
  return out;
}

/** A run of one kind of line, joined, or a run of unchanged lines folded away (`count` of them). */
export type DiffBlock = { kind: DiffKind; text: string } | { kind: "fold"; count: number };

/**
 * A text diff the way a reader takes it in, as GitHub shows a rendered change: each run of lines of one kind joined
 * into one block, and a run of more than `fold` unchanged lines cut to the `context` lines beside each change, the
 * rest counted. A diff with no change keeps its text whole. The lines kept beside a change are ones with words: a blank
 * line or a code fence alone would draw as an empty gap or an empty code block.
 */
const hasWords = (line: string) => line.trim() !== "" && !/^(`{3,}|~{3,})[\w-]*$/.test(line.trim());

export function diffBlocks(lines: DiffLine[], context = 1, fold = 3): DiffBlock[] {
  const runs: { kind: DiffKind; lines: string[] }[] = [];
  for (const l of lines) {
    const last = runs.at(-1);
    if (last?.kind === l.kind) last.lines.push(l.text);
    else runs.push({ kind: l.kind, lines: [l.text] });
  }
  if (runs.every((r) => r.kind === "same")) return runs.map((r) => ({ kind: r.kind, text: r.lines.join("\n") }));
  const out: DiffBlock[] = [];
  runs.forEach((r, i) => {
    if (r.kind !== "same" || r.lines.length <= fold) {
      out.push({ kind: r.kind, text: r.lines.join("\n") });
      return;
    }
    const worded = r.lines.filter(hasWords);
    const head = i > 0 ? worded.slice(0, context) : [];
    const tail = i < runs.length - 1 ? worded.slice(-context) : [];
    if (head.length) out.push({ kind: "same", text: head.join("\n") });
    out.push({ kind: "fold", count: r.lines.length - head.length - tail.length });
    if (tail.length) out.push({ kind: "same", text: tail.join("\n") });
  });
  return out;
}

/** Words, the spaces and marks between them each apart; languages written with no spaces too, where the browser can. */
const wordsOf = (text: string) =>
  typeof Intl.Segmenter === "function"
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(text), (s) => s.segment)
    : text.split(/(\s+)/);
/** The most words times words compared one by one: past it, what is between the same start and end changed whole. */
const WORD_PAIRS = 1_000_000;

/**
 * What changed between two short texts, word by word in runs, to read in one flow: what went before what came in its
 * place. A space between two changed words is part of the change, so a rewritten phrase is one run and not a word in
 * two.
 */
export function diffWords(before: string, after: string): DiffLine[] {
  const was = wordsOf(before);
  const now = wordsOf(after);
  const shorter = Math.min(was.length, now.length);
  let head = 0;
  while (head < shorter && was[head] === now[head]) head++;
  let tail = 0;
  while (tail < shorter - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  const gone = was.slice(head, was.length - tail);
  const came = now.slice(head, now.length - tail);
  const line = (kind: DiffKind) => (text: string) => ({ kind, text });
  const middle =
    gone.length * came.length > WORD_PAIRS
      ? [...gone.map(line("del")), ...came.map(line("add"))]
      : diffLines(gone, came);

  const out: DiffLine[] = [];
  const push = (kind: DiffKind, text: string) => {
    const last = out.at(-1);
    if (last?.kind === kind) last.text += text;
    else if (text) out.push({ kind, text });
  };
  let del = "";
  let add = "";
  // Spaces after a change that may go on: part of it if it does.
  let gap = "";
  const settle = () => {
    // Room alone is nothing to mark, nor is the room before what came.
    const room = /^\s*/.exec(add)?.[0] ?? "";
    if (room) {
      push("same", room);
      add = add.slice(room.length);
      del = del.trimStart();
    }
    if (del.trim()) push("del", del);
    push("add", add);
    push("same", gap);
    del = add = gap = "";
  };
  for (const { kind, text } of [
    ...was.slice(0, head).map(line("same")),
    ...middle,
    ...was.slice(was.length - tail).map(line("same")),
  ]) {
    if (kind === "same" && (del || add) && !text.trim()) gap += text;
    else if (kind === "same") {
      settle();
      push("same", text);
    } else {
      del += gap;
      add += gap;
      gap = "";
      if (kind === "del") del += text;
      else add += text;
    }
  }
  settle();
  return out;
}
