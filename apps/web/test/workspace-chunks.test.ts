import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { build } from "vite";
import { workspaceChunks } from "../vite-workspace-chunks";

const web = "/project/apps/web/src";
const drive = "/project/apps/web/public-drive.html";
const screen = "/project/apps/web/screen.html";
const link = `${web}/components/desktop/link.ts`;
const view = `${web}/components/live/slides/DeckView.tsx`;
const control = `${web}/components/Control.tsx`;
const route = `${web}/routes/org.$orgId.c.$channelId.tsx`;

function workspaceGroup() {
  const group = workspaceChunks([drive, screen]).find((g) => "debugName" in g && g.debugName === "workspace");
  if (!group?.test || !("minShareCount" in group) || typeof group.name !== "function")
    throw new Error("Missing workspace chunk");
  return { ...group, name: group.name, test: group.test };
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

const root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-chunks-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("the small modules most pages share come in one file, and no two files wait for each other", async () => {
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const long = JSON.stringify("x".repeat(20_000));
  const pages = Array.from({ length: 30 }, (_, i) => i);
  const smalls = [0, 1, 2, 3, 4, 5];
  const app = (name: string, text: string) => write(`apps/web/src/${name}.ts`, text);
  const kit = (name: string, text: string) => write(`packages/ui/src/${name}.ts`, text);
  const fromKit = (name: string) => `import { ${name} } from "../../../packages/ui/src/${name}";`;
  for (const i of smalls) {
    app(`app${i}`, `export const app${i} = [globalThis.app${i}];`);
    kit(`kit${i}`, `export const kit${i} = [globalThis.kit${i}];`);
  }
  // Small, but importing something big that imports a small one back.
  app("holder", `import { huge } from "./huge"; export const holder = [huge];`);
  app("huge", `import { app0 } from "./app0"; export const huge = [app0, ${long}];`);
  kit("both", "export const both = [globalThis.both];");
  // The start's: one the first page also loads, one the second.
  kit("boot", "export const boot = [globalThis.boot];");
  kit("early", "export const early = [globalThis.early];");
  // Page n uses the small modules up to n: each has pages of its own, so a file of its own unless grouped.
  for (const n of pages) {
    const used = smalls.filter((i) => i <= n);
    app(
      `page${n}`,
      `${used.map((i) => `import { app${i} } from "./app${i}"; ${fromKit(`kit${i}`)}`).join("\n")}
      import { holder } from "./holder"; ${fromKit("both")} ${n < 2 ? fromKit(n ? "boot" : "early") : ""}
      console.log(${n}, ${["early", "boot"][n] ?? "null"}, holder, both, ${used.map((i) => `app${i}, kit${i}`).join()});`,
    );
  }
  app(
    "main",
    `${["both", "boot", "early"].map(fromKit).join(" ")} console.log(both, boot, early); ${pages.map((n) => `if (globalThis.page === ${n}) import("./page${n}");`).join("\n")}`,
  );
  app("screen", `${fromKit("both")} console.log("screen", both);`);
  for (const name of ["main", "screen"])
    write(`apps/web/${name}.html`, `<script type="module" src="/src/${name}.ts"></script>`);

  const input = { main: join(root, "apps/web/main.html"), screen: join(root, "apps/web/screen.html") };
  const built = await build({
    configFile: false,
    root: join(root, "apps/web"),
    logLevel: "warn",
    build: {
      write: false,
      rollupOptions: { input, output: { codeSplitting: { groups: workspaceChunks([input.screen]) } } },
    },
  });
  if (!("output" in built)) throw new Error("Expected one build");
  const chunks = built.output.filter((o) => o.type === "chunk");
  const holding = (test: RegExp) =>
    chunks.map((c) => c.moduleIds.map((id) => basename(id, ".ts")).filter((m) => test.test(m))).filter((l) => l.length);
  const names = (kind: string) => smalls.map((i) => `${kind}${i}`);
  expect(holding(/^(app|kit)\d$/).map((l) => l.sort())).toEqual([[...names("app"), ...names("kit")]]);
  // The start's own two come together too, apart from the phone's.
  expect(holding(/^(boot|early|both)$/).map((l) => l.sort())).toEqual(
    expect.arrayContaining([["boot", "early"], ["both"]]),
  );

  const reached = (from: string) => {
    const files = new Set(chunks.find((c) => c.fileName === from)?.imports);
    for (const file of files) for (const dep of chunks.find((c) => c.fileName === file)?.imports ?? []) files.add(dep);
    return files;
  };
  for (const chunk of chunks) expect(reached(chunk.fileName).has(chunk.fileName)).toBe(false);
  // The phone's page loads none of it.
  const screen = chunks.find((c) => c.name === "screen")?.fileName ?? "";
  const phone = chunks.filter((c) => reached(screen).has(c.fileName)).flatMap((c) => c.moduleIds);
  expect(phone.map((id) => basename(id, ".ts")).filter((m) => /^(app|kit)\d$/.test(m))).toEqual([]);
});
