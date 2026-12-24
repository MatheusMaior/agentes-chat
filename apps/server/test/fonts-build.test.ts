import { expect, test } from "bun:test";
import path from "node:path";

/** The CI runners have Python; a developer's machine may not. */
const python = Bun.which("python3") ?? (process.env.CI ? "python3" : null);

test.skipIf(!python)("the image's font build tries a busy host again (ADR 0220)", () => {
  const run = Bun.spawnSync([python ?? "", "-I", path.join(import.meta.dir, "test_fonts_build.py")], {
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
  });
  if (run.exitCode !== 0) throw new Error(`${run.stdout}\n${run.stderr}`);
  expect(run.stderr.toString()).toMatch(/\nOK\n/);
});
