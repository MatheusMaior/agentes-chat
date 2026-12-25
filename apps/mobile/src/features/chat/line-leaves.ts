/**
 * How the working line leaves the end of the conversation. Pure, so its cases are tested without a screen.
 *
 * An agent's reply takes its line's place: what posts it ends its run, and both come in one render. The list counts
 * the reply's row only in the step after that render, though, and Android puts each step on screen by itself: with the
 * line gone in the first, the list was stopped short, the whole conversation dropped by the line's height in one
 * frame, and then it glided back up with the reply. So the line keeps its place until the list counts what came, gives
 * it up in that same step, and fades out where it stood, over what took its place (`WorkFooter`).
 *
 * With nothing to take it (an agent with nothing to say, one stopped) its room stays until the list has come down over
 * it (`passRoom`), and only then goes: taken away at once, it dropped the conversation the same way.
 */

/** The line on its way out. */
export interface LineLeft {
  /** How far the list's rows came past the place it stood in, which is where it fades out (pt). */
  risen: number;
  /** What they left free of its room, kept until the list has come down over it (pt). */
  room: number;
}

/**
 * The line, `height` tall, as the rows have added `risen` to the list since it started to leave. Its room only ever
 * shrinks (`was`): what it gave up stays given up. `still`: nothing moves, its room goes with it.
 */
export function lineLeft(height: number, risen: number, was: LineLeft | null = null, still = false): LineLeft {
  const free = still ? 0 : Math.max(0, height - Math.max(0, risen));
  return { risen, room: was ? Math.min(was.room, free) : free };
}

/** How long the line takes to fade out over what took its place, and when nothing of it is left (ms). */
export const LINE_FADES_MS = 120;
export const LINE_GONE_MS = 200;

/** How long a face the line let go of still counts as there: what came for it is drawn a moment later (ms). */
const FACE_LEFT_MS = 800;

/**
 * Whose face leads the working line, and whose led it until this step. On a page the line is the reply's own first
 * line before there are words, so a reply by that agent starts with the same face in the same place: it shows at once,
 * where any other row that comes in fades in, and the face never blinks.
 */
export function createLineFace(now: () => number = Date.now) {
  let leads: string | null = null;
  let led: string | null = null;
  let changed = 0;
  return {
    /** The agent at the head of the line now, null with no line or with one that shows someone else's work. */
    shows(id: string | null) {
      if (id === leads) return;
      led = leads;
      leads = id;
      changed = now();
    },
    has: (id: string | null) => id !== null && (id === leads || (id === led && now() - changed <= FACE_LEFT_MS)),
  };
}

export type LineFace = ReturnType<typeof createLineFace>;
