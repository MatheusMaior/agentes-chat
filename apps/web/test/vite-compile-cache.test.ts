import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import { build, type Rolldown } from "vite";
import { compileCache } from "../vite-compile-cache";

const GREETING = `import { useState } from "react";
export function Greeting({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  return <button onClick={() => setOpen(!open)}>{open ? name : "Hello"}</button>;
}
`;
const PLAIN = `"use no memo";
export function Plain({ name }: { name: string }) {
  return <p>{name}</p>;
}
`;

test("a kept output is what a fresh compile gives, and only an unchanged file with the same tools reads it", async () => {
  const root = mkdtempSync(join(tmpdir(), "compile-cache-"));
  const [src, cache, tools] = [join(root, "src"), join(root, "cache"), join(root, "lock")];
  mkdirSync(src);
  const write = (name: string, code: string) => writeFileSync(join(src, name), code);

  /** One build: its files, and which sources went through the compiler. */
  async function run(cached = true) {
    const compiled: string[] = [];
    const compiler = babel({ presets: [reactCompilerPreset()] }).then((plugin) => {
      const transform = plugin.transform;
      if (typeof transform !== "object") throw new Error("the Babel plugin has no transform");
      const handler = transform.handler;
      transform.handler = function (code, id, options) {
        compiled.push(basename(id));
        return handler.call(this, code, id, options);
      };
      return plugin;
    });
    const built = (await build({
      root: src,
      configFile: false,
      logLevel: "silent",
      plugins: [cached ? compileCache(compiler, cache, [tools]) : compiler],
      build: {
        write: false,
        minify: false,
        sourcemap: true,
        lib: { entry: join(src, "main.tsx"), formats: ["es"] },
        rollupOptions: { external: /^react/ },
      },
    })) as Rolldown.RolldownOutput[];
    const files = built.flatMap(({ output }) => output.map((f) => (f.type === "chunk" ? [f.code, f.map] : [f.source])));
    return { compiled: compiled.sort(), files: JSON.stringify(files) };
  }

  try {
    write("main.tsx", `export { Greeting } from "./greeting";\nexport { Plain } from "./plain";\n`);
    write("greeting.tsx", GREETING);
    write("plain.tsx", PLAIN);
    writeFileSync(tools, "compiler 1");

    const fresh = await run(false);
    expect(fresh.files).toContain("react/compiler-runtime");
    const all = fresh.compiled;
    expect(all).toContain("greeting.tsx");
    expect(await run()).toEqual(fresh);
    const kept = readdirSync(cache).sort();
    expect(await run()).toEqual({ compiled: [], files: fresh.files });

    // Damaged entries: cut short, and whole JSON of another shape.
    for (const damage of ['{"code":"export', "null"]) {
      for (const name of kept) writeFileSync(join(cache, name), damage);
      expect(await run()).toEqual(fresh);
    }

    // A changed file is compiled again, alone, and its old output goes.
    write("greeting.tsx", GREETING.replace("Hello", "Welcome"));
    const changed = await run();
    expect(changed.compiled).toEqual(["greeting.tsx"]);
    expect(changed.files).toBe((await run(false)).files);
    expect(changed.files).not.toBe(fresh.files);
    expect(readdirSync(cache)).toHaveLength(kept.length);

    writeFileSync(tools, "compiler 2");
    expect((await run()).compiled).toEqual(all);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
