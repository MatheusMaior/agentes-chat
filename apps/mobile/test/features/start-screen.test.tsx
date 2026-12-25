import { expect, test } from "bun:test";
import { ENG_ID, seedState, settle, show } from "../render";

const { router } = await import("expo-router");
const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { useComing } = await import("../../src/features/launch/launched");

test("the app that starts on a conversation has it in place under the opening, which waits for it", async () => {
  const state = seedState();
  for (const org of state.me?.organizations ?? []) org.start = { page: "channel", channelId: ENG_ID };
  const seen: string[] = [];
  function Opening() {
    seen.push(useComing() ? "waits" : "may go");
    return null;
  }
  const { push } = router;
  router.push = (to) => void seen.push(String(to));
  await show(
    <>
      <Opening />
      <ChatsScreen />
    </>,
    { state },
  );
  await settle(8);
  router.push = push;
  // The first is `show`'s own, which starts each drawing from the home screen.
  expect(seen).toEqual(["/", "may go", "waits", `/chat/${ENG_ID}?still=1`, "may go"]);
});
