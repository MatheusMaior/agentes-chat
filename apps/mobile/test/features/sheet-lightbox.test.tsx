import { expect, mock, test } from "bun:test";
import { show, words } from "../render";

mock.module("../../src/features/lightbox/Lightbox", () => ({ Lightbox: () => "[lightbox]" }));
const { ConsultationScreen } = await import("../../src/features/chat/ConsultationScreen");

test("a sheet that shows messages has a lightbox of its own: the app's would open behind it", async () => {
  await show(<ConsultationScreen consultationId="question" channelId="channel" />);
  expect(words()).toContain("[lightbox]");
});
