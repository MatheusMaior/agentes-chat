import { expect, test } from "bun:test";
import {
  onItsWay,
  roomShift,
  type ScrollOnItsWay,
  stillOnItsWay,
} from "react-native-keyboard-controller/src/components/KeyboardChatScrollView/useChatKeyboard/moves";

/**
 * What our patch adds to the keyboard library's chat list on Android (`patches/react-native-keyboard-controller`): the
 * keyboard and the field over the list change at once as one answers a message, and one of them moves it.
 */
const NEAR = 0.6;

/** A list that says where it is `late` commands after each one, moved by the same sums the library now does. */
function list(at: number, late = 2) {
  let way: ScrollOnItsWay | null = null;
  let now = 0;
  const sent: number[] = [];
  const says = () => (sent.length > late ? (sent[sent.length - 1 - late] ?? at) : at);
  const position = () => {
    way = stillOnItsWay(way, says(), now, NEAR);
    return way ? way.to : says();
  };
  return {
    position,
    command(to: number) {
      way = onItsWay(stillOnItsWay(way, says(), now, NEAR), says(), to, now);
      sent.push(to);
    },
    frame(ms = 16) {
      now += ms;
    },
    last: () => sent[sent.length - 1] ?? at,
  };
}

test("a room that eases in point by point is followed whole, however late the list says where it is", () => {
  for (const late of [0, 1, 2, 5]) {
    const chat = list(500, late);
    let room = 82;
    while (room < 115) {
      room += 1;
      chat.command(chat.position() + 1);
      chat.frame();
    }
    expect(chat.last()).toBe(533);
  }
});

test("the field's new line goes into the keyboard's own way up", () => {
  // The quoted message takes 33 while 300 of keyboard come up; the list was at 500 with a room of 82 under it.
  const steps = [0, 0.3, 0.6, 0.9, 1];
  const ends = steps.map((t) => 500 + 300 * t + roomShift(82, 82 + 33 * Math.min(1, t * 2), 0));
  expect(ends[0]).toBe(500);
  expect(ends[4]).toBe(833);
  // Always up: never back to where the keyboard found it.
  expect(ends.every((y, i) => i === 0 || y > (ends[i - 1] ?? 0))).toBe(true);
});

test("a change under the blank space kept on screen moves nothing, and past it only what shows", () => {
  expect(roomShift(82, 115, 300)).toBe(0);
  expect(roomShift(82, 320, 300)).toBe(20);
  expect(roomShift(320, 82, 300)).toBe(-20);
  expect(roomShift(115, 82, 0)).toBe(-33);
});

test("a scroll is on its way until the list gets there, and no longer once something else moves it", () => {
  const way = onItsWay(onItsWay(null, 100, 120, 0), 100, 140, 16);
  // An older word, and one stopped halfway by a range not there yet.
  expect(stillOnItsWay(way, 120, 32, NEAR)?.to).toBe(140);
  expect(stillOnItsWay(way, 131, 32, NEAR)?.to).toBe(140);
  // There, a pixel's rounding aside.
  expect(stillOnItsWay(way, 139.6, 48, NEAR)).toBeNull();
  // A finger took it back up, or a glide past.
  expect(stillOnItsWay(way, 60, 48, NEAR)).toBeNull();
  expect(stillOnItsWay(way, 260, 48, NEAR)).toBeNull();
  // One that never got there is let be: the next move starts from where the list is.
  expect(stillOnItsWay(way, 131, 1000, NEAR)).toBeNull();
});

test("turned back halfway, what the list still says of the way up is no move of its own", () => {
  const up = onItsWay(onItsWay(null, 100, 120, 0), 100, 140, 16);
  const back = onItsWay(up, 120, 110, 32);
  expect(stillOnItsWay(back, 140, 48, NEAR)?.to).toBe(110);
  expect(stillOnItsWay(back, 110, 64, NEAR)).toBeNull();
});
