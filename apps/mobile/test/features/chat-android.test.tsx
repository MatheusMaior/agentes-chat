import { expect, test } from "bun:test";
import { audio, phone } from "../native";

// Before anything of the app loads: some of it asks once which phone it is on.
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { controls, on, press, seedState, words } = await import("../render");
const { flickDown, heldOnGlide, letGo, message, openChat, pass, record, touchMic, voiceUploads, withHold, withVoice } =
  await import("../chat");

const sheets = () => on().queryAllByRole("dialog").length;

test('the "+"\'s next steps stack over it, a flick down goes back to it; the files picker waits for it to be gone', async () => {
  await openChat();
  await press("Attach and more");
  const plus = controls();
  expect(plus).toContain("File");
  for (const step of ["GIFs", "Remind me later"]) {
    await press(new RegExp(`^${step}`));
    await pass();
    expect(sheets()).toBe(2);
    await flickDown();
    expect(controls()).toEqual(plus);
  }
  let under = -1;
  phone.picks = new Proxy([], {
    get(files, key) {
      under = sheets();
      return Reflect.get(files, key);
    },
  });
  await press("File");
  await pass();
  expect(under).toBe(0);
});

test("a touch that lifted leaves the recorder ready: the next hold records with it, and not by readying it twice", async () => {
  const state = seedState();
  state.messages = [message({ body: "", meta: { voice: { clipId: "clip-1", durationMs: 3000 } } })];
  await withVoice({ state });
  const sent = voiceUploads();
  await (await touchMic()).lift();
  // While a voice message plays, only the hold itself asks for it.
  await press("Play");
  await pass();
  await record();
  await letGo();
  expect(words()).not.toContain("Couldn't open the microphone");
  expect([sent.length, audio.log.filter((what) => what === "ready").length]).toEqual([1, 1]);
});

test("a finger that lands on the conversation going by only stops it, and one about to stop answers", async () => {
  const state = withHold();
  await openChat({ state });
  expect(await heldOnGlide(state, null)).toEqual({ lifted: false, approvals: 0 });
  expect(await heldOnGlide(state, 200)).toEqual({ lifted: false, approvals: 0 });
  expect(await heldOnGlide(state, 0.5)).toEqual({ lifted: true, approvals: 1 });
});
