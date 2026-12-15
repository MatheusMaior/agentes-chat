import { expect, test } from "bun:test";
import { workspaceChunks } from "../vite-workspace-chunks";

const web = "/project/apps/web/src";
const drive = "/project/apps/web/public-drive.html";
const screen = "/project/apps/web/screen.html";
const link = `${web}/components/desktop/link.ts`;
const view = `${web}/components/live/slides/DeckView.tsx`;
const control = `${web}/components/Control.tsx`;
const route = `${web}/routes/org.$orgId.c.$channelId.tsx`;

function workspaceGroup() {
  const group = workspaceChunks([drive, screen]).find((g) => typeof g.name === "function");
  if (!group || typeof group.name !== "function") throw new Error("Missing workspace chunk");
  return { ...group, name: group.name };
}

test("only group shared startup modules, leaving split views and their dependencies lazy", () => {
  const group = workspaceGroup();
  expect(group.tags).toEqual(["$initial"]);
  expect(group.minShareCount).toBe(2);
  expect(group.includeDependenciesRecursively).toBe(false);
  expect(group.test.test(route)).toBe(true);
  expect(group.test.test(`${route}?tsr-split=component`)).toBe(false);
  expect(group.test.test("/project/packages/ui/src/index.ts")).toBe(false);
});

test("keep phone and public viewer dependencies separate, following shared imports once per build", () => {
  const { name } = workspaceGroup();
  const files = new Map([
    [drive, { importedIds: [`${web}/public-drive/main.tsx`], dynamicallyImportedIds: [] }],
    [`${web}/public-drive/main.tsx`, { importedIds: [], dynamicallyImportedIds: [view] }],
    [view, { importedIds: [control], dynamicallyImportedIds: [] }],
    [control, { importedIds: [view], dynamicallyImportedIds: [] }],
    [screen, { importedIds: [link], dynamicallyImportedIds: [] }],
  ]);
  let reads = 0;
  const graph = {
    getModuleInfo(id: string) {
      reads++;
      return files.get(id) ?? null;
    },
  };
  expect(name(route, graph)).toBe("workspace");
  const first = reads;
  for (const id of [link, view, control]) expect(name(id, graph)).toBeNull();
  expect(reads).toBe(first);
  expect(name(control, { getModuleInfo: () => null })).toBe("workspace");
});
