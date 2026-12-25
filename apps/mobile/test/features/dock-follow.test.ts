import { expect, test } from "bun:test";
import { createDockFollow, type DockFollowDeps } from "../../src/features/chat/dock-follow";

/**
 * The room under the conversation's last message as the dock over it changes: what moves the list in each case, step by
 * step on a clock of the test's own (a frame is 16 ms), written down as the list would hear it.
 */
function conversation(at: { opening?: number; end?: number } = {}) {
  let now = 0;
  const due: { at: number; run: () => void }[] = [];
  const said: string[] = [];
  const is = {
    placed: true,
    focused: true,
    held: false,
    atEnd: true,
    gliding: false,
    typing: false,
    short: at.end ?? 0,
    aim: 0,
  };
  const at_ = (ms: number, run: () => void) => {
    const job = { at: now + ms, run };
    due.push(job);
    return () => {
      const i = due.indexOf(job);
      if (i >= 0) due.splice(i, 1);
    };
  };
  const deps: DockFollowDeps = {
    move: (height, how) => said.push(`${how} ${height}`),
    tell: (height) => said.push(`tell ${height}`),
    placed: () => is.placed,
    focused: () => is.focused,
    held: () => is.held,
    atEnd: () => is.atEnd,
    gliding: () => is.gliding,
    keyboardMoves: () => is.typing,
    short: () => is.short,
    toEnd: () => said.push("to the end"),
    aim: () => is.aim,
    frame: (run) => at_(16, run),
    later: (run, ms) => at_(ms, run),
  };
  const follow = createDockFollow(at.opening ?? 82, deps);
  return {
    is,
    follow,
    /** What the list heard since the last look. */
    heard: () => said.splice(0),
    /** Lets time pass. */
    pass(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = due.filter((j) => j.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        due.splice(due.indexOf(next), 1);
        now = next.at;
        next.run();
      }
      now = until;
    },
    waiting: () => due.length,
  };
}

test("a dock that grows by itself slides the conversation at once", () => {
  const { follow, heard, pass, waiting } = conversation();
  follow.take(247);
  expect(heard()).toEqual(["ease 247"]);
  // Where it was left is looked at once, and the list was at its end.
  pass(2000);
  expect(heard()).toEqual([]);
  expect(waiting()).toBe(0);
});

test("the same height laid out again changes nothing", () => {
  const { follow, heard } = conversation();
  follow.take(82);
  follow.take(82.3);
  expect(heard()).toEqual([]);
});

test("a dock that shrinks waits a few frames before the conversation follows it", () => {
  const { follow, heard, pass } = conversation({ opening: 247 });
  follow.take(138);
  expect(heard()).toEqual([]);
  pass(48);
  expect(heard()).toEqual([]);
  pass(16);
  expect(heard()).toEqual(["ease 138"]);
});

test("a message and its request come in with one move, the message's", () => {
  // The list has a new row to go to as the dock grows: the room goes in at once and the glide counts it.
  const { follow, is, heard, pass } = conversation();
  is.gliding = true;
  follow.take(247);
  expect(heard()).toEqual(["hold 247", "tell 247"]);
  follow.glides();
  expect(heard()).toEqual([]);
  is.gliding = false;
  pass(2000);
  expect(heard()).toEqual([]);
});

test("a glide that starts while the dock eases takes the rest of the way in", () => {
  const { follow, is, heard, pass } = conversation();
  follow.take(247);
  pass(50);
  heard();
  is.gliding = true;
  follow.glides();
  expect(heard()).toEqual(["hold 247", "tell 247"]);
  // One more glide right after has nothing left to take in.
  follow.glides();
  expect(heard()).toEqual([]);
});

test("a request decided leaves the dock for its message: the list goes one way, not down and back up", () => {
  const { follow, is, heard, pass } = conversation({ opening: 247 });
  follow.take(138);
  pass(32);
  // Its card is back in the conversation, and the row that grew says so.
  is.gliding = true;
  follow.glides();
  expect(heard()).toEqual(["hold 138", "tell 138"]);
  is.gliding = false;
  pass(2000);
  expect(heard()).toEqual([]);
});

test("a message sent carries the field going back to one line", () => {
  const { follow, is, heard } = conversation({ opening: 126 });
  is.aim = 1;
  is.gliding = true;
  follow.take(82);
  expect(heard()).toEqual(["hold 82", "tell 82"]);
});

test("a list left short of its end goes on to it, once", () => {
  const { follow, is, heard, pass } = conversation();
  follow.take(247);
  heard();
  is.short = 24;
  // Caught far from an end that moved at once, the list may say it stopped following it: it did as the dock changed.
  is.atEnd = false;
  pass(2000);
  expect(heard()).toEqual(["to the end"]);
  // Its own glide there isn't one the dock has anything to say to.
  follow.glides();
  expect(heard()).toEqual([]);
});

test("while the list glides it is looked at again, not hurried", () => {
  const { follow, is, heard, pass } = conversation();
  is.gliding = true;
  is.short = 60;
  follow.take(247);
  heard();
  pass(600);
  expect(heard()).toEqual([]);
  is.gliding = false;
  is.short = 0;
  pass(2000);
  expect(heard()).toEqual([]);
  // One that never says it landed is let be in the end.
  is.gliding = true;
  follow.take(138);
  pass(60_000);
  expect(heard()).toEqual(["hold 138", "tell 138"]);
});

test("a keyboard on its way takes the list with it: nothing is sent until it has stopped", () => {
  // A swipe to answer: the field takes the quoted words, and the keyboard starts as the list is still easing.
  const { follow, is, heard, pass } = conversation();
  follow.take(115);
  expect(heard()).toEqual(["ease 115"]);
  is.typing = true;
  is.short = 180;
  pass(500);
  expect(heard()).toEqual([]);
  // Just stopped: how far the list is comes a moment later.
  is.typing = false;
  pass(100);
  expect(heard()).toEqual([]);
  is.short = 0;
  pass(2000);
  expect(heard()).toEqual([]);
});

test("a list the keyboard left short of its end goes on to it", () => {
  const { follow, is, heard, pass } = conversation();
  follow.take(115);
  is.typing = true;
  pass(400);
  heard();
  is.typing = false;
  is.short = 33;
  pass(2000);
  expect(heard()).toEqual(["to the end"]);
});

test("a finger, a hold or another destination calls off what was left", () => {
  for (const change of [{ held: true }, { aim: 7 }, { focused: false }]) {
    const { follow, is, heard, pass } = conversation();
    follow.take(247);
    heard();
    Object.assign(is, change, { short: 90 });
    pass(2000);
    expect(heard()).toEqual([]);
  }
});

test("two changes in a row are one thing followed", () => {
  // The first left the list short and it says it stopped following: the second still takes it along.
  const { follow, is, heard, pass } = conversation();
  follow.take(138);
  is.atEnd = false;
  is.short = 56;
  pass(40);
  follow.take(247);
  expect(heard()).toEqual(["ease 138", "ease 247"]);
  pass(2000);
  expect(heard()).toEqual(["to the end"]);
});

test("a dock that shrinks and grows back before the list moved leaves it where it ends", () => {
  const { follow, heard, pass } = conversation({ opening: 247 });
  follow.take(138);
  pass(20);
  follow.take(230);
  expect(heard()).toEqual(["ease 230"]);
});

test("nothing moves under someone reading above the end", () => {
  const { follow, is, heard, pass } = conversation({ end: 900 });
  is.atEnd = false;
  follow.take(247);
  expect(heard()).toEqual(["hold 247"]);
  follow.take(138);
  expect(heard()).toEqual(["hold 138"]);
  pass(2000);
  expect(heard()).toEqual([]);
  // Read near the end, a dock that shrinks brings the end up past the last words on screen: they follow it.
  is.short = 30;
  follow.take(82);
  expect(heard()).toEqual(["ease 82"]);
  pass(2000);
  expect(heard()).toEqual([]);
});

test("a finger on the list keeps it still, at its end too", () => {
  const { follow, is, heard } = conversation();
  is.held = true;
  follow.take(247);
  expect(heard()).toEqual(["hold 247"]);
});

test("before the conversation shows, the dock's height is there at once and the list knows it", () => {
  const { follow, is, heard, pass } = conversation();
  is.placed = false;
  follow.take(247);
  follow.take(138);
  expect(heard()).toEqual(["set 247", "tell 247", "set 138", "tell 138"]);
  pass(2000);
  expect(heard()).toEqual([]);
});

test("under another screen the list keeps to its end with no move of its own", () => {
  const { follow, is, heard, pass } = conversation();
  is.focused = false;
  is.short = 40;
  follow.take(247);
  expect(heard()).toEqual(["ease 247"]);
  pass(2000);
  expect(heard()).toEqual([]);
});

test("a screen that is gone has nothing left to do", () => {
  const { follow, heard, pass, waiting } = conversation({ opening: 247 });
  follow.take(138);
  follow.stop();
  expect(waiting()).toBe(0);
  pass(2000);
  expect(heard()).toEqual([]);
});
