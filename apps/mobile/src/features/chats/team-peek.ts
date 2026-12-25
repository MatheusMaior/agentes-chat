/**
 * The team peeking up from behind the search's field at the foot (in a wide window, the tab bar) as Chats is pulled
 * past its last row (`TeamPeek`): the conversation's own peek (`../chat/peek.ts`) with a row of faces. Who peeks, where
 * the row stands, where each face stands in it and how it rises with the pull. Pure, so the pose runs on the UI thread
 * (a worklet) and in tests.
 */
import { agentLayout } from "@/agent/poses";
import { PEEK_AT, PEEK_RISE, PEEK_SIZE } from "../chat/peek";
import { BAR } from "../tabs/bar";

/** At most this many faces: the right hand in the middle, two on each side. */
export const TEAM_PEEK_MAX = 5;
/** Each step out from the middle starts rising this many points of pull later. */
export const TEAM_PEEK_STEP = 8;
/** Between two faces of the row. */
export const TEAM_PEEK_GAP = 8;
/**
 * How far the row's outermost faces may reach over the round ends of the field they stand on: 4 points in, the end is a
 * third of a point under the field's straight top, about a pixel.
 */
export const TEAM_PEEK_OVER_END = 4;

/** How wide a face is drawn in its box: its body (`agentLayout`), centered, the widest it is (no accessory). */
const FACE_DRAWN = agentLayout(PEEK_SIZE, false).inner;

/** How wide a row of `faces` is drawn: from the first face's left edge to the last one's right edge. */
export const teamRowWidth = (faces: number) =>
  faces * PEEK_SIZE + (faces - 1) * TEAM_PEEK_GAP - (PEEK_SIZE - FACE_DRAWN);

interface PeekRow {
  kind: string;
  with?: { type: string; id: string };
}

/**
 * Who peeks: the right hand first (it takes the middle), then the agents of the most recent conversations as the list
 * has them, each once; never a hidden agent, at most `TEAM_PEEK_MAX`. Nobody where the home has no agent.
 */
export function teamPeekers(
  rightHandId: string | null,
  rows: readonly PeekRow[],
  hidden: ReadonlySet<string>,
  max = TEAM_PEEK_MAX,
): string[] {
  const ids: string[] = [];
  const add = (id: string) => {
    if (ids.length < max && !hidden.has(id) && !ids.includes(id)) ids.push(id);
  };
  if (rightHandId) add(rightHandId);
  for (const r of rows) if (r.kind === "dm" && r.with?.type === "agent") add(r.with.id);
  return ids;
}

/**
 * The row left to right: the first face in the middle, the next ones out from it (the left side first), and each one's
 * rank, how many steps from the middle it stands.
 */
export function teamRow(ids: readonly string[]): { id: string; rank: number }[] {
  const middle = (ids.length - 1) / 2;
  const slots = ids.map((_, i) => i).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle) || a - b);
  const row: { id: string; rank: number }[] = new Array(ids.length);
  slots.forEach((slot, i) => {
    row[slot] = { id: ids[i] ?? "", rank: Math.floor(Math.abs(slot - middle)) };
  });
  return row;
}

/**
 * Where the row stands across a screen `width` points wide: its box's edges, in points in from the screen's left and
 * right sides, and how many faces it holds. On the tab bar, across the screen, all of them: the bar's straight top runs
 * under the whole row. On our bar's field (`field`), between its sides, so no face stands past it, where its flat cut
 * would hang over nothing; and only as many as the field's straight top holds, as its round ends drop away under a face
 * (`TEAM_PEEK_OVER_END`). A narrower phone shows fewer, the right hand always (`teamPeekers` puts it first).
 */
export function teamPeekSpan(width: number, field: boolean): { left: number; right: number; faces: number } {
  if (!field) return { left: 0, right: 0, faces: TEAM_PEEK_MAX };
  const room = width - 2 * BAR.side - BAR.field + 2 * TEAM_PEEK_OVER_END;
  let faces = TEAM_PEEK_MAX;
  while (faces > 1 && teamRowWidth(faces) > room) faces--;
  return { left: BAR.side, right: BAR.side, faces };
}

/**
 * Where a face of the row stands for a pull, as the conversation's face (`peekPose`): `y` down in its box and its
 * opacity. The middle one starts first; each step out starts `TEAM_PEEK_STEP` later and rises over the same stretch,
 * so the outermost (`lastRank`) arrives exactly at `PEEK_AT`, the moment the phone taps. Straight from the pull, no
 * spring. Reduced motion: none moves, each fades in where it arrives.
 */
export function teamFacePose(
  pull: number,
  rank: number,
  lastRank: number,
  reduced: boolean,
): { y: number; opacity: number } {
  "worklet";
  const span = PEEK_AT - lastRank * TEAM_PEEK_STEP;
  const t = Math.min(1, Math.max(0, (pull - rank * TEAM_PEEK_STEP) / span));
  if (reduced) return { y: PEEK_SIZE - PEEK_RISE, opacity: t };
  return { y: PEEK_SIZE - PEEK_RISE * t, opacity: Math.min(1, t * 2) };
}
