import { expect, mock, test } from "bun:test";
import { join } from "node:path";
import { ORG_ID, phone, show } from "../render";

type ScreenOptions = (at: { route: { name: string } }) => Record<string, unknown>;
let optionsOf: ScreenOptions = () => ({});
const router = await import("expo-router");
const Stack = ({ screenOptions }: { screenOptions: ScreenOptions }) => {
  optionsOf = screenOptions;
  return null;
};
mock.module("expo-router", () => ({ ...router, Stack: Object.assign(Stack, { Screen: () => null }) }));

const { LIVE_SCREENS } = await import("../../src/features/live-files/logic");
const kinds = Object.values(LIVE_SCREENS).map((path) => path.slice(1));
const route = async (name: string) =>
  (await import(join(import.meta.dir, "../../app/(app)/(main,sheet)", `${name}.tsx`))).default;

test.each([...kinds, "slides-show/[id]", "slide-text/[id]", "slide-layout/[id]", "here/[id]"])(
  "%s opened by a link whose id isn't one lands on the Drive: the id names a file on the phone and an address",
  async (name) => {
    const Screen = await route(name);
    await show(<Screen />, { params: { id: "../../agents/ada" } });
    expect(phone.opened).toEqual(["/drive"]);
  },
);

test.each(kinds)("%s opened by a link to a message of its conversation opens it there", async (name) => {
  const Screen = await route(name);
  const [kind = ""] = name.split("/");
  await show(<Screen />, {
    params: { id: kind, m: "comment" },
    server: ({ artifacts }) => {
      const { get, upload } = artifacts;
      const file = upload(ORG_ID, new File(["x"], "plan"));
      artifacts.get = async (orgId) => {
        const conversation = { channelId: `${kind}-talk`, rootId: "root" };
        return { ...(await get(orgId, (await file).id)), id: kind, kind, conversation } as never;
      };
    },
  });
  expect(phone.opened).toEqual([`/chat/${kind}-talk?thread=root&m=comment`]);
});

test("what lays out below its bar never starts behind it, and a swipe at a slide's edge never leaves the show", async () => {
  const Screens = await route("_layout");
  await show(<Screens />);
  // Said to be opaque: with nothing said, iOS draws its own glass over the screen.
  const bar = (name: string) => {
    const { headerShown, headerTransparent } = optionsOf({ route: { name } });
    return headerShown ? (headerTransparent === false ? "above it" : "over the screen") : "none";
  };
  expect(bar("folder/[id]")).toBe("over the screen");
  for (const name of ["file/[id]", ...kinds, "slide-text/[id]", "slide-layout/[id]"])
    expect({ name, bar: bar(name) }).toEqual({ name, bar: "above it" });
  expect(bar("slides-show/[id]")).toBe("none");
  expect(optionsOf({ route: { name: "slides-show/[id]" } })).toMatchObject({ gestureEnabled: false });
});
