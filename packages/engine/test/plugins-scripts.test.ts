import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HEYGEN_SIGN_IN_RESOURCE,
  heygenDeviceEnd,
  heygenDevicePrompt,
  PLUGIN_BIN,
  PLUGIN_IDS,
  PLUGIN_RECIPES,
  PLUGIN_RUN,
  type PluginId,
  type PluginProgram,
  pluginDir,
  pluginRecipe,
  pluginTokenUrl,
  whatsappEvents,
  whatsappSignInError,
  xCallbackUrl,
  xSignInPage,
} from "../src";
import {
  ascCheckScript,
  gplayCheckScript,
  gplayConfigureScript,
  heygenCheckScript,
  heygenLoginScript,
  installScript,
  loginStatusOf,
  loginStatusScript,
  markerOf,
  PLUGIN_CREDENTIAL,
  removeScript,
  serverTokenConfigureScript,
  shq,
  stopLoginScript,
  whatsappCheckScript,
  whatsappKeepScript,
  whatsappLoginScript,
  xCheckScript,
  xCodeScript,
  xConfigureScript,
  xLoginScript,
} from "../src/plugins/scripts";

/**
 * The scripts a plugin's install runs on the agent's computer (ADR 0280 §5): plain POSIX sh, each ending with an
 * `AGENTES_PLUGIN <word>` line the server reads. Their text is checked, and the ones that matter are run here with
 * `sh` in a home folder of their own: the program comes from a local file (`file://`) and the plugins' programs are
 * small stand-ins, so nothing leaves this machine.
 */

// These tests spawn shells, some waiting a second or two for a sign-in in the background.
setDefaultTimeout(30_000);

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const SH = Bun.which("sh") ?? "/bin/sh";
const hasCurl = Bun.which("curl") !== null;
/** HeyGen's sign-in runs on a terminal of its own (`script`): util-linux's on Linux, the BSD one on macOS. */
const hasScript = Bun.which("script") !== null;

/** An empty home folder for one test, with its own temporary folder. */
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "agentes-plugin-test-"));
  made.push(dir);
  mkdirSync(join(dir, "tmp"));
  return dir;
}

/** Runs a script with `sh` as the agent would: its own home, the system's PATH (or `fakeBin` before it). */
async function run(script: string, h: string, env: Record<string, string> = {}, fakeBin?: string) {
  const path = `${fakeBin ? `${fakeBin}:` : ""}${process.env.PATH ?? "/usr/bin:/bin"}`;
  const proc = Bun.spawn([SH, "-c", script], {
    env: { PATH: path, HOME: h, TMPDIR: join(h, "tmp"), ...env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

/** Writes an executable file. */
function executable(path: string, text: string) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const modeOf = (path: string) => statSync(path).mode & 0o777;

/** A program as a recipe pins it, every platform's build the same local file (so it runs on any computer). */
function localProgram(name: string, file: string, archive: "bin" | "tar.gz", hash = sha256(file)): PluginProgram {
  const build = { url: `file://${file}`, sha256: hash, archive };
  return {
    name,
    version: "1.2.3",
    source: "https://github.com/acme/tool",
    license: "MIT",
    builds: { "linux-x86_64": build, "linux-aarch64": build, "darwin-x86_64": build, "darwin-arm64": build },
  };
}

/** A stand-in program that starts (`--version` answers). */
const STARTS = '#!/bin/sh\necho "tool 1.2.3"\n';

describe("the marker lines", () => {
  test("the last `AGENTES_PLUGIN <word> [rest]` line is what the script says", () => {
    expect(markerOf("downloading…\nAGENTES_PLUGIN installed\n")).toEqual({ word: "installed", rest: "" });
    expect(markerOf("AGENTES_PLUGIN started\nnoise\nAGENTES_PLUGIN checked 0\n")).toEqual({
      word: "checked",
      rest: "0",
    });
    expect(markerOf("AGENTES_PLUGIN unsupported SunOS-sparc  ")).toEqual({ word: "unsupported", rest: "SunOS-sparc" });
    // Only a line that starts with it: a program printing the word mid-line says nothing.
    expect(markerOf("echo AGENTES_PLUGIN installed\n  AGENTES_PLUGIN have")).toBeNull();
    expect(markerOf("")).toBeNull();
    expect(markerOf("AGENTES_PLUGINS installed")).toBeNull();
  });

  test("a sign-in's status: its output's size, its exit code once it ended, and the end of what it printed", () => {
    const running = loginStatusOf('SIZE 42\nEXIT \n---\n{"event":"qr_code"}\n\nAGENTES_PLUGIN status\n');
    expect(running).toEqual({ size: 42, exit: null, out: '{"event":"qr_code"}\n', none: false });
    const ended = loginStatusOf("SIZE 7\nEXIT 3\n---\nfailed\n\nAGENTES_PLUGIN status\n");
    expect(ended).toEqual({ size: 7, exit: 3, out: "failed\n", none: false });
    // macOS's `wc -c` pads the count: still read, or the next long-poll would return at once.
    expect(loginStatusOf("SIZE        42\nEXIT \n---\nx\n\nAGENTES_PLUGIN status\n").size).toBe(42);
    expect(loginStatusOf("AGENTES_PLUGIN none\n")).toEqual({ size: 0, exit: null, out: "", none: true });
    expect(loginStatusOf("garbage").exit).toBeNull();
  });

  test("every script ends saying what happened, and every one parses as POSIX sh", () => {
    const callback = xCallbackUrl("https://agentes.example");
    const scripts: [string, string][] = [
      ...PLUGIN_IDS.flatMap((id): [string, string][] => {
        const program = PLUGIN_RECIPES[id].program;
        return [
          ...(program
            ? ([[`install ${id}`, installScript(id, program, PLUGIN_RECIPES[id].launcher)]] as [string, string][])
            : []),
          [`status ${id}`, loginStatusScript(id, 10, 20)],
          [`stop ${id}`, stopLoginScript(id)],
          [`remove ${id}`, removeScript(id, program)],
        ];
      }),
      ["whatsapp login", whatsappLoginScript(null)],
      ["whatsapp login by phone", whatsappLoginScript("+55 11 99999-0000")],
      ["whatsapp check", whatsappCheckScript()],
      ["whatsapp keep", whatsappKeepScript()],
      ["x configure", xConfigureScript(callback)],
      ["x login", xLoginScript(callback)],
      ["x code", xCodeScript(`${callback}?state=a'b&code=c`)],
      ["x check", xCheckScript()],
      ["asc configure", serverTokenConfigureScript(pluginRecipe("app-store-connect"), "https://agentes.example/t")],
      ["asc check", ascCheckScript()],
      ["gplay configure", gplayConfigureScript()],
      ["gplay check", gplayCheckScript()],
      ["heygen sign in", heygenLoginScript()],
      ["heygen check", heygenCheckScript()],
    ];
    for (const [name, script] of scripts) {
      const parsed = Bun.spawnSync([SH, "-n", "-c", script]);
      expect([name, parsed.exitCode, parsed.stderr.toString()]).toEqual([name, 0, ""]);
      // Made private to the agent's user before anything is written.
      expect([name, script.startsWith("set -u\numask 077\n")]).toEqual([name, true]);
    }
    for (const [name, script] of scripts.filter(([n]) => n !== "whatsapp keep")) {
      expect([name, /echo "AGENTES_PLUGIN \w+[^"]*"$/.test(script.trim().split("\n").at(-1) ?? "")]).toEqual([
        name,
        true,
      ]);
    }
  });

  test("a WhatsApp sync we ask for ends by itself, and never shows the person as available", () => {
    const asked = `${whatsappKeepScript()}\n${JSON.stringify(pluginRecipe("whatsapp"))}`;
    const syncs = [...asked.matchAll(/wacli"? (sync [^`>]*)/g)].map((m) => m[1] ?? "");
    const ours = syncs.filter((s) => !s.includes("--follow"));
    expect(ours).toHaveLength(2);
    for (const sync of ours) expect(sync).toMatch(/^sync --once --presence-mode quiet /);
  });

  test("a shell word for any text: quotes and expansions stay as written", async () => {
    const h = home();
    const text = `it's $HOME and \`date\` "quoted" \\ back`;
    const r = await run(`printf '%s' ${shq(text)}`, h);
    expect(r.stdout).toBe(text);
  });
});

describe("installing the program", () => {
  test("the recipes' scripts check each build's SHA-256 and place the program in the plugins' own folder", () => {
    for (const id of PLUGIN_IDS) {
      const program = PLUGIN_RECIPES[id].program;
      if (!program) continue;
      const script = installScript(id, program, PLUGIN_RECIPES[id].launcher);
      for (const build of Object.values(program.builds)) {
        expect(script).toContain(`u=${shq(build.url)}; s=${shq(build.sha256)}`);
      }
      expect(script).toContain('[ "$h" = "$s" ] || { echo "AGENTES_PLUGIN checksum"; exit 7; }');
      expect(script).toContain(`B="$HOME/${PLUGIN_BIN}"`);
      expect(PLUGIN_BIN).toBe(".local/share/agentes-plugins/bin");
      // Nothing goes where a person keeps their own programs.
      expect(script).not.toContain("$HOME/.local/bin");
      expect(script).not.toContain("/usr/local/bin");
      expect(script).toContain(`mv -f "$B/.${program.name}.new" "$B/${program.name}"`);
    }
  });

  test.skipIf(!hasCurl)("a build whose SHA-256 matches is installed; installing again finds it there", async () => {
    const h = home();
    const file = join(h, "dl", "wacli");
    executable(file, STARTS);
    const program = localProgram("wacli", file, "bin");
    const first = await run(installScript("whatsapp", program), h);
    expect(markerOf(first.stdout)).toEqual({ word: "installed", rest: "" });
    expect(first.exitCode).toBe(0);
    const placed = join(h, PLUGIN_BIN, "wacli");
    expect(readFileSync(placed, "utf8")).toBe(STARTS);
    expect(modeOf(placed)).toBe(0o755);
    expect(readFileSync(join(h, pluginDir("whatsapp"), "version"), "utf8")).toBe("1.2.3");
    // The plugin's own folder is the agent's alone.
    expect(modeOf(join(h, pluginDir("whatsapp")))).toBe(0o700);
    const again = await run(installScript("whatsapp", program), h);
    expect(markerOf(again.stdout)?.word).toBe("have");
  });

  test.skipIf(!hasCurl)("a build whose SHA-256 doesn't match is refused and nothing is placed", async () => {
    const h = home();
    const file = join(h, "dl", "wacli");
    executable(file, STARTS);
    const program = localProgram("wacli", file, "bin", "0".repeat(64));
    const r = await run(installScript("whatsapp", program), h);
    expect(markerOf(r.stdout)?.word).toBe("checksum");
    expect(r.exitCode).toBe(7);
    expect(existsSync(join(h, PLUGIN_BIN, "wacli"))).toBe(false);
    expect(existsSync(join(h, pluginDir("whatsapp"), "version"))).toBe(false);
    // The download's temporary folder went with it.
    expect(Bun.spawnSync(["ls", "-A", join(h, "tmp")]).stdout.toString()).toBe("");
  });

  test.skipIf(!hasCurl)("an archive: the file named after the program, wherever it is inside", async () => {
    const h = home();
    executable(join(h, "pkg", "tool-1.2.3", "bin", "xurl"), STARTS);
    writeFileSync(join(h, "pkg", "tool-1.2.3", "README.md"), "xurl\n");
    const archive = join(h, "xurl.tar.gz");
    expect(Bun.spawnSync(["tar", "-czf", archive, "-C", join(h, "pkg"), "."]).exitCode).toBe(0);
    const r = await run(installScript("x-api", localProgram("xurl", archive, "tar.gz")), h);
    expect(markerOf(r.stdout)?.word).toBe("installed");
    expect(readFileSync(join(h, PLUGIN_BIN, "xurl"), "utf8")).toBe(STARTS);
  });

  test.skipIf(!hasCurl)(
    "a download that fails, a program that doesn't start here, a computer it has no build for",
    async () => {
      const h = home();
      const missing = localProgram("wacli", join(h, "nowhere"), "bin", "0".repeat(64));
      expect(markerOf((await run(installScript("whatsapp", missing), h)).stdout)?.word).toBe("download");

      const broken = join(h, "dl", "wacli");
      executable(broken, "#!/bin/sh\nexit 1\n");
      const notStarting = await run(installScript("whatsapp", localProgram("wacli", broken, "bin")), h);
      expect(markerOf(notStarting.stdout)?.word).toBe("runs");
      expect(notStarting.exitCode).toBe(9);

      // `uname` saying a system none of the builds is for.
      const fakeBin = join(h, "fakebin");
      executable(join(fakeBin, "uname"), '#!/bin/sh\ncase "$1" in -s) echo SunOS ;; -m) echo sparc ;; esac\n');
      const ok = join(h, "dl", "ok");
      executable(ok, STARTS);
      const elsewhere = await run(installScript("whatsapp", localProgram("wacli", ok, "bin")), h, {}, fakeBin);
      expect(markerOf(elsewhere.stdout)).toEqual({ word: "unsupported", rest: "SunOS-sparc" });
    },
  );

  test.skipIf(!hasCurl)("a copy the person installed is never touched, by the install or by removing it", async () => {
    const h = home();
    const theirs = join(h, ".local", "bin", "wacli");
    executable(theirs, "#!/bin/sh\necho mine\n");
    const file = join(h, "dl", "wacli");
    executable(file, STARTS);
    const program = localProgram("wacli", file, "bin");
    expect(markerOf((await run(installScript("whatsapp", program), h)).stdout)?.word).toBe("installed");
    expect(readFileSync(theirs, "utf8")).toBe("#!/bin/sh\necho mine\n");

    // Removing signs out, takes the program it put there and the plugin's folder; the person's copy stays.
    const removed = await run(removeScript("whatsapp", program), h);
    expect(markerOf(removed.stdout)?.word).toBe("removed");
    expect(existsSync(join(h, PLUGIN_BIN, "wacli"))).toBe(false);
    expect(existsSync(join(h, pluginDir("whatsapp")))).toBe(false);
    expect(readFileSync(theirs, "utf8")).toBe("#!/bin/sh\necho mine\n");
  });

  test("removing leaves a program of that name this plugin didn't install", async () => {
    const h = home();
    // In the plugins' folder, but with no version this install wrote: not ours to take.
    const there = join(h, PLUGIN_BIN, "gplay");
    executable(there, STARTS);
    const r = await run(removeScript("google-play", pluginRecipe("google-play").program), h);
    expect(markerOf(r.stdout)?.word).toBe("removed");
    expect(existsSync(there)).toBe(true);
  });
});

describe("HeyGen", () => {
  /**
   * heygen as a stand-in: it starts only through its launcher (with its settings folder set), says who is signed in
   * once a session is there, signs out by dropping it, and shows its variables and its words. Its device sign-in, as
   * the real one, starts only on a terminal: it prints HeyGen's page and a code, and waits for `~/approve` (the person
   * approving on HeyGen's page) or `~/deny`.
   */
  const HEYGEN = [
    "#!/bin/sh",
    '[ -n "$HEYGEN_CONFIG_DIR" ] || exit 1',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion, not a template literal
    'case "$1 ${2:-}" in',
    '  "--version "*) echo "heygen version v1.2.3" ;;',
    '  "user "*)',
    '    if [ -s "$HEYGEN_CONFIG_DIR/credentials" ]; then',
    `      echo '{"data":{"email":"nico@acme.example","username":"nico"}}'`,
    "    else",
    `      echo '{"error":{"code":"auth_error","message":"not authenticated"}}' >&2; exit 3`,
    "    fi ;;",
    '  "auth logout") echo "$* $HEYGEN_CONFIG_DIR" > "$HOME/heygen-auth"; rm -f "$HEYGEN_CONFIG_DIR/credentials" ;;',
    '  "auth login")',
    '    echo "$$" > "$HOME/heygen-pid"',
    '    echo "$* $HEYGEN_OAUTH_RESOURCE $TERM" > "$HOME/heygen-auth"',
    "    if [ ! -t 0 ] || [ ! -t 1 ]; then",
    `      echo '{"error":{"code":"usage_error","message":"device login requires an attended terminal (TTY stdin/stdout)"}}'`,
    "      exit 2",
    "    fi",
    '    echo "Open https://app.heygen.com/oauth/device" >&2',
    '    echo "Enter code: wxyz-2345" >&2',
    '    echo "Waiting for approval…" >&2',
    '    while [ ! -f "$HOME/approve" ] && [ ! -f "$HOME/deny" ]; do sleep 0.1; done',
    '    if [ -f "$HOME/deny" ]; then',
    `      echo '{"error":{"code":"error","message":"device login failed: oauth device authorization failed: access_denied"}}'`,
    "      exit 1",
    "    fi",
    '    mkdir -p "$HEYGEN_CONFIG_DIR" && echo "[oauth]" > "$HEYGEN_CONFIG_DIR/credentials"',
    '    echo "Logged in as Nico" >&2',
    `    echo '{"message":"Signed in via device authorization; credentials saved"}'`,
    "    ;;",
    "  \"env \"*) env | grep '^HEYGEN_' | sort ;;",
    "  *) printf '%s\\n' \"$@\" ;;",
    "esac",
    "",
  ].join("\n");

  /** heygen installed in a fresh home through its recipe's script, as the plugin's first step does. */
  async function installed() {
    const h = home();
    const file = join(h, "dl", "heygen");
    executable(file, HEYGEN);
    const program = localProgram("heygen", file, "bin");
    const recipe = pluginRecipe("heygen");
    const r = await run(installScript("heygen", program, recipe.launcher), h);
    return { h, program, recipe, r, launcher: join(h, PLUGIN_RUN, "heygen"), dir: join(h, pluginDir("heygen")) };
  }

  /** The sign-in's status until `done` says so (or it ended), as the server's long-polls read it. */
  async function statusUntil(h: string, done: (out: string) => boolean) {
    let seen = 0;
    for (let i = 0; i < 40; i++) {
      const status = loginStatusOf((await run(loginStatusScript("heygen", seen, 2), h)).stdout);
      seen = status.size;
      if (done(status.out) || status.exit !== null || status.none) return status;
    }
    throw new Error("the sign-in never got there");
  }

  /** Whether a process is still there. */
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  test.skipIf(!hasCurl)(
    "its launcher: its own settings folder, JSON, no usage reports, the sign-in's registered resource, and none of the variables that would send its session elsewhere",
    async () => {
      const { h, program, recipe, r, launcher, dir } = await installed();
      // The program starts only through the launcher: the install checked it that way.
      expect(markerOf(r.stdout)?.word).toBe("installed");
      expect(modeOf(launcher)).toBe(0o755);
      const outside = {
        HEYGEN_API_BASE: "https://api.example.com",
        HEYGEN_ALLOW_HTTP: "1",
        HEYGEN_API_KEY: "key-from-elsewhere",
        HEYGEN_OAUTH_TOKEN_URL: "https://example.com/token",
        HEYGEN_OAUTH_RESOURCE: "https://example.com",
        HEYGEN_CONFIG_DIR: join(h, ".heygen"),
        HEYGEN_OUTPUT: "human",
      };
      const env = await run(`"${launcher}" env`, h, outside);
      expect(env.stdout.trim().split("\n")).toEqual([
        `HEYGEN_CONFIG_DIR=${dir}/config`,
        "HEYGEN_NO_ANALYTICS=1",
        "HEYGEN_NO_UPDATE_CHECK=1",
        `HEYGEN_OAUTH_RESOURCE=${HEYGEN_SIGN_IN_RESOURCE}`,
        "HEYGEN_OUTPUT=json",
      ]);
      // Its words go on as they are.
      const words = await run(`"${launcher}" video create -d '{"script":"it'\\''s $HOME"}' --wait`, h);
      expect(words.stdout).toBe(`video\ncreate\n-d\n{"script":"it's $HOME"}\n--wait\n`);
      // Installed again: the program is there, and the launcher is put back all the same.
      rmSync(launcher);
      const again = await run(installScript("heygen", program, recipe.launcher), h);
      expect(markerOf(again.stdout)?.word).toBe("have");
      expect(existsSync(launcher)).toBe(true);
    },
  );

  test.skipIf(!hasCurl)("the check says who is signed in", async () => {
    const { h, dir } = await installed();
    const out = await run(heygenCheckScript(), h);
    expect(markerOf(out.stdout)).toEqual({ word: "checked", rest: "3" });
    expect(out.stdout).toContain("auth_error");
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "credentials"), "[oauth]\n");
    const signedIn = await run(heygenCheckScript(), h);
    expect(markerOf(signedIn.stdout)).toEqual({ word: "checked", rest: "0" });
    expect(signedIn.stdout).toContain('"email":"nico@acme.example"');
  });

  test.skipIf(!hasCurl || !hasScript)(
    "the device sign-in runs on a terminal of its own: HeyGen's page and the code come back, then the session",
    async () => {
      const { h, dir } = await installed();
      expect(markerOf((await run(heygenLoginScript(), h)).stdout)?.word).toBe("started");
      const shown = await statusUntil(h, (out) => out.includes("Enter code"));
      expect(shown.exit).toBeNull();
      expect(heygenDevicePrompt(shown.out)).toEqual({ url: "https://app.heygen.com/oauth/device", code: "WXYZ-2345" });
      // It ran on a plain terminal, through its launcher: the sign-in's resource, and no colours.
      expect(readFileSync(join(h, "heygen-auth"), "utf8").trim()).toBe(
        `auth login --device ${HEYGEN_SIGN_IN_RESOURCE} dumb`,
      );

      // The person approves on HeyGen's page: the program saves the session in the plugin's folder and ends.
      writeFileSync(join(h, "approve"), "");
      const ended = await statusUntil(h, () => false);
      expect(ended.exit).not.toBeNull();
      expect(heygenDeviceEnd(ended.out)).toBe("signed");
      expect(readFileSync(join(dir, "config", "credentials"), "utf8")).toBe("[oauth]\n");
      expect(markerOf((await run(heygenCheckScript(), h)).stdout)).toEqual({ word: "checked", rest: "0" });
    },
  );

  test.skipIf(!hasCurl || !hasScript)("refused on HeyGen's page, it ends saying so", async () => {
    const { h } = await installed();
    await run(heygenLoginScript(), h);
    await statusUntil(h, (out) => out.includes("Enter code"));
    writeFileSync(join(h, "deny"), "");
    const ended = await statusUntil(h, () => false);
    expect(heygenDeviceEnd(ended.out)).toBe("refused");
  });

  test.skipIf(!hasCurl || !hasScript)("stopping the sign-in stops the program waiting on its terminal", async () => {
    const { h } = await installed();
    await run(heygenLoginScript(), h);
    await statusUntil(h, (out) => out.includes("Enter code"));
    const pid = Number(readFileSync(join(h, "heygen-pid"), "utf8").trim());
    expect(alive(pid)).toBe(true);
    expect(markerOf((await run(stopLoginScript("heygen"), h)).stdout)?.word).toBe("stopped");
    const end = Date.now() + 5_000;
    while (alive(pid) && Date.now() < end) await Bun.sleep(50);
    expect(alive(pid)).toBe(false);
  });

  test("what its device sign-in printed: HeyGen's page alone, the code, and how it ended", () => {
    const printed = "Open https://app.heygen.com/oauth/device\r\nEnter code: abcd-efgh\r\nWaiting for approval…\r\n";
    expect(heygenDevicePrompt(printed)).toEqual({ url: "https://app.heygen.com/oauth/device", code: "ABCD-EFGH" });
    // Only the code, before the page shows, or the page before the code.
    expect(heygenDevicePrompt("Open https://app.heygen.com/oauth/device\r\n")).toEqual({
      url: "https://app.heygen.com/oauth/device",
    });
    // A page anywhere but HeyGen's is never shown to the person.
    for (const page of [
      "https://heygen.com.example/oauth/device",
      "http://app.heygen.com/oauth/device",
      "https://example.com/?next=heygen.com",
      "https://evil.example/app.heygen.com",
      "javascript:alert(1)",
    ]) {
      expect([page, heygenDevicePrompt(`Open ${page}\nEnter code: ABCD-EFGH\n`)]).toEqual([
        page,
        { code: "ABCD-EFGH" },
      ]);
    }
    expect(heygenDevicePrompt("Enter code: ab;rm -rf\n")).toEqual({});
    expect(heygenDevicePrompt("")).toEqual({});

    const failed = (code: string) =>
      `{"error":{"code":"error","message":"device login failed: oauth device authorization failed: ${code}"}}\r\n`;
    expect(
      heygenDeviceEnd(
        `${printed}Logged in as Nico\r\n{"message":"Signed in via device authorization; credentials saved to x"}`,
      ),
    ).toBe("signed");
    expect(heygenDeviceEnd(`${printed}${failed("expired_token")}`)).toBe("expired");
    expect(heygenDeviceEnd(`${printed}${failed("access_denied")}`)).toBe("refused");
    expect(heygenDeviceEnd(`${printed}${failed("invalid_grant")}`)).toBe("failed");
    expect(heygenDeviceEnd("script: not found\n")).toBe("failed");
  });

  test.skipIf(!hasCurl)("removing signs the plugin's session out through the launcher, then takes it all", async () => {
    const { h, program, launcher, dir } = await installed();
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "credentials"), "[oauth]\n");
    // A person's own HeyGen sign-in on this computer is theirs: never signed out, never taken.
    mkdirSync(join(h, ".heygen"));
    writeFileSync(join(h, ".heygen", "credentials"), "[api_key]\n");
    const r = await run(removeScript("heygen", program), h);
    expect(markerOf(r.stdout)?.word).toBe("removed");
    expect(readFileSync(join(h, "heygen-auth"), "utf8").trim()).toBe(`auth logout ${dir}/config`);
    for (const gone of [launcher, join(h, PLUGIN_BIN, "heygen"), dir])
      expect([gone, existsSync(gone)]).toEqual([gone, false]);
    expect(readFileSync(join(h, ".heygen", "credentials"), "utf8")).toBe("[api_key]\n");
  });
});

describe("sign-ins in the background", () => {
  /** Asks for the sign-in's status until it ended (or `tries` runs out), as the server's long-polls do. */
  async function untilEnded(plugin: PluginId, h: string, tries = 20) {
    let seen = 0;
    let out = "";
    for (let i = 0; i < tries; i++) {
      const status = loginStatusOf((await run(loginStatusScript(plugin, seen, 3), h)).stdout);
      seen = status.size;
      out = status.out;
      if (status.exit !== null || status.none) return { ...status, out };
    }
    throw new Error("the sign-in never ended");
  }

  test("WhatsApp: the codes and the link come back through the status, which says when it ended", async () => {
    const h = home();
    executable(
      join(h, PLUGIN_BIN, "wacli"),
      [
        "#!/bin/sh",
        'echo "$*" > "$HOME/wacli-args"',
        `echo '{"event":"qr_code","data":{"code":"2@first"}}'`,
        `echo '{"event":"qr_code","data":{"code":"2@second"}}'`,
        "sleep 1",
        `echo '{"event":"connected","data":{}}'`,
        `echo '{"event":"history_sync","data":{}}'`,
        "exit 0",
      ].join("\n"),
    );
    const started = await run(whatsappLoginScript("+55 (11) 99999-0000"), h);
    expect(markerOf(started.stdout)?.word).toBe("started");
    const status = await untilEnded("whatsapp", h);
    expect(status.exit).toBe(0);
    expect(whatsappEvents(status.out)).toMatchObject({ linked: true, phase: "syncing" });
    // By the phone's number: digits only.
    expect(readFileSync(join(h, "wacli-args"), "utf8").trim()).toBe(
      "--events auth --qr-format text --idle-exit 30s --phone 5511999990000",
    );
    // Stopping it takes its folder; the status then says there is none.
    expect(markerOf((await run(stopLoginScript("whatsapp"), h)).stdout)?.word).toBe("stopped");
    expect(loginStatusOf((await run(loginStatusScript("whatsapp", 0, 0), h)).stdout).none).toBe(true);
  });

  test("the status waits for new output, up to the seconds it is given", async () => {
    const h = home();
    executable(join(h, PLUGIN_BIN, "wacli"), "#!/bin/sh\nsleep 2\necho late\nexit 0\n");
    await run(whatsappLoginScript(null), h);
    const before = Date.now();
    const quiet = loginStatusOf((await run(loginStatusScript("whatsapp", 0, 1), h)).stdout);
    expect(Date.now() - before).toBeGreaterThanOrEqual(900);
    expect(quiet).toMatchObject({ size: 0, exit: null, none: false });
    const ended = await untilEnded("whatsapp", h);
    expect(ended.exit).toBe(0);
    expect(ended.out).toContain("late");
  });

  test("X: the sign-in page is printed, and the address X sends the browser back to reaches xurl", async () => {
    const h = home();
    const callback = xCallbackUrl("https://agentes.example/");
    expect(callback).toBe("https://agentes.example/api/app/plugins/x-api/callback");
    executable(
      join(h, PLUGIN_BIN, "xurl"),
      [
        "#!/bin/sh",
        'echo "redirect=$REDIRECT_URI args=$*"',
        'echo "Open https://x.com/i/oauth2/authorize?response_type=code&client_id=abc&state=st4te-1&code_challenge=x"',
        "read line",
        'echo "got $line"',
        "exit 0",
      ].join("\n"),
    );
    expect(markerOf((await run(xLoginScript(callback), h)).stdout)?.word).toBe("started");
    // The page shows first; the sign-in waits for the person.
    let out = "";
    for (let i = 0; i < 20 && !out.includes("oauth2/authorize"); i++) {
      out = loginStatusOf((await run(loginStatusScript("x-api", 0, 2), h)).stdout).out;
    }
    expect(xSignInPage(out)).toEqual({
      url: "https://x.com/i/oauth2/authorize?response_type=code&client_id=abc&state=st4te-1&code_challenge=x",
      state: "st4te-1",
    });
    expect(out).toContain(`redirect=${callback} args=auth oauth2 --app agentes --headless`);
    const back = `${callback}?state=st4te-1&code=c0de'quoted`;
    expect(markerOf((await run(xCodeScript(back), h)).stdout)?.word).toBe("sent");
    const status = await untilEnded("x-api", h);
    expect(status.exit).toBe(0);
    expect(status.out).toContain(`got ${back}`);
  });

  test("handing the address to a sign-in that isn't there says so", async () => {
    const h = home();
    expect(markerOf((await run(xCodeScript("https://agentes.example/cb?code=1"), h)).stdout)?.word).toBe("none");
  });
});

describe("configuring the program", () => {
  test("App Store Connect: only the install's credential lands on the computer, read by curl from a file", async () => {
    const h = home();
    const fakeBin = join(h, "fakebin");
    // curl as the token script runs it: its arguments and the header file it reads, and a token back.
    executable(
      join(fakeBin, "curl"),
      [
        "#!/bin/sh",
        `printf '%s\\n' "$@" > "$HOME/curl-args"`,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion, not a template literal
        'for a in "$@"; do case "$a" in @*) cat "${a#@}" > "$HOME/curl-header" ;; esac; done',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion, not a template literal
        '[ -n "${CURL_REFUSE:-}" ] && { echo "curl: (22) The requested URL returned error: 403" >&2; exit 22; }',
        "echo eyJ.token.sig",
      ].join("\n"),
    );
    // asc as the launcher starts it: the variable it gets, and the token it fetches with it.
    executable(
      join(h, PLUGIN_BIN, "asc"),
      [
        "#!/bin/sh",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion, not a template literal
        'echo "profile=${ASC_PROFILE:-} args=$*"',
        'eval "$ASC_BEARER_TOKEN_COMMAND"',
      ].join("\n"),
    );
    const recipe = pluginRecipe("app-store-connect");
    const url = pluginTokenUrl("https://agentes.example/");
    expect(url).toBe("https://agentes.example/api/plugins/token");
    const credential = `agp_${crypto.randomUUID()}_${"A".repeat(43)}`;
    const script = serverTokenConfigureScript(recipe, url);
    // The credential is in the script's environment only (sealed to the computer), never in its text.
    expect(script).not.toContain("agp_");

    const missing = await run(script, h, {}, fakeBin);
    expect(markerOf(missing.stdout)?.word).toBe("configure");
    expect(missing.exitCode).toBe(10);

    const r = await run(script, h, { [PLUGIN_CREDENTIAL]: credential }, fakeBin);
    expect(markerOf(r.stdout)?.word).toBe("configured");
    const dir = join(h, pluginDir("app-store-connect"));
    expect(readFileSync(join(dir, "header"), "utf8")).toBe(`Authorization: Bearer ${credential}\n`);
    expect(modeOf(join(dir, "header"))).toBe(0o600);
    expect(modeOf(join(dir, "token"))).toBe(0o700);
    // curl asked the server once, by POST, with the header from the file: not on its command line.
    const args = readFileSync(join(h, "curl-args"), "utf8").split("\n");
    expect(args).toContain(url);
    expect(args).toContain("POST");
    expect(args.join(" ")).not.toContain(credential);
    expect(readFileSync(join(h, "curl-header"), "utf8")).toBe(`Authorization: Bearer ${credential}\n`);

    // The launcher sets the program's variable to that script and sets aside the person's own profile.
    const launcher = join(h, PLUGIN_RUN, "asc");
    expect(modeOf(launcher)).toBe(0o755);
    const used = await run(`"${launcher}" apps list --output json`, h, { ASC_PROFILE: "personal" }, fakeBin);
    expect(used.stdout).toBe("profile= args=apps list --output json\neyJ.token.sig\n");

    // A refusal shows at configure, not at the agent's first command.
    const refused = await run(script, h, { [PLUGIN_CREDENTIAL]: credential, CURL_REFUSE: "1" }, fakeBin);
    expect(markerOf(refused.stdout)?.word).toBe("configure");
    expect(refused.stdout).toContain("403");
  });

  test("Google Play: the service account's key is written where gplay reads it, private, and gplay signs in", async () => {
    const h = home();
    executable(
      join(h, PLUGIN_BIN, "gplay"),
      [
        "#!/bin/sh",
        'echo "$*" > "$HOME/gplay-args"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion, not a template literal
        '[ -n "${GPLAY_FAIL:-}" ] && { echo "invalid_grant: account not found"; exit 1; }',
        '[ "$1 $2 $3" = "auth login --service-account" ] && [ -s "$4" ] && exit 0',
        "exit 2",
      ].join("\n"),
    );
    const json = JSON.stringify({ type: "service_account", client_email: "a@acme.iam.gserviceaccount.com" });
    const r = await run(gplayConfigureScript(), h, { GPLAY_SERVICE_ACCOUNT: json });
    expect(markerOf(r.stdout)?.word).toBe("configured");
    const key = join(h, pluginDir("google-play"), "service-account.json");
    expect(readFileSync(key, "utf8")).toBe(json);
    expect(modeOf(key)).toBe(0o600);
    expect(readFileSync(join(h, "gplay-args"), "utf8").trim()).toBe(`auth login --service-account ${key}`);

    const failed = await run(gplayConfigureScript(), h, { GPLAY_SERVICE_ACCOUNT: json, GPLAY_FAIL: "1" });
    expect(markerOf(failed.stdout)?.word).toBe("configure");
    expect(failed.stdout).toContain("invalid_grant");
  });

  test("X: the team's app goes to xurl from the environment, with our callback", async () => {
    const h = home();
    executable(join(h, PLUGIN_BIN, "xurl"), '#!/bin/sh\necho "$*" >> "$HOME/xurl-args"\nexit 0\n');
    const callback = xCallbackUrl("https://agentes.example");
    const script = xConfigureScript(callback);
    expect(script).not.toContain("client-secret-value");
    const r = await run(script, h, { XURL_CLIENT_ID: "client-id-value", XURL_CLIENT_SECRET: "client-secret-value" });
    expect(markerOf(r.stdout)?.word).toBe("configured");
    expect(readFileSync(join(h, "xurl-args"), "utf8").trim().split("\n")).toEqual([
      "auth apps remove agentes",
      `auth apps add agentes --client-id client-id-value --client-secret client-secret-value --redirect-uri ${callback}`,
      "auth default agentes",
    ]);
  });
});

describe("what the server reads back", () => {
  test("WhatsApp's events: the newest code, a code to type, and once linked no code at all", () => {
    expect(
      whatsappEvents(
        [
          '{"event":"qr_code","data":{"code":"2@one"}}',
          "not json",
          "{broken",
          '{"event":"qr_code","data":{"code":"2@two"}}',
        ].join("\n"),
      ),
    ).toEqual({ qr: "2@two" });
    expect(whatsappEvents('{"event":"pair_code","data":{"code":"ABCD-1234"}}')).toEqual({ code: "ABCD-1234" });
    const linked = whatsappEvents(
      ['{"event":"qr_code","data":{"code":"2@one"}}', '{"event":"connected","data":{}}'].join("\n"),
    );
    expect(linked).toMatchObject({ linked: true, phase: "linked" });
    expect(linked.qr).toBeUndefined();
    // A sync before the link says nothing.
    expect(whatsappEvents('{"event":"history_sync","data":{}}')).toEqual({});
  });

  test("a WhatsApp sign-in that never reached WhatsApp Web says whether a proxy stood in the way", () => {
    const dial = "failed to dial whatsapp web websocket: handshake";
    expect(whatsappSignInError(`${dial}: Gateway Timeout`)).toBe("whatsapp_proxy");
    expect(
      whatsappSignInError(`${dial}: proxyconnect tcp: dial tcp 127.0.0.1:41000: connect: connection refused`),
    ).toBe("whatsapp_proxy");
    expect(whatsappSignInError(`${dial}: dial tcp: lookup web.whatsapp.com: no such host`)).toBe(
      "whatsapp_unreachable",
    );
    expect(whatsappSignInError("pairing was cancelled")).toBe("signin_failed");
  });

  test("X's sign-in page and its state; nothing when the program printed none", () => {
    expect(xSignInPage("Open https://twitter.com/i/oauth2/authorize?state=abc&x=1 to sign in")).toEqual({
      url: "https://twitter.com/i/oauth2/authorize?state=abc&x=1",
      state: "abc",
    });
    expect(xSignInPage("Open https://x.com/i/oauth2/authorize?client_id=1")).toEqual({
      url: "https://x.com/i/oauth2/authorize?client_id=1",
    });
    expect(xSignInPage("https://evil.example/i/oauth2/authorize?state=abc")).toEqual({});
    expect(xSignInPage("")).toEqual({});
  });
});
