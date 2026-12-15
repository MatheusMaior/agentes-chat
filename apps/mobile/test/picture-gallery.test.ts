import { expect, test } from "bun:test";
import { ALBUM_TILES, artifactRefs, messageAlbum } from "@agenteschat/client/lib/artifacts";
import { createFakeApi, ORG_ID, seedState } from "../../web/test/fake-api";
import { SHOTS } from "../pictures/screens";
import { DM_ADA_ID, WORLDS } from "../pictures/worlds";
import { artifactsOf } from "../src/features/chat/logic";
import { decodeFileList, isMediaFile } from "../src/features/files/logic";

test("the viewer opens every picture in the DM mosaic, starting on a long generated filename", async () => {
  const shots = SHOTS.filter((s) => s.world === "gallery");
  const viewer = shots.find((s) => s.path.startsWith("/images?"));
  const world = WORLDS.gallery;
  if (!viewer || !world?.gallery) throw new Error("Missing gallery shot or pictures");
  expect(world.gallery.channelId).toBe(DM_ADA_ID);
  expect(shots.some((s) => s.path === `/chat/${DM_ADA_ID}`)).toBe(true);
  const params = new URL(viewer.path, "https://example.com").searchParams;
  const pages = decodeFileList(params.get("files") ?? undefined);
  const seed = seedState();
  const api = createFakeApi(world.state?.(seed) ?? seed);
  const messages = await api.chat.messages(ORG_ID, DM_ADA_ID);
  const meta = messages.at(-1)?.meta;
  const album = messageAlbum(artifactsOf(meta), isMediaFile);
  expect(album?.tiles).toHaveLength(ALBUM_TILES);
  expect(album?.moreMedia).toBeGreaterThan(0);
  expect(album?.media.map(({ id }) => id)).toEqual(Object.keys(world.gallery.pictures));
  expect(pages).toEqual(artifactRefs(meta).map(({ id, version }) => ({ id, version, view: "image" })));
  expect(album?.tiles[Number(params.get("at"))]?.title).toMatch(/^image-\d{14}-\d+\.png$/);
});
