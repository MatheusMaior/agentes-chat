import { expect, spyOn, test } from "bun:test";
import { fakeUsageOverview } from "../../../web/test/fake-api";
import { manyUsageRows, usageFirstDay, usageRunsOut } from "../../../web/test/fakes/usage-overview";
import { motion, spokenActions } from "../native";
import {
  controls,
  type FakeState,
  meWithRole,
  on,
  phone,
  press,
  pressable,
  seedState,
  settle,
  show,
  words,
} from "../render";

const { UsageScreen } = await import("../../src/features/usage/UsageScreen");
const { UsageRecap } = await import("../../src/features/usage/UsageRecap");
const { posterPicture } = await import("../../src/features/usage/pictures");
const handoff = await import("../../src/features/share/handoff");

const open = async (change?: (state: FakeState) => void) => {
  const state = seedState();
  change?.(state);
  return await show(<UsageScreen opens="usage" />, { state });
};

/** What each picture was asked to say, in place of drawing it. */
function pictures() {
  const asked: Parameters<typeof posterPicture.png>[0][] = [];
  posterPicture.png = async (shot) => {
    asked.push(shot);
    return new Uint8Array([1, 2, 3]);
  };
  return asked;
}

test("who may add an AI is offered one when the plan runs out, anyone else only sees which account it is", async () => {
  await open(usageRunsOut);
  expect(words()).toContain("Will run out");
  // The page's own, and the one beside the warning.
  expect(controls().filter((c) => c === "Connect an AI")).toHaveLength(2);
  await open((state) => {
    usageRunsOut(state);
    meWithRole(state, []);
  });
  expect(controls()).not.toContain("Connect an AI");
  await press("See details");
  // Its own view: its limits now, and nothing to share of one account.
  expect(words()).toContain("Limits now");
  expect(pressable("Share")).toBeNull();
  expect(pressable("Accounts, ")).toBeNull();
});

test("a press leaves one agent alone on the page, another press gives the page back", async () => {
  await open();
  expect(words()).toContain("so far");
  // The fake month runs to today, so its numbers grow with the date.
  const { responses } = fakeUsageOverview(false);
  const everyone = `${responses.toLocaleString("en-US")} responses`;
  const ada = `${(responses * 0.8).toLocaleString("en-US")} responses`;
  await press("Ada");
  expect(controls().filter((c) => /^(Ada|Atlas), /.test(c))).toHaveLength(2);
  expect(words()).toContain(ada);
  expect(words()).not.toContain(everyone);
  await press("Ada");
  expect(words()).toContain(everyone);
});

test("a long list folds, and opens whole", async () => {
  await open((state) => void manyUsageRows(state));
  expect(words()).not.toContain("Jade");
  await press("See more");
  expect(words()).toContain("Jade");
});

test("the first day has no story to tell yet", async () => {
  await open(usageFirstDay);
  expect(words()).toContain("First day");
  expect(pressable("Share")).toBeNull();
  expect(pressable("Recap")).toBeNull();
});

test("Share: the picture picked, for where and saying what the person chose, goes to the phone's own sheet", async () => {
  const asked = pictures();
  await open();
  await press("Share");
  // Money stays out until it is asked for.
  expect(on().getByRole("switch", { name: "Dollar amount" }).getAttribute("aria-checked")).toBe("false");
  await press("Team");
  await press("Story");
  await press("Night");
  await press("Agent names");
  await press("Share");
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({
    id: "team",
    format: "story",
    look: { night: false, workspace: true, names: false, cost: false },
  });
  expect(phone.shared).toEqual([expect.stringMatching(/\/agentes-chat-\d{4}-\d\d-team\.png$/)]);
});

test("a member's pictures never offer an amount", async () => {
  await open((state) => meWithRole(state, []));
  await press("Share");
  expect(pressable("Workspace name")).not.toBeNull();
  expect(pressable("Dollar amount")).toBeNull();
});

test("Send to a conversation opens the one picked with the picture on its way, and nothing goes before", async () => {
  pictures();
  const handed = spyOn(handoff, "handShare");
  await open();
  await press("Share");
  await press("Send to a conversation");
  expect(handed).not.toHaveBeenCalled();
  await press("general");
  expect(handed).toHaveBeenCalledTimes(1);
  const sent = handed.mock.calls[0]?.[0];
  expect(sent?.files).toEqual([
    { uri: expect.any(String), name: expect.stringMatching(/-city\.png$/), type: "image/png" },
  ]);
  expect(phone.opened.at(-1)).toBe(`/chat/${sent?.channelId}`);
  handed.mockRestore();
});

test("Recap: its pictures turn, and the one on screen goes to be shared", async () => {
  await show(<UsageRecap period="last30" />);
  const picture = () => on().getByRole("slider");
  const turn = async (way: string) => {
    spokenActions.get(picture())?.run(way);
    await settle();
  };
  expect(picture().getAttribute("aria-label")).toStartWith("City: ");
  await turn("decrement");
  expect(picture().getAttribute("aria-label")).toStartWith("City: ");
  await turn("increment");
  await turn("increment");
  expect(picture().getAttribute("aria-label")).toMatch(/^Night shift: \d+ /);
  await press("Share this one");
  expect(on().getByRole("radio", { name: "Night shift" }).getAttribute("aria-checked")).toBe("true");
});

test("Recap: a picture's time runs only once it is drawn, and the last one stays", async () => {
  const { small } = posterPicture;
  const { less } = motion;
  motion.less = false;
  let draw = () => {};
  const drawing = new Promise<void>((done) => {
    draw = done;
  });
  posterPicture.small = async (...shot) => {
    await drawing;
    return await small(...shot);
  };
  try {
    await show(<UsageRecap period="last30" />);
    const said = () => on().getByRole("slider").getAttribute("aria-label");
    expect(said()).toStartWith("City: ");
    draw();
    // Here an animation is over as it starts: every picture's time passes, and the story stops on its last.
    for (let i = 0; i < 8; i++) await settle();
    expect(said()).not.toStartWith("City: ");
    expect(pressable("Play")).not.toBeNull();
  } finally {
    motion.less = less;
    posterPicture.small = small;
  }
});
