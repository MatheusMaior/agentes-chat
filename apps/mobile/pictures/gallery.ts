import type { ApiClient } from "@agenteschat/client";
import { File } from "expo-file-system";
import { Image } from "react-native";
import { ORG_ID } from "../../web/test/fake-api";
import { rememberLocalCopy } from "../src/features/files/source";
import { uploadPart } from "../src/features/files/upload-part";
import { DESIGN_ID } from "./worlds";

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
