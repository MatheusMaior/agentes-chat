import type { ApiClient, ArtifactRef } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, fakeLiveOf, ORG_ID, withChatPrefs } from "../../test/fake-api";
import { views } from "./album";
import { lineOf } from "./open-page";

const ADA = { type: "agent", id: ADA_ID } as const;
const JOAO = { type: "person", id: "u-joao" } as const;
const ME = { type: "person", id: "u-walter" } as const;

/** Files as people send them: a lone document, several of every kind, a long name, a photo with files, my own, too many. */
export function filesConversation(channelStyle: "bubbles" | "comfortable") {
  let seeded: FakeState;
  return {
    state(state: FakeState) {
      seeded = withChatPrefs(state, { channelStyle });
      state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
      state.approvals = [];
      return state;
    },
    async prepare(api: ApiClient) {
      const live = fakeLiveOf.get(api);
      if (!live) throw new Error("Missing the fake live server");
      const made = async (kind: "document" | "spreadsheet" | "slides", title: string): Promise<ArtifactRef> => {
        const file = await live.addFile(ORG_ID, { kind, title, channelId: ENG_ID });
        return { id: file.id, version: 1, title };
      };
      const sent = async (name: string, contentType: string, bytes = 1200): Promise<ArtifactRef> => {
        const file = new File([new Uint8Array(bytes)], name, { type: contentType });
        const saved = await api.artifacts.upload(ORG_ID, file, { channelId: ENG_ID });
        return { id: saved.id, version: 1, title: name, name, contentType, size: bytes };
      };
      const photo = await sent("lake.png", "image/png");
      const thumb = api.artifacts.thumbUrl;
      api.artifacts.thumbUrl = (org, id, opts) =>
        id === photo.id ? `data:image/svg+xml;base64,${btoa(views.lake ?? "")}` : thumb(org, id, opts);
      const notes = await Promise.all(
        ["January", "February", "March", "April", "May", "June", "July", "August"].map((month) =>
          sent(`${month} notes.txt`, "text/plain", 900),
        ),
      );
      seeded.messages.push(
        lineOf("lone", ENG_ID, ADA, "The first draft is ready.", 14, {
          meta: { artifacts: [await made("document", "Launch plan")] },
        }),
        lineOf("kinds", ENG_ID, ADA, "Everything for the campaign, in one place.", 12, {
          meta: {
            artifacts: [
              await made("document", "Video scripts (the software that counts its days)"),
              await made("spreadsheet", "Publishing calendar"),
              await made("slides", "Client presentation"),
              await sent("final-script-v3_reviewed-by-the-legal-team_2026-12-18.docx", "application/msword", 84_000),
              await sent("final-artwork.zip", "application/zip", 380_000),
              { id: "gone", deleted: true },
            ],
          },
        }),
        lineOf("photo", ENG_ID, JOAO, "The cover and its brief", 9, {
          meta: {
            artifacts: [
              await sent("january-campaign-briefing.pdf", "application/pdf", 120_000),
              { ...photo, width: 720, height: 450 },
            ],
          },
        }),
        lineOf("mine", ENG_ID, ME, "My notes", 6, {
          meta: { artifacts: [await sent("captions.csv", "text/csv"), await made("document", "Notes")] },
        }),
        lineOf("many", ENG_ID, JOAO, "All the monthly notes", 2, { meta: { artifacts: notes } }),
      );
    },
  };
}
