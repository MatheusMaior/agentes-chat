import { expect, test } from "bun:test";
import type { ApiClient, Skill } from "@agenteschat/client";
import { ADA_ID, meWithRole, phone, press, pressable, seedState, show, words } from "../render";
import { message } from "./fixtures";

const { OfferCard } = await import("../../src/features/ai/OfferCard");
const { openedFromCard, routeAgent } = await import("../../src/features/settings/install-from-card");

const LINK = "https://github.com/acme/skills/tree/main/release-notes";
const offer = (params: object) =>
  message({
    id: "m1",
    author: { type: "agent", id: ADA_ID },
    meta: { actionCard: { v: 1, kind: "install_skill", params: { why: "It writes release notes", ...params } } },
  });
const zip = { file: "file-1", name: "release notes.zip", skills: ["release-notes"] };

/** A plain member's workspace, with this skill in it. */
function member(skill?: Partial<Skill>) {
  const state = seedState();
  meWithRole(state, []);
  return {
    state,
    server: (api: ApiClient) => {
      api.skills.list = async () => (skill ? [skill as Skill] : []);
    },
  };
}

test.each([
  ["its link", { url: LINK }, LINK, `url=${encodeURIComponent(LINK)}`],
  ["its .zip", zip, "file-1", "file=file-1&name=release%20notes.zip"],
])("a member opens an offered skill by %s, kept for the agent that offered it", async (_, params, source, query) => {
  openedFromCard({ url: "", agentId: "" });
  await show(<OfferCard message={offer(params)} />, member());
  await press("Install");
  expect(phone.opened).toEqual([`/settings/skills/new?${query}&agent=${ADA_ID}`]);
  expect(routeAgent(source, ADA_ID)).toBe(ADA_ID);
  // The card opened this one alone: another link naming the agent turns nothing on for it.
  expect(routeAgent("https://github.com/acme/other", ADA_ID)).toBeUndefined();
});

test.each([
  ["its link", { url: LINK }, { sourceUrl: LINK }],
  ["its .zip", zip, { name: "release-notes" }],
])("already in the workspace by %s: a member reads that, with nothing to install", async (_, params, skill) => {
  await show(<OfferCard message={offer(params)} />, member(skill));
  expect(words()).toContain("Installed");
  expect(pressable("Install")).toBeNull();
});
