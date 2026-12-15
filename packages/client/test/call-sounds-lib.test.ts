import { describe, expect, test } from "bun:test";
import { callSoundsBetween, ringsBack } from "../src/lib/call-sounds";
import { soundGroupOf, soundsOffOf } from "../src/lib/sounds";

const room = (status: string, ...ids: string[]) => ({ status, members: ids.map((identity) => ({ identity })) });
const ME = "u:me";

describe("callSoundsBetween", () => {
  test("joining plays the call's start once, never a join for each one already there", () => {
    expect(
      callSoundsBetween(room("connecting", ME, "a:ada", "u:maya"), room("connected", ME, "a:ada", "u:maya"), ME),
    ).toEqual(["callStart"]);
    expect(callSoundsBetween(room("connected"), room("connected", ME, "a:ada"), ME)).toEqual([]);
  });

  test("a person and an agent coming and going each have their sound; my own never plays", () => {
    const before = room("connected", ME, "u:maya");
    expect(callSoundsBetween(before, room("connected", ME, "u:maya", "a:ada"), ME)).toEqual(["agentJoin"]);
    expect(callSoundsBetween(before, room("connected", ME, "u:maya", "u:walt"), ME)).toEqual(["personJoin"]);
    expect(callSoundsBetween(before, room("connected", ME), ME)).toEqual(["personLeave"]);
    expect(callSoundsBetween(room("connected", ME, "a:ada"), room("connected", ME), ME)).toEqual(["agentLeave"]);
  });

  test("leaving or the call ending plays its end; a reconnect is no end", () => {
    expect(callSoundsBetween(room("connected", ME), room("idle"), ME)).toEqual(["callEnd"]);
    expect(callSoundsBetween(room("connected", ME), room("ended", ME), ME)).toEqual(["callEnd"]);
    expect(callSoundsBetween(room("connected", ME), room("reconnecting", ME), ME)).toEqual([]);
    expect(callSoundsBetween(room("connecting"), room("idle"), ME)).toEqual([]);
  });
});

describe("ringsBack", () => {
  test("only a DM call I'm alone in rings back", () => {
    expect(ringsBack("dm", room("connected", ME), ME)).toBe(true);
    expect(ringsBack("dm", room("connected", ME, "a:ada"), ME)).toBe(false);
    expect(ringsBack("channel", room("connected", ME), ME)).toBe(false);
    expect(ringsBack("dm", room("connecting", ME), ME)).toBe(false);
  });
});

describe("sound groups", () => {
  test("call sounds have their own groups; everything else is messages", () => {
    expect(soundGroupOf("ring")).toBe("ringing");
    expect(soundGroupOf("agentJoin")).toBe("people");
    expect(soundGroupOf("unmute")).toBe("mic");
    expect(soundGroupOf("mention")).toBe("messages");
  });

  test("the kept list drops words it doesn't know", () => {
    expect(soundsOffOf("ringing,bogus,mic")).toEqual(["ringing", "mic"]);
    expect(soundsOffOf(null)).toEqual([]);
  });
});
