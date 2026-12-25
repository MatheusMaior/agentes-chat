import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as root from "../src";
import * as browser from "../src/browser";
import * as code from "../src/code";
import * as dashboards from "../src/dashboards";
import * as desktop from "../src/desktop";
import * as live from "../src/live";
import * as vaultHooks from "../src/vault/hooks";

test("the parts few screens open are re-exported by name, each of their values from the package's root", () => {
  const fromRoot = new Map(Object.entries<unknown>(root));
  for (const part of [browser, code, dashboards, desktop, live, vaultHooks]) {
    for (const [name, value] of Object.entries<unknown>(part))
      expect([name, fromRoot.get(name)]).toEqual([name, value]);
  }
});

test("no part few screens open is loaded whole at the root's first import", () => {
  const index = readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8");
  for (const part of ["./browser", "./code", "./dashboards", "./desktop", "./live", "./vault/hooks", "./vault/types"]) {
    expect(index).not.toMatch(new RegExp(`export \\* from "${part}(?:/index)?(?:\\.ts)?"`));
  }
});
