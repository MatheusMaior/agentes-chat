import { expect, mock, test } from "bun:test";
import type { ApiClient, DriveFolder } from "@agenteschat/client";
import { convertFormDataAsync } from "../../node_modules/expo/src/winter/fetch/convertFormData";
import { disk } from "../disk";
import {
  asked,
  controls,
  GENERAL_ID,
  meWithRole,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  type,
  words,
} from "../render";

const PICKED = { uri: "file:///picked/plan.csv", name: "plan.csv", mimeType: "text/csv", size: 4 };
mock.module("expo-document-picker", () => ({
  getDocumentAsync: async () => ({ canceled: false, assets: [PICKED] }),
}));
const { router } = await import("expo-router");
/** Gone back to: what is above it leaves, where a push would put one more screen on it. */
const wentBack: unknown[] = [];
router.dismissTo = (to) => void wentBack.push(to);
const { default: FolderRoute } = await import("../../app/(app)/(main,sheet)/folder/[id]");
const { DriveScreen } = await import("../../src/features/drive/DriveScreen");
const { openInDrive } = await import("../../src/features/files/source");
const { uploadLocalFile } = await import("../../src/features/chat/send-files");

const folder = (id: string, name: string, parentId: string | null): DriveFolder => ({
  id,
  name,
  parentId,
  createdBy: { type: "person", id: "u-joao" },
  createdAt: "2026-01-05T12:00:00.000Z",
  updatedAt: "2026-01-05T12:00:00.000Z",
});
const FOLDERS = [
  folder("reports", "Reports", null),
  folder("year", "2026", "reports"),
  folder("contracts", "Contracts", null),
];
/** The Drive with its folders, "costs.csv" of mine in "Reports", seen by everyone or (`alone`) by me and the admins; `keeps`: not mine to delete. */
const drive = (id: string | null, { alone = false, state = seedState(), keeps = false } = {}) =>
  show(id ? <FolderRoute /> : <DriveScreen />, {
    params: id ? { id } : {},
    seed: false,
    state,
    server: (api) => {
      api.artifacts.folders = async () => FOLDERS;
      if (keeps) {
        const { page } = api.artifacts;
        api.artifacts.page = async (...args) => {
          const got = await page(...args);
          return { ...got, artifacts: got.artifacts.map((file) => ({ ...file, canDelete: false })) };
        };
      }
      const access = { place: "edit" as const, users: [], roles: [], agents: "edit" as const, agentRows: [] };
      void api.artifacts
        .upload(ORG_ID, new File(["1"], "costs.csv"), { folderId: "reports" })
        .then((file) => api.artifacts.setAccess(ORG_ID, file.id, { ...access, workspace: alone ? "none" : "edit" }));
    },
  });

const onlyReads = () => {
  const state = seedState();
  meWithRole(state, []);
  for (const role of state.roles ?? []) role.permissions = role.permissions.filter((p) => p !== "upload_files");
  return state;
};

/** A file sent as the request the app's own `fetch` makes of it: one it can't read fails here as there. */
async function sent(file: unknown) {
  const form = { entries: () => [["file", file]] } as unknown as FormData;
  return new TextDecoder().decode((await convertFormDataAsync(form, "cut")).body);
}
const AS_SENT = [
  "--cut",
  'content-disposition: form-data; name="file"; filename="plan.csv"',
  "content-type: text/csv",
  "",
  "a;b\n",
  "--cut--",
  "",
].join("\r\n");
/** Keeps what goes up, answered as any upload. */
const kept = (api: ApiClient) => {
  const files: unknown[] = [];
  const upload = api.artifacts.upload;
  api.artifacts.upload = async (orgId, file, options) => {
    files.push(file);
    return upload(orgId, new File([], file.name), options);
  };
  return files;
};

test("a folder shows what is in it and the way back up, and each opens", async () => {
  await drive("year");
  expect(words()).toContain("This folder is empty");
  expect(pressable("You, Acme")).toBeNull();
  await press("Reports");
  await press("Drive");
  expect(wentBack).toEqual([{ pathname: "/folder/[id]", params: { id: "reports" } }, { pathname: "/drive" }]);
  await drive("reports");
  expect(words()).toMatch(/costs\.csv.*Walter · /);
  expect(words()).not.toContain("Contracts");
  await press("2026");
  expect(phone.opened).toEqual([{ pathname: "/folder/[id]", params: { id: "year" } }]);
});

test("a file sent or a folder made with one open goes in it, never to the Drive's top", async () => {
  disk.set(PICKED.uri, new TextEncoder().encode("a;b\n"));
  const { state, api } = await drive("year");
  const files = kept(api);
  await press("Upload file");
  expect(asked(state, "artifacts.upload").at(-1)).toEqual([ORG_ID, "plan.csv", { folderId: "year" }]);
  expect(await sent(files[0])).toBe(AS_SENT);
  await press("Make a new file");
  await press("New folder");
  await type("New folder", "March");
  await press("Create");
  expect(asked(state, "artifacts.createFolder")).toEqual([[{ name: "March", parentId: "year" }]]);
});

test("a message's file goes up as a part the app's fetch can send", async () => {
  disk.set(PICKED.uri, new TextEncoder().encode("a;b\n"));
  const { api } = await drive(null);
  const { QueryClient } = await import("@tanstack/react-query");
  const files = kept(api);
  const file = { uri: PICKED.uri, name: PICKED.name, type: PICKED.mimeType };
  await uploadLocalFile(api, new QueryClient(), ORG_ID, { channelId: GENERAL_ID, threadId: null }, file);
  expect(await sent(files[0])).toBe(AS_SENT);
});

test("a file not everyone sees has a lock on its card, and the lock says who does", async () => {
  await drive("reports");
  expect(pressable("Only you and admins")).toBeNull();
  await drive("reports", { alone: true });
  expect(on().getByRole("button", { name: /^costs\.csv, .*Only you and admins/ })).toBeDefined();
  const before = words();
  expect(before).not.toContain("Only you and admins");
  await press("Only you and admins");
  expect(words()).toContain("Only you and admins");
  expect(phone.said).toEqual(["Only you and admins"]);
});

test("a long press on a file offers its actions, those that change it only to who may; Share opens who sees it", async () => {
  const { state } = await drive("reports");
  const file = await pressable(/^costs\.csv/);
  await press(file as HTMLElement, { hold: 1 });
  expect(controls()).toEqual(["Open", "Share", "Send a copy", "Rename", "Move to", "Move to trash"]);
  await press("Share");
  expect(phone.opened).toEqual([{ pathname: "/file-share", params: { id: expect.any(String) } }]);
  await press(pressable(/^costs\.csv/) as HTMLElement, { hold: 1 });
  await press("Move to trash");
  expect(asked(state, "artifacts.remove")).toEqual([]);
  await press("Move to trash");
  expect(asked(state, "artifacts.remove")).toHaveLength(1);
  const reader = onlyReads();
  await drive("reports", { state: reader, keeps: true });
  await press(pressable(/^costs\.csv/) as HTMLElement, { hold: 1 });
  expect(controls()).not.toContain("Rename");
  expect(controls()).not.toContain("Move to");
  expect(controls()).not.toContain("Move to trash");
});

test("a long press on a folder offers its actions, and it never moves into itself or a folder inside it", async () => {
  const { state } = await drive(null);
  expect(controls()).toContain("More actions for Reports");
  await press("Reports", { hold: 1 });
  expect(controls()).toEqual(["Open", "Rename", "Move to", "Delete folder"]);
  await press("Move to");
  expect(controls()).toEqual(["Drive", "Contracts"]);
  await press("Contracts");
  expect(asked(state, "artifacts.updateFolder")).toEqual([["reports", { parentId: "contracts" }]]);
  const reader = onlyReads();
  await drive(null, { state: reader });
  expect(controls()).not.toContain("More actions for Reports");
  await press("Reports", { hold: 1 });
  expect(controls()).toEqual(["Open"]);
});

test("a file shown in the Drive from its viewer leaves the viewer and is the one marked there", async () => {
  await drive(null);
  expect(pressable("You, Acme")).not.toBeNull();
  await openInDrive(ORG_ID, { id: "costs", shownVersion: 1, version: 1 });
  expect([phone.back, phone.opened]).toEqual([1, [{ pathname: "/drive", params: { artifact: "costs" } }]]);
});
