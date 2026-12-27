import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DEFAULT = "chat.agentes.app";

/** The config as `expo prebuild` resolves it with this environment: `app.config.ts` reads it once, as it loads. */
function resolve(env: { APP_ID?: string; APP_VARIANT?: string }) {
  const { APP_ID: _id, APP_VARIANT: _variant, ...rest } = process.env;
  const script = 'import config from "./app.config"; console.log(JSON.stringify(config({ config: {} })));';
  const run = Bun.spawnSync([process.execPath, "-e", script], { cwd: ROOT, env: { ...rest, ...env } });
  expect(run.stderr.toString()).toBe("");
  const text = run.stdout.toString();
  return { text, config: JSON.parse(text) };
}

describe("APP_ID, the app under another bundle id and package", () => {
  test("unset or empty (a workflow whose variable isn't set) is the default", () => {
    const { text, config } = resolve({});
    expect(config.ios.bundleIdentifier).toBe(DEFAULT);
    expect(config.android.package).toBe(DEFAULT);
    expect(resolve({ APP_ID: "" }).text).toBe(text);
  });

  test("set, nothing in the config keeps the default id", () => {
    const { text, config } = resolve({ APP_ID: "com.example.agentes" });
    expect(config.ios.bundleIdentifier).toBe("com.example.agentes");
    expect(config.android.package).toBe("com.example.agentes");
    expect(text).not.toContain(DEFAULT);
  });

  test("a variant's suffix goes after it", () => {
    const { config } = resolve({ APP_ID: "com.example.agentes", APP_VARIANT: "preview" });
    expect(config.ios.bundleIdentifier).toBe("com.example.agentes.preview");
    expect(config.android.package).toBe("com.example.agentes.preview");
  });
});
