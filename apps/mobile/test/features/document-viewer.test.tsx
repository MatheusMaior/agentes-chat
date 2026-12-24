import { expect, mock, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { controls, ORG_ID, press, settle, show, words } from "../render";

/** The files handed to the system's share sheet. */
const shared: string[] = [];
/** A PDF's copies made on the phone, and the files the system's renderer drew pages of. */
let copies = 0;
const pages: string[] = [];
mock.module("react-native-pdf-light", () => ({
  PdfUtil: { getPageSizes: async () => [{ width: 595, height: 842 }] },
  PdfView: (page: { source: string }) => {
    pages.push(page.source);
    return null;
  },
}));
const source = await import("../../src/features/files/source");
mock.module("../../src/features/files/source", () => ({
  ...source,
  pdfCopy: async (_api: unknown, _orgId: string, file: { title: string }) => `file:///cache/${++copies}-${file.title}`,
  shareFile: async (_api: unknown, _orgId: string, file: { title: string }) => shared.push(file.title),
}));
const { DocumentViewer } = await import("../../src/features/files/DocumentViewer");

/** A file of mine, seen by everyone or (`alone`) by me and the admins. */
async function open(alone: boolean, name = "notes.txt", type = "text/plain") {
  await show(<DocumentViewer id="notes" />, {
    server: (api) => {
      const access = { place: "edit" as const, users: [], roles: [], agents: "edit" as const, agentRows: [] };
      const { get, upload, setAccess } = api.artifacts;
      const file = upload(ORG_ID, new File(["Milk"], name, { type })).then((up) =>
        setAccess(ORG_ID, up.id, { ...access, workspace: alone ? "none" : "edit" }),
      );
      api.artifacts.get = async (orgId) => get(orgId, (await file).id);
    },
  });
}

test("a file's bar has its name, who sees a private one before what a narrow bar cuts, and what to do with it", async () => {
  await open(true);
  // No-break spaces: cut, the line loses what comes after, never half of who sees it.
  expect(words()).toMatch(/^notes\.txtOnly\u00a0you\u00a0and\u00a0admins · Text · 4\u00a0bytes · Walter/);
  await press("Send a copy");
  expect(shared).toEqual(["notes.txt"]);
  await press("More options");
  expect(controls()).toEqual(["Send a copy", "More options", "Download", "Share", "Copy text", "View in Drive"]);

  await open(false);
  expect(words()).toMatch(/^notes\.txtText · /);
});

test("a PDF is drawn from one copy on the phone, never from its link: the app coming back starts it over at no page", async () => {
  await open(false, "plan.pdf", "application/pdf");
  await act(async () => focusManager.setFocused(false));
  await act(async () => focusManager.setFocused(true));
  await settle();
  expect(new Set(pages)).toEqual(new Set(["file:///cache/1-plan.pdf"]));
});
