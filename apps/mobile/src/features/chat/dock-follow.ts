/**
 * The room the conversation keeps under its last message as the dock over it changes, and one thing moving the list at
 * a time. Pure, so its cases are tested without a screen.
 *
 * Two things move a conversation that rests at its end. The dock changing under it (a request over the field, a line
 * more in the field, the reply bar) slides it with a short ease on the UI thread; a row coming in or growing, the list
 * glides to by itself. Both at once pulled it two ways: the ease went past the end the glide had aimed at, the glide
 * took it back there, and it crept down again a second later. So a change of the dock that meets a glide, or that one
 * starts in the middle of, goes in at once and moves nothing: the glide aims at the new end, and is the only move.
 */

/** How a change of the dock goes into the list's room (`useListEnd`'s `move`). */
export type RoomMove =
  /** At once, the list with it: nobody sees it yet. */
  | "set"
  /** With a short ease, the list sliding along. */
  | "ease"
  /** At once, the list staying where it is: a glide takes it to its new end, or the person reads above it. */
  | "hold";

/** A height that differs by less is the same one laid out again (pt). */
const SAME = 0.5;
/** How far from its end a list resting there may be before it is taken for one left short of it (pt). */
export const END_SLACK = 2;
/**
 * How many frames a dock that shrank waits for before the list follows it. What left it often went into the
 * conversation (a request decided goes back to its message), and the row growing there says so a frame or two later:
 * the list went down after the dock and then up after the row.
 */
const SHRINK_FRAMES = 4;
/** When the list is looked at, after an ease and after a glide it shares the change with, and again while it glides (ms). */
const EASED_MS = 260;
const GLIDED_MS = 420;
const LOOK_AGAIN_MS = 120;
/** How many more times it is looked at while it moves: a list that never says it landed is let be. */
const LOOKS = 12;

export interface DockFollowDeps {
  /** Puts the height in the list's room, on the UI thread. */
  move: (height: number, how: RoomMove) => void;
  /** Tells the list its room now, before the UI thread's own word comes back: what it aims at counts it. */
  tell: (height: number) => void;
  /** The conversation has shown, at its place. */
  placed: () => boolean;
  /** The conversation is the screen in front. */
  focused: () => boolean;
  /** The person holds the list where it is: a finger on it, or a long message read from its top. */
  held: () => boolean;
  /** The list is at its end, or follows it. */
  atEnd: () => boolean;
  /** The list is on its way to its end, or starts on the next frame. */
  gliding: () => boolean;
  /**
   * The keyboard is on its way in or out, the list with it: on Android each of its frames puts the list at a place of
   * its own, and a glide sent meanwhile pulls it two ways.
   */
  keyboardMoves: () => boolean;
  /** How far the list is from its end (pt). */
  short: () => number;
  /** Takes the list on to its end. */
  toEnd: () => void;
  /** The list's destination, a number that changes with each new one (a drag, a send, a jump). */
  aim: () => number;
  /** `run` on the next frame, or after `ms`; what each returns calls it off. */
  frame: (run: () => void) => () => void;
  later: (run: () => void, ms: number) => () => void;
}

export interface DockFollow {
  /** The dock's height as last taken. */
  height: () => number;
  /** The dock is this tall now; nothing happens when it is as tall as before. */
  take: (height: number) => void;
  /** The list starts a glide to its end, before it takes its aim. */
  glides: () => void;
  /** Calls off what is still to come (the screen is gone). */
  stop: () => void;
}

export function createDockFollow(opening: number, deps: DockFollowDeps): DockFollow {
  let height = opening;
  // What is still to come of the last change: the wait before its ease, or the look at where it left the list.
  let cancel: (() => void) | null = null;
  // The last change is not in the list's room yet, or only a part of it: it waits, or eases in.
  let moving = false;
  // The destination of a list that followed its end as the dock changed: until it is looked at it follows it still,
  // whatever the list says meanwhile (one caught far from an end that moved at once stops following it).
  let owed: number | null = null;

  const stop = () => {
    cancel?.();
    cancel = null;
    moving = false;
  };
  const look = (aim: number, ms: number, again = LOOKS, typed = false) => {
    cancel = deps.later(() => {
      cancel = null;
      moving = false;
      const mine = deps.aim() === aim && !deps.held() && deps.focused();
      const typing = deps.keyboardMoves();
      // Once more after a keyboard that just stopped: how far the list is comes a moment after it.
      if (mine && again > 0 && (typed || typing || deps.gliding())) {
        look(aim, LOOK_AGAIN_MS, again - 1, typing);
        return;
      }
      owed = null;
      if (mine && deps.short() > END_SLACK) deps.toEnd();
    }, ms);
  };
  const ease = () => {
    moving = true;
    deps.move(height, "ease");
    look(deps.aim(), EASED_MS);
  };
  const share = () => {
    deps.move(height, "hold");
    deps.tell(height);
    look(deps.aim(), GLIDED_MS);
  };
  const wait = (frames: number, run: () => void) => {
    moving = true;
    cancel = deps.frame(() => {
      if (frames > 1) wait(frames - 1, run);
      else run();
    });
  };

  return {
    height: () => height,
    take(next) {
      const by = next - height;
      if (Math.abs(by) < SAME) return;
      const follows = !deps.held() && (deps.atEnd() || owed === deps.aim());
      stop();
      height = next;
      owed = null;
      if (!deps.placed()) {
        deps.move(next, "set");
        deps.tell(next);
        return;
      }
      // Under another screen the list keeps to its end by itself, and nobody is there to see it land.
      if (!deps.focused()) {
        deps.move(next, "ease");
        return;
      }
      if (!follows) {
        // Read above its end nothing moves, unless the end comes up past what is on screen.
        deps.move(next, by < 0 && deps.short() < -by ? "ease" : "hold");
        return;
      }
      owed = deps.aim();
      if (deps.gliding()) share();
      else if (by > 0) ease();
      else wait(SHRINK_FRAMES, ease);
    },
    glides() {
      if (!moving) return;
      stop();
      share();
    },
    stop,
  };
}
