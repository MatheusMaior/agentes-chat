import { expect, test } from "bun:test";
import type { Artifact, ArtifactDetail, LivePresent } from "@agenteschat/client";
import { ATLAS_ID, on, seedState, show, words } from "../render";

const { DriveCard } = await import("../../src/features/drive/DriveCard");
const { FileRow } = await import("../../src/features/files/FileRow");
const { DeckPage } = await import("../../src/features/live-files/office/OfficePages");
const { PresentFaces } = await import("../../src/features/live-files/shared/HereFaces");

const FILE = {
  id: "f1",
  kind: "slides",
  title: "Plan",
  version: 1,
  createdBy: { type: "agent", id: ATLAS_ID },
  updatedAt: "2026-01-05T12:00:00.000Z",
  audience: { kind: "workspace" },
} as unknown as Artifact;
/** A file with an agent editing it, the person signed in, and people the workspace's directory doesn't have. */
const IN_IT: LivePresent[] = [
  { kind: "agent", id: ATLAS_ID, mode: "editing" },
  { kind: "person", id: "u-gone", mode: "viewing" },
  { kind: "agent", id: "a-gone", mode: "viewing" },
  { kind: "person", id: seedState().me?.user.id ?? "", mode: "viewing" },
];
const IN_IT_NOW = "In it now: Atlas, Person, Agent, and Walter";

test("who is in a file now is read out by name, all of them, where nothing beside the faces says it", async () => {
  await show(<PresentFaces ring="#fff" present={IN_IT} />);
  expect(on().getByRole("img", { name: IN_IT_NOW }).closest("[data-unread]")).toBeNull();
});

test.each([
  [
    "a file's row in a message",
    <FileRow key="row" name="Plan" meta="Presentation" icon="file" liveId="f1" onPress={() => {}} />,
    "Plan, Presentation",
  ],
  [
    "a file's card in the Drive",
    <DriveCard key="card" artifact={FILE} wide present={IN_IT} />,
    "Plan, Presentation, Atlas",
  ],
])("%s says who is in it in its own name: a screen reader never goes inside a button", async (_, ui, file) => {
  await show(ui, {
    server: (api) => {
      api.live = { ...api.live, presence: async () => ({ f1: IN_IT }) } as unknown as typeof api.live;
    },
  });
  const button = on().getByRole("button", { name: /^Plan, / });
  const said = button.getAttribute("aria-label") ?? "";
  expect(said).toStartWith(file);
  expect(said).toEndWith(`, ${IN_IT_NOW}`);
  expect(on(button).queryByRole("img", { name: IN_IT_NOW })).toBeNull();
});

test("an uploaded deck's slides are read out: their words are all the screen has", async () => {
  const text = { type: "text", x: 0, y: 0, w: 400, h: 100, text: [{ runs: [{ text: "Sales grew" }] }] };
  const deck = { theme: "paper", media: {}, slides: [{ elements: [text] }] };
  const detail = { id: "f1", kind: "file", title: "Plan.pptx", content: { kind: "file", name: "Plan.pptx" } };
  await show(<DeckPage detail={detail as unknown as ArtifactDetail} />, {
    server: (api) => {
      api.live = { ...api.live, officePreview: async () => ({ kind: "deck", deck }) } as unknown as typeof api.live;
    },
  });
  expect(words()).toContain("Sales grew");
  expect(on().getByText("Sales grew").closest('[aria-hidden="true"]')).toBeNull();
});
