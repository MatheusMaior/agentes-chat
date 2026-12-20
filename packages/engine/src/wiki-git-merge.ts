export interface WikiTextHunk {
  start: number;
  end: number;
  replacement: string[];
}

const same = (a: WikiTextHunk, b: WikiTextHunk) =>
  a.start === b.start &&
  a.end === b.end &&
  a.replacement.length === b.replacement.length &&
  a.replacement.every((line, index) => line === b.replacement[index]);

function overlaps(a: WikiTextHunk, b: WikiTextHunk) {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) return a.start >= b.start && a.start <= b.end;
  if (b.start === b.end) return b.start >= a.start && b.start <= a.end;
  return Math.max(a.start, b.start) < Math.min(a.end, b.end);
}

function fallbackHunk(base: string[], changed: string[]): WikiTextHunk[] {
  let start = 0;
  while (start < base.length && start < changed.length && base[start] === changed[start]) start++;
  let baseEnd = base.length;
  let changedEnd = changed.length;
  while (baseEnd > start && changedEnd > start && base[baseEnd - 1] === changed[changedEnd - 1]) {
    baseEnd--;
    changedEnd--;
  }
  return start === baseEnd && start === changedEnd
    ? []
    : [{ start, end: baseEnd, replacement: changed.slice(start, changedEnd) }];
}

/** A bounded line diff. Very large documents conservatively become one hunk rather than allocating a huge matrix. */
function hunks(base: string[], changed: string[]): WikiTextHunk[] {
  const cells = (base.length + 1) * (changed.length + 1);
  if (cells > 2_000_000) return fallbackHunk(base, changed);
  const width = changed.length + 1;
  const table = new Uint32Array((base.length + 1) * width);
  for (let i = base.length - 1; i >= 0; i--) {
    for (let j = changed.length - 1; j >= 0; j--) {
      table[i * width + j] =
        base[i] === changed[j]
          ? 1 + (table[(i + 1) * width + j + 1] ?? 0)
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const result: WikiTextHunk[] = [];
  let i = 0;
  let j = 0;
  let active: WikiTextHunk | null = null;
  const close = () => {
    if (active) result.push(active);
    active = null;
  };
  while (i < base.length || j < changed.length) {
    if (i < base.length && j < changed.length && base[i] === changed[j]) {
      close();
      i++;
      j++;
    } else {
      active ??= { start: i, end: i, replacement: [] };
      if (
        j < changed.length &&
        (i === base.length || (table[i * width + j + 1] ?? 0) >= (table[(i + 1) * width + j] ?? 0))
      ) {
        active.replacement.push(changed[j] as string);
        j++;
      } else {
        active.end++;
        i++;
      }
    }
  }
  close();
  return result;
}

/** Three-way merge of Markdown. Returns null when two edits overlap, so neither side is lost. */
export function mergeWikiText(baseText: string, localText: string, remoteText: string): string | null {
  if (localText === remoteText) return localText;
  if (localText === baseText) return remoteText;
  if (remoteText === baseText) return localText;
  const base = baseText.split("\n");
  const local = hunks(base, localText.split("\n"));
  const remote = hunks(base, remoteText.split("\n"));
  const changes = [...local, ...remote].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: string[] = [];
  let cursor = 0;
  let previous: WikiTextHunk | undefined;
  for (const change of changes) {
    if (previous && overlaps(previous, change)) {
      if (same(previous, change)) continue;
      return null;
    }
    while (cursor < change.start) merged.push(base[cursor++] ?? "");
    // A note can contain more blank lines than the engine's function argument limit.
    for (const line of change.replacement) merged.push(line);
    cursor = change.end;
    previous = change;
  }
  while (cursor < base.length) merged.push(base[cursor++] ?? "");
  return merged.join("\n");
}
