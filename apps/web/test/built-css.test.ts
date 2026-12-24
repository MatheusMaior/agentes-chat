import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../../..");

test("no rule sets translate, rotate or scale beside transform: the build's minifier drops or merges them", async () => {
  const pairs: string[] = [];
  for (const dir of ["apps/web/src", "packages/ui/src", "apps/desktop/src"])
    for await (const file of new Glob("**/*.css").scan(join(ROOT, dir))) {
      const css = await Bun.file(join(ROOT, dir, file)).text();
      for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const props = [...(m[2] ?? "").matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((p) => p[1]);
        if (props.includes("transform") && props.some((p) => p === "translate" || p === "rotate" || p === "scale"))
          pairs.push(`${dir}/${file}: ${(m[1] ?? "").trim()}`);
      }
    }
  expect(pairs).toEqual([]);
});
