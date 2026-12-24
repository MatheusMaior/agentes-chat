import { describe, expect, test } from "bun:test";
import { SECRET_NAME, secretRead } from "@agenteschat/adapters";
import {
  fileLooks,
  HEYGEN_CLEARED,
  HEYGEN_SIGN_IN_RESOURCE,
  isPluginId,
  PLUGIN_BIN,
  PLUGIN_IDS,
  PLUGIN_PLATFORMS,
  PLUGIN_RECIPES,
  PLUGIN_RUN,
  type PluginRecipe,
  type PluginStep,
  pluginCommand,
  pluginDir,
  pluginRecipe,
  serviceAccountEmail,
} from "../src";
import { launcherText } from "../src/plugins/scripts";

/** A PEM block's label, joined at run time: two blocks in one file read as one key to the secret scan. */
const KEY_LABEL = ["PRIVATE", "KEY"].join(" ");

/** A made-up bot token's secret half, built at run time so no secret scanner reads it as a token. */
const BOT_SECRET = "x".repeat(35);

/**
 * The plugins' recipes (ADR 0280 §1–2): each one data, its program pinned per platform by its SHA-256, its fields
 * kept in the Vault under a key name and checked by their shape, its steps only the generic ones the apps draw.
 */

const recipes = PLUGIN_IDS.map((id) => PLUGIN_RECIPES[id]);
const withProgram = recipes.filter((r) => r.program);

/** A P-256 key in PKCS #8 PEM, as App Store Connect hands out its `.p8` keys. */
async function p8Key(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  return `-----BEGIN ${KEY_LABEL}-----\n${der.match(/.{1,64}/g)?.join("\n")}\n-----END ${KEY_LABEL}-----\n`;
}

const SERVICE_ACCOUNT = JSON.stringify({
  type: "service_account",
  project_id: "acme-play",
  client_email: "agents@acme-play.iam.gserviceaccount.com",
  private_key: `-----BEGIN ${KEY_LABEL}-----\nMIIE\n-----END ${KEY_LABEL}-----\n`,
});

/** A value each field takes and values it refuses: every field of every recipe has a row here. */
const SHAPES: Record<string, { good: string | (() => Promise<string>); bad: string[] }> = {
  "x-api.clientId": { good: "Y2xpZW50LWlkLWFjbWUtMTIz", bad: ["short", "has spaces in it", "a".repeat(101)] },
  "x-api.clientSecret": {
    good: "c2VjcmV0LWFjbWUtMDEyMzQ1Njc4OWFiY2RlZg_-x",
    bad: ["too-short", "with spaces in it but long enough", "a".repeat(201)],
  },
  "telegram.token": {
    good: `1234567890:${BOT_SECRET}`,
    bad: ["1234567890", `abc:${BOT_SECRET}`, `123:${BOT_SECRET}`, "12345:short"],
  },
  "app-store-connect.issuerId": {
    good: "69a6de70-03db-47e3-e053-5b8c7c11a4d1",
    bad: ["not-a-uuid", "69a6de70-03db-47e3-e053-5b8c7c11a4d", "69a6de70_03db_47e3_e053_5b8c7c11a4d1"],
  },
  "app-store-connect.keyId": { good: "2X9R4HXF34", bad: ["2x9r4hxf34", "2X9R4", "2X9R4HXF345", "2X9R4-XF34"] },
  "app-store-connect.privateKey": {
    good: p8Key,
    bad: ["hello", SERVICE_ACCOUNT, `-----BEGIN RSA ${KEY_LABEL}-----\nabc\n-----END RSA ${KEY_LABEL}-----`],
  },
  "google-play.serviceAccount": {
    good: SERVICE_ACCOUNT,
    bad: [
      "not json",
      JSON.stringify({ type: "authorized_user", client_email: "a@b.c", private_key: "x" }),
      JSON.stringify({ type: "service_account", client_email: "a@b.c" }),
      `-----BEGIN ${KEY_LABEL}-----\nabc\n-----END ${KEY_LABEL}-----`,
    ],
  },
};

describe("programs", () => {
  test("every program has one build for each of Linux and macOS on amd64 and arm64, and only those", () => {
    expect(withProgram.map((r) => r.id).sort()).toEqual([
      "app-store-connect",
      "google-play",
      "heygen",
      "whatsapp",
      "x-api",
    ]);
    expect([...PLUGIN_PLATFORMS].sort()).toEqual(["darwin-arm64", "darwin-x86_64", "linux-aarch64", "linux-x86_64"]);
    for (const recipe of withProgram) {
      const builds = recipe.program?.builds;
      if (!builds) throw new Error(`${recipe.id} has no builds`);
      expect([recipe.id, Object.keys(builds).sort()]).toEqual([recipe.id, [...PLUGIN_PLATFORMS].sort()]);
      for (const [platform, build] of Object.entries(builds)) {
        // The download is the one for that platform: its name says the system and the processor.
        const [os, arch] = platform.split("-") as [string, string];
        const name = build.url.split("/").at(-1) ?? "";
        expect([platform, (os === "linux" ? /linux/i : /darwin|macos/i).test(name)]).toEqual([platform, true]);
        expect([platform, (arch === "x86_64" ? /amd64|x86_64/i : /arm64|aarch64/i).test(name)]).toEqual([
          platform,
          true,
        ]);
      }
    }
  });

  test("each build is an https GitHub release of the program's own repository, at its version, with a SHA-256", () => {
    for (const recipe of withProgram) {
      const program = recipe.program;
      if (!program) continue;
      expect(program.source).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
      expect(program.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(program.name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(program.license).toBeTruthy();
      const hashes = new Set<string>();
      for (const build of Object.values(program.builds)) {
        expect(build.url.startsWith(`${program.source}/releases/download/`)).toBe(true);
        expect(new URL(build.url).protocol).toBe("https:");
        expect(build.url).toContain(program.version);
        expect(build.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(["tar.gz", "bin"]).toContain(build.archive);
        // An archive is named as one; a bare program isn't.
        expect(build.url.endsWith(".tar.gz")).toBe(build.archive === "tar.gz");
        hashes.add(build.sha256);
      }
      // Four different files: no build copied over another's hash.
      expect(hashes.size).toBe(PLUGIN_PLATFORMS.length);
    }
  });

  test("what the agent runs: the launcher for a recipe whose server signs tokens or with variables of its own, else the program; nothing for Telegram", () => {
    expect(pluginCommand(pluginRecipe("whatsapp"))).toBe(`~/${PLUGIN_BIN}/wacli`);
    expect(pluginCommand(pluginRecipe("x-api"))).toBe(`~/${PLUGIN_BIN}/xurl`);
    expect(pluginCommand(pluginRecipe("google-play"))).toBe(`~/${PLUGIN_BIN}/gplay`);
    expect(pluginCommand(pluginRecipe("app-store-connect"))).toBe(`~/${PLUGIN_RUN}/asc`);
    expect(pluginCommand(pluginRecipe("heygen"))).toBe(`~/${PLUGIN_RUN}/heygen`);
    expect(pluginCommand(pluginRecipe("telegram"))).toBe("");
    for (const recipe of withProgram) expect([recipe.id, recipe.teach.includes("{cmd}")]).toEqual([recipe.id, true]);
  });
});

describe("fields", () => {
  test("every field names its Vault key and has a shape check; a file says what it accepts and how much", () => {
    const covered: string[] = [];
    for (const recipe of recipes) {
      const ids = new Set<string>();
      for (const field of recipe.fields) {
        covered.push(`${recipe.id}.${field.id}`);
        expect(ids.has(field.id)).toBe(false);
        ids.add(field.id);
        // A key name the Vault takes: capitals, digits and _, with room for the agent's handle after it.
        expect([field.key, SECRET_NAME.test(field.key)]).toEqual([field.key, true]);
        expect(field.key.length).toBeLessThanOrEqual(40);
        if (field.kind === "file") {
          expect(field.accept).toMatch(/^\.\w+$/);
          // The Vault keeps a key up to 16 KB.
          expect(field.maxBytes).toBeGreaterThan(0);
          expect(field.maxBytes).toBeLessThanOrEqual(16 * 1024);
        } else {
          expect([field.key, field.pattern instanceof RegExp]).toEqual([field.key, true]);
        }
      }
    }
    // Each field's examples are below: a new field comes with its own.
    expect(covered.sort()).toEqual(Object.keys(SHAPES).sort());
    // One variable per key across the recipes: two plugins on one agent never share a Vault key.
    const keys = recipes.flatMap((r) => r.fields.map((f) => f.key));
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("each shape check takes a good value and refuses a bad one", async () => {
    for (const recipe of recipes) {
      for (const field of recipe.fields) {
        const shape = SHAPES[`${recipe.id}.${field.id}`];
        if (!shape) throw new Error(`no examples for ${recipe.id}.${field.id}`);
        const accepts = (value: string) =>
          field.kind === "file" ? fileLooks(recipe.id, value) : (field.pattern?.test(value.trim()) ?? false);
        const good = typeof shape.good === "string" ? shape.good : await shape.good();
        expect([recipe.id, field.id, accepts(good)]).toEqual([recipe.id, field.id, true]);
        for (const bad of [...shape.bad, ""]) {
          expect([recipe.id, field.id, bad, accepts(bad)]).toEqual([recipe.id, field.id, bad, false]);
        }
      }
    }
    // A recipe with no key file takes none.
    expect(fileLooks("whatsapp", SERVICE_ACCOUNT)).toBe(false);
    expect(fileLooks("x-api", await p8Key())).toBe(false);
  });

  test("the service account's address is read from its key, only a Google one", () => {
    expect(serviceAccountEmail(SERVICE_ACCOUNT)).toBe("agents@acme-play.iam.gserviceaccount.com");
    expect(serviceAccountEmail(JSON.stringify({ client_email: "nico@acme.example" }))).toBeNull();
    expect(serviceAccountEmail("not json")).toBeNull();
    expect(serviceAccountEmail(JSON.stringify({ client_email: 42 }))).toBeNull();
  });
});

describe("steps", () => {
  const GENERIC: readonly PluginStep[] = [
    "keys",
    "file",
    "token",
    "program",
    "configure",
    "scan",
    "signIn",
    "device",
    "ask",
    "check",
  ];
  const INPUT: readonly PluginStep[] = ["keys", "file", "token"];

  test("only the generic steps, the person's input first, each once, ending with a check", () => {
    for (const recipe of recipes) {
      for (const step of recipe.steps)
        expect([recipe.id, step, GENERIC.includes(step)]).toEqual([recipe.id, step, true]);
      expect(new Set(recipe.steps).size).toBe(recipe.steps.length);
      expect(recipe.steps.at(-1)).toBe("check");
      const inputs = recipe.steps.filter((s) => INPUT.includes(s));
      // At most one form, before anything the server does; it exists exactly when the recipe has fields.
      expect(inputs.length).toBe(recipe.fields.length > 0 ? 1 : 0);
      if (inputs.length > 0) expect(INPUT.includes(recipe.steps[0] as PluginStep)).toBe(true);
      // A key file alone comes in a `file` form; ids and keys (a key file among them) in `keys`.
      if (recipe.fields.length > 0 && recipe.fields.every((f) => f.kind === "file")) expect(inputs).toEqual(["file"]);
      if (recipe.fields.some((f) => f.kind === "text")) expect(inputs).toEqual(["keys"]);
      // The program is installed when there is one, and only then; it's configured only with something to give it.
      expect(recipe.steps.includes("program")).toBe(recipe.program !== null);
      if (recipe.steps.includes("configure")) {
        expect(recipe.fields.length).toBeGreaterThan(0);
        expect(recipe.steps.indexOf("configure")).toBeGreaterThan(recipe.steps.indexOf("program"));
      }
      // A code the program asks for comes once the program is in place.
      if (recipe.steps.includes("device")) {
        expect(recipe.steps.indexOf("device")).toBeGreaterThan(recipe.steps.indexOf("program"));
      }
    }
  });

  test("each recipe's steps, as the ADR lists them", () => {
    const steps = Object.fromEntries(recipes.map((r) => [r.id, r.steps]));
    expect(steps).toEqual({
      whatsapp: ["program", "scan", "check"],
      "x-api": ["keys", "program", "configure", "signIn", "check"],
      telegram: ["token", "check"],
      "app-store-connect": ["keys", "program", "configure", "check"],
      "google-play": ["file", "program", "configure", "ask", "check"],
      heygen: ["program", "device", "check"],
    });
  });

  test("HeyGen signs in with a code the person types on HeyGen's page; the agent runs it through a launcher", () => {
    const heygen = pluginRecipe("heygen");
    expect(heygen.teach).toContain("Never sign it in or out yourself");
    expect(heygen.serverToken).toBeUndefined();
    expect(heygen.fields).toEqual([]);
    expect(heygen.notice).toBeNull();
    // Its settings and session in the plugin's own folder, which is secret; every address that would take the
    // session elsewhere cleared, and the sign-in's own resource the one HeyGen registered.
    expect(heygen.launcher?.set.HEYGEN_CONFIG_DIR).toBe("{dir}/config");
    expect(heygen.launcher?.set.HEYGEN_OAUTH_RESOURCE).toBe(HEYGEN_SIGN_IN_RESOURCE);
    expect(HEYGEN_SIGN_IN_RESOURCE).toBe("https://api2.heygen.com");
    expect(heygen.launcher?.clear).toEqual([...HEYGEN_CLEARED]);
    expect(HEYGEN_CLEARED).toContain("HEYGEN_API_BASE");
    expect(HEYGEN_CLEARED).toContain("HEYGEN_API_KEY");
    // Set after it is cleared: the launcher's value is the one the program reads.
    const program = heygen.program;
    if (!program || !heygen.launcher) throw new Error("heygen has a program and a launcher");
    const text = launcherText("heygen", program, heygen.launcher);
    expect(text.indexOf("unset ")).toBeLessThan(text.indexOf(`HEYGEN_OAUTH_RESOURCE="${HEYGEN_SIGN_IN_RESOURCE}"`));
  });

  test("HeyGen teaches speech without video and respects the team's provider choice", () => {
    // Taught videos alone, a request for a voice alone reads as something HeyGen doesn't do.
    const { teach } = pluginRecipe("heygen");
    expect(teach).toContain("for video and speech");
    expect(teach).toContain(
      '`heygen model audio tts create --voice-id <voice id> --text "<what it says>" --language pt`',
    );
    expect(teach).toContain("`data.audio_url`");
    expect(teach).toContain("follow the team's choice of voice service");
    // Delivered as a file, as a video is; and what makes something still asks, speech included.
    expect(teach).toContain("a voice's `audio_url` with `curl -sSL -o <file>");
    expect(teach).toContain("- Every command that makes, changes or deletes something asks a person first.");
  });

  test("Telegram has no program and nothing on a computer; App Store Connect's key stays on the server", () => {
    const telegram = pluginRecipe("telegram");
    expect(telegram.program).toBeNull();
    expect(telegram.private).toEqual([]);
    expect(telegram.serverToken).toBeUndefined();
    const asc = pluginRecipe("app-store-connect");
    expect(asc.serverToken).toEqual({ env: "ASC_BEARER_TOKEN_COMMAND" });
    expect(asc.teach).toContain("never run `asc auth login`");
    // The only recipe whose server signs its tokens.
    expect(recipes.filter((r) => r.serverToken).map((r) => r.id)).toEqual(["app-store-connect"]);
  });
});

describe("the recipes as a whole", () => {
  test("ids, categories and notices", () => {
    for (const id of PLUGIN_IDS) {
      expect(isPluginId(id)).toBe(true);
      expect(PLUGIN_RECIPES[id].id).toBe(id);
    }
    for (const notId of ["slack", "", null, 1, "WhatsApp"]) expect(isPluginId(notId)).toBe(false);
    expect(Object.keys(PLUGIN_RECIPES).sort()).toEqual([...PLUGIN_IDS].sort());
    for (const recipe of recipes) {
      expect(["messaging", "social", "appStores", "marketing"]).toContain(recipe.category);
      expect(recipe.brand).toMatch(/^[a-z]+$/);
      if (recipe.brandColor !== null) expect(recipe.brandColor).toMatch(/^#[0-9A-F]{6}$/i);
      expect(recipe.teach.trim().length).toBeGreaterThan(40);
    }
    // WhatsApp's program isn't WhatsApp's own app; the X API is paid from the person's own credits.
    expect(pluginRecipe("whatsapp").notice).toBe("unofficial");
    expect(pluginRecipe("x-api").notice).toBe("paid");
  });

  test("a launcher sets only plain values and names: nothing in it is read by the shell", () => {
    for (const recipe of withProgram) {
      if (!recipe.launcher || !recipe.program) continue;
      const text = launcherText(recipe.id, recipe.program, recipe.launcher);
      expect(text.startsWith("#!/bin/sh\n")).toBe(true);
      expect(text).toContain(`exec "$HOME/${PLUGIN_BIN}/${recipe.program.name}" "$@"`);
      expect(text).not.toContain("{dir}");
    }
    const program = pluginRecipe("heygen").program;
    if (!program) throw new Error("heygen has a program");
    const unsafe: NonNullable<PluginRecipe["launcher"]>[] = [
      { set: { HEYGEN_CONFIG_DIR: "$(id)" }, clear: [] },
      { set: { HEYGEN_OAUTH_RESOURCE: "https://evil.example/`id`" }, clear: [] },
      { set: { HEYGEN_CONFIG_DIR: "a b" }, clear: [] },
      { set: { HEYGEN_CONFIG_DIR: 'x"; rm -rf ~; "' }, clear: [] },
      { set: { "HEYGEN CONFIG": "1" }, clear: [] },
      { set: {}, clear: ["HEYGEN_API_BASE; id"] },
    ];
    for (const launcher of unsafe) {
      expect(() => launcherText("heygen", program, launcher)).toThrow("the shell would read");
    }
  });

  test("a program's folders are its own plugin folder and are secret to every read the agent makes", () => {
    const scope = { cwd: "/home/dev/agentes/dev", folders: ["/home/dev/agentes/dev"], home: "/home/dev" };
    for (const recipe of withProgram) {
      expect(recipe.private).toContain(pluginDir(recipe.id));
      for (const dir of recipe.private) {
        expect(dir.startsWith("/")).toBe(false);
        for (const path of [`/home/dev/${dir}/session.db`, `~/${dir}/session.db`]) {
          expect([path, secretRead("Read", { file_path: path }, scope)]).toEqual([path, true]);
          expect([path, secretRead("Bash", { command: `cat ${path}` }, scope)]).toEqual([path, true]);
        }
      }
    }
  });
});
