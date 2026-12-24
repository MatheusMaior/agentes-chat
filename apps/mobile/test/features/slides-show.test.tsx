import { afterAll, expect, test } from "bun:test";
import { closeAllLiveRooms } from "@agenteschat/client";
import { initLiveDoc } from "@agenteschat/live";
import { addSlide, deleteSlides, slideIdsOf } from "@agenteschat/live/slides";
import { fakeLiveOf } from "../../../web/test/fake-api";
import { on, show, until } from "../render";

const { ShowScreen } = await import("../../src/features/live-files/slides/ShowScreen");

let socketTo: (url: string) => unknown = () => null;
const { WebSocket } = globalThis;
globalThis.WebSocket = function PhoneSocket(url: string) {
  return socketTo(url);
} as never;
afterAll(() => {
  closeAllLiveRooms();
  globalThis.WebSocket = WebSocket;
});

test("while slides are presented, a screen reader hears which slide it is, then the slide's own words", async () => {
  await show(<ShowScreen id="deck" at={null} follow={null} />, {
    server: (api) => {
      const server = fakeLiveOf.get(api)?.server;
      server?.addFile("deck", {
        kind: "slides",
        init: (doc) => {
          initLiveDoc(doc, "slides", {});
          deleteSlides(doc, slideIdsOf(doc), null);
          addSlide(doc, { layout: "title-body", title: "The plan", body: "Open in May" }, null);
          addSlide(doc, { layout: "title-only", title: "Questions" }, null);
        },
      });
      if (server) socketTo = server.socketFactory();
    },
  });
  const slides = () =>
    on()
      .getAllByRole("img")
      .map((slide) => slide.getAttribute("aria-label"));
  await until(() => expect(slides()).toEqual(["Slide 1 of 2\nThe plan\nOpen in May", "Slide 2 of 2\nQuestions"]));
});
