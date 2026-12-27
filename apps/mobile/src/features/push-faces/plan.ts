/**
 * Which faces the app saves for its pushes (ADR 0071, addendum of 2026-12-10): what to draw (new, or drawn from
 * something that changed) and what to delete (a person whose photo is gone, so the phone draws their initial). Pure,
 * so it is read the same on both platforms and in tests. Faces of agents and people not in the list (another
 * workspace's) stay: a push from them still finds theirs.
 */

/** A face's file is `<id>.png`: an id is letters, digits, `_` and `-`, as the server's `from.id` is. */
export const PUSH_FACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One face the list wants: `key` is what it is drawn from, null for nothing to save (a person with no photo). */
export interface WantedFace {
  id: string;
  key: string | null;
}

/**
 * How an agent's ring drawings are written: raised as they change (`ringNumbers`, or the commands in
 * src/agent/drawing-numbers.ts), here and in `RingArt` (RingFace.kt in modules/push-faces), which plays no other.
 */
export const RING_FORMAT = 3;

/** What an agent's face is drawn from: its look, and how its ring's drawings, saved with it, are written. */
export const agentFaceKey = (look: string) => `a${RING_FORMAT}|${look}`;

/** What a person's face is read from: their photo's address (a new photo has a new one). */
export const personFaceKey = (uri: string) => `p|${uri}`;

/** What to draw and what to delete, given what is saved (`drawn`: id → key) and what the list wants now. */
export function facesPlan(
  drawn: Readonly<Record<string, string>>,
  wanted: readonly WantedFace[],
): { draw: { id: string; key: string }[]; remove: string[] } {
  const draw: { id: string; key: string }[] = [];
  const remove: string[] = [];
  const seen = new Set<string>();
  for (const face of wanted) {
    if (!PUSH_FACE_ID.test(face.id) || seen.has(face.id)) continue;
    seen.add(face.id);
    const saved = Object.hasOwn(drawn, face.id) ? drawn[face.id] : undefined;
    if (face.key === null) {
      if (saved !== undefined) remove.push(face.id);
    } else if (saved !== face.key) {
      draw.push({ id: face.id, key: face.key });
    }
  }
  return { draw, remove };
}
