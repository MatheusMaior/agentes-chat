import type { CodingFile, SentNote } from "@agenteschat/client";
import type { PatchLine } from "@agenteschat/client/lib/artifacts";

/** A session of days changes more files than a person reads at once: the biggest first, the rest behind a tap. */
const MANY = 8;
const FEW = 6;

export function shownFiles(files: readonly CodingFile[], total: number, every: boolean) {
  if (files.length <= MANY) return { shown: files, more: 0 };
  return { shown: every ? files : files.slice(0, FEW), more: Math.max(files.length, total) - FEW };
}

/** The file after this one, as the list has them. Null at the end. */
export function nextFile(files: readonly CodingFile[], path: string): CodingFile | null {
  const at = files.findIndex((f) => f.path === path);
  return at < 0 ? null : (files[at + 1] ?? null);
}

export type ChangeRow =
  | { kind: "line"; key: string; line: PatchLine; at: number }
  | { kind: "gap"; key: string }
  | { kind: "note"; key: string; note: SentNote; away: boolean };

/** A file's change as a list: its lines, a gap where code was left out, and each comment under its line. One whose
 * line left the change since still says what was asked, at the end. */
export function changeRows(lines: readonly PatchLine[], notes: readonly SentNote[]): ChangeRow[] {
  const rows: ChangeRow[] = [];
  const placed = new Set<string>();
  lines.forEach((line, at) => {
    if (line.kind === "hunk") {
      if (at > 0) rows.push({ kind: "gap", key: `g${at}` });
      return;
    }
    rows.push({ kind: "line", key: `l${at}`, line, at });
    if (line.new === null) return;
    for (const note of notes) {
      if (note.line !== line.new || placed.has(note.key)) continue;
      placed.add(note.key);
      rows.push({ kind: "note", key: note.key, note, away: false });
    }
  });
  for (const note of notes) if (!placed.has(note.key)) rows.push({ kind: "note", key: note.key, note, away: true });
  return rows;
}
