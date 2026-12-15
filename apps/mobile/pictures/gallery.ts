import type { ApiClient } from "@agenteschat/client";
import { Skia } from "@shopify/react-native-skia";
import { File, Paths } from "expo-file-system";
import { Image } from "react-native";
import { ENG_ID, ORG_ID } from "../../web/test/fake-api";
import { rememberLocalCopy } from "../src/features/files/source";
import { uploadPart } from "../src/features/files/upload-part";
import { DESIGN_ID, type World } from "./worlds";

/** Exercise paging, zoom and dismissal in the manual Simulator build using bundled files only. */
export async function demoGallery(api: ApiClient) {
  const attachments: string[] = [];
  for (const [name, asset] of [
    ["Cover.png", require("../../web/public/og.png")],
    ["Night.png", require("../assets/app-icons/night/preview.png")],
    ["Desktop.png", require("../../web/public/computer/desktop-rest.png")],
  ] as const) {
    const uri = Image.resolveAssetSource(asset)?.uri;
    if (!uri) throw new Error(`Missing Simulator asset: ${name}`);
    const part = uploadPart({ uri, name, type: "image/png" });
    // The real network reads bytes(). The in-memory uploader also reads File.size.
    Object.assign(part, { size: new File(uri).size });
    const file = await api.artifacts.upload(ORG_ID, part, { channelId: DESIGN_ID });
    rememberLocalCopy(ORG_ID, file.id, uri, file.version);
    attachments.push(file.id);
  }
  await api.chat.post(ORG_ID, DESIGN_ID, { body: "Ideas for the new cover", attachments });
}

/** The real thumbnail and viewer paths, with small, deterministic pictures even on an offline device. */
export async function drawGallery(
  api: ApiClient,
  { pictures, note, channelId = ENG_ID }: NonNullable<World["gallery"]>,
) {
  const ids: Record<string, string> = {};
  for (const [key, source] of Object.entries(pictures)) {
    const svg = Skia.SVG.MakeFromString(source);
    const surface = svg && Skia.Surface.MakeOffscreen(svg.width(), svg.height());
    if (!svg || !surface) throw new Error(`Could not draw ${key}`);
    surface.getCanvas().drawSvg(svg);
    const bytes = surface.makeImageSnapshot().encodeToBytes();
    const name = `${key}.png`;
    const image = new File(Paths.cache, name);
    await image.write(bytes);
    const part = uploadPart({ uri: image.uri, name, type: "image/png" });
    Object.assign(part, { size: bytes.length });
    const file = await api.artifacts.upload(ORG_ID, part, { channelId });
    rememberLocalCopy(ORG_ID, key, image.uri, file.version);
    rememberLocalCopy(ORG_ID, key, image.uri);
    ids[key] = file.id;
  }
  if (note) {
    const file = new File(Paths.cache, note.name);
    await file.write(note.text);
    const part = uploadPart({ uri: file.uri, name: note.name, type: "text/plain" });
    Object.assign(part, { size: file.size, text: () => file.text() });
    const uploaded = await api.artifacts.upload(ORG_ID, part, { channelId });
    rememberLocalCopy(ORG_ID, note.id, file.uri);
    ids[note.id] = uploaded.id;
  }
  return ids;
}
