import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { field, press, pressAction, show, type } from "../render";

const { Platform } = await import("react-native");
const { haptics } = await import("../../src/ui/haptics");
// The system is read once, as the module loads.
const loaded = async (os: "ios" | "android") => {
  const { OS } = Platform;
  Object.assign(Platform, { OS: os });
  try {
    return (await import(`../../src/ui/Composer.tsx?${os}`)) as typeof import("../../src/ui/Composer");
  } finally {
    Object.assign(Platform, { OS });
  }
};

afterEach(() => mock.restore());

test.each([
  ["ios", 1],
  ["android", 0],
] as const)("%s: the send tap empties the field before the conversation takes the words", async (os, lights) => {
  const { Composer } = await loaded(os);
  const light = spyOn(haptics, "light");
  const firm = spyOn(haptics, "firm");
  const sent: unknown[] = [];
  const onSend = (text: string, how: string) => void sent.push([text, how, field("Message").value]);
  await show(<Composer placeholder="Message" onSend={onSend} />);
  await type("Message", "made up");
  await press("Send");
  await new Promise((r) => requestAnimationFrame(r));
  expect(sent).toEqual([["made up", "join", ""]]);
  expect(light).toHaveBeenCalledTimes(lights);
  // Held while an agent works, it stops the work: its own firm haptic, on both.
  await show(<Composer placeholder="Message" onSend={onSend} working={{}} />);
  await type("Message", "read this now");
  await pressAction("Send", "Hold to stop and send");
  await new Promise((r) => requestAnimationFrame(r));
  expect(sent.at(-1)).toEqual(["read this now", "now", ""]);
  expect(firm).toHaveBeenCalledTimes(1);
});
