import { expect, mock, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import type { PastedImage } from "../../src/ui/EdgeBlur";
import { draft, holdUploads, openChat, pass, say } from "../chat";

type Anchor = { onPasteImage: (e: { nativeEvent: PastedImage }) => void };
let anchor: Anchor | null = null;
const edge = await import("../../src/ui/EdgeBlur");
mock.module("../../src/ui/EdgeBlur", () => ({
  ...edge,
  PasteAnchor: (props: Anchor) => {
    anchor = props;
    return null;
  },
}));

test("a picture pasted in the field waits there and goes with the message", async () => {
  const { api } = await openChat();
  const uploads = holdUploads(api);
  const image = { uri: "cache/image.png", name: "image.png", type: "image/png", size: 10, width: 3, height: 2 };
  await act(async () => anchor?.onPasteImage({ nativeEvent: image }));
  await pass();
  expect(uploads).toHaveLength(0);
  await say("see this");
  expect(draft()).toBe("");
  expect(uploads.map((u) => u.name)).toEqual(["image.png"]);
});
