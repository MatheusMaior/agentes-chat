import { expect, mock, test } from "bun:test";
import type { ImageProps } from "expo-image";
import { useEffect, useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { settle, show } from "../render";

const drawn: ImageProps[] = [];
let pictures = 0;
const image = await import("expo-image");
mock.module("expo-image", () => ({
  ...image,
  Image: (props: ImageProps) => {
    drawn.push(props);
    useEffect(() => void pictures++, []);
    return null;
  },
}));
const { FrameView } = await import("../../src/features/browser/parts");

/** Its frames as they come: the same card, drawn again with each new one. */
function Page() {
  const [data, setData] = useState("Zmlyc3Q=");
  next = setData;
  return <FrameView frame={{ agentId: "ada", seq: 1, data, metadata: SIZE }} enabled={false} onInput={() => {}} />;
}
let next: (data: string) => void = () => {};
const SIZE = { deviceWidth: 1280, deviceHeight: 720 };

test("the live page's frames never blank between them, nor stay on the phone: one picture shows each, none is cached", async () => {
  await show(<Page />);
  act(() => next("c2Vjb25k"));
  await settle();
  // Each frame may be drawn more than once, as the picture's place is measured.
  const frames = drawn.map((p) => (p.source as { uri: string }).uri);
  expect(frames.filter((uri, i) => uri !== frames[i - 1])).toEqual([
    "data:image/jpeg;base64,Zmlyc3Q=",
    "data:image/jpeg;base64,c2Vjb25k",
  ]);
  expect(pictures).toBe(1);
  // A key of its own per frame empties the picture before the next one is decoded (Android).
  for (const p of drawn) expect(p).toMatchObject({ cachePolicy: "none", contentFit: "contain", transition: 0 });
  for (const p of drawn) expect(p.recyclingKey).toBeUndefined();
});
