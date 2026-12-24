import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type babel from "@rolldown/plugin-babel";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/**
 * Every version the compiler and Babel are built from, and the options the preset is given. The lock names a patch
 * without what is in it. ci.yml's `react-compiler-` keys hash the same files.
 */
const tools = () => {
  const patches = readdirSync(join(ROOT, "patches")).sort();
  return ["bun.lock", "apps/web/vite.config.ts", ...patches.map((f) => `patches/${f}`)].map((f) => join(ROOT, f));
};

type Output = { code: string; map: unknown };

/** What an earlier build kept, or nothing when it kept none or the file is damaged. */
function kept(file: string): Output | undefined {
  try {
    const output = JSON.parse(readFileSync(file, "utf8"));
    if (typeof output.code === "string" && typeof output.map === "object") return output;
  } catch {}
}

/**
 * `plugin` with each file's output kept in `dir`, so a build compiles only what changed since the one that filled it.
 * CI's builds alone turn it on (REACT_COMPILER_CACHE in vite.config.ts). An output is found by everything it depends on:
 * the code, its path, the module type and `versions`. A finished build leaves only the outputs it used.
 */
export async function compileCache(plugin: ReturnType<typeof babel>, dir: string, versions = tools()) {
  const cached = await plugin;
  const transform = cached.transform;
  if (typeof transform !== "object") throw new Error("compileCache: the plugin has no transform to keep");
  const compile = transform.handler;
  const toolsHash = createHash("sha256");
  for (const file of versions) toolsHash.update(readFileSync(file));
  const version = toolsHash.digest("hex");
  const used = new Set<string>();
  mkdirSync(dir, { recursive: true });

  // On the plugin's own object: it sets its filter there once Vite's config is known.
  transform.handler = async function (code, id, options) {
    const key = JSON.stringify([version, process.env.NODE_ENV, relative(ROOT, id), options?.moduleType, code]);
    const name = createHash("sha256").update(key).digest("hex");
    const hit = kept(join(dir, name));
    const output = hit ?? (await compile.call(this, code, id, options));
    if (!hit && output) writeFileSync(join(dir, name), JSON.stringify(output));
    if (output) used.add(name);
    return output as Awaited<ReturnType<typeof compile>>;
  };
  cached.buildEnd = (error) => {
    if (!error) for (const name of readdirSync(dir)) if (!used.has(name)) rmSync(join(dir, name));
  };
  return cached;
}
