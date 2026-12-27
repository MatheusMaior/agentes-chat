/**
 * The shell scripts a plugin's install runs on the agent's computer (ADR 0280), each one `exec` as the agent, approved
 * by the person who clicked Install. Plain POSIX `sh` for Linux and macOS. Every script ends its work with one line
 * `AGENTES_PLUGIN <word>` the server reads (`markerOf`); what a program prints besides is only read where a step needs
 * it (a code to scan, a sign-in link, an account).
 *
 * Where things go, under the agent's home: the program in `~/.local/share/agentes-plugins/bin` (never over a program
 * of the same name the person installed), its own files in `~/.agentes-plugins/<plugin>` (secret to the agent's reads,
 * `command-policy.ts`), and a sign-in that waits for a person runs there in the background (`login/`), read by short
 * checks: the server never holds a command open for a person.
 */
import { PLUGIN_BIN, PLUGIN_RUN } from "@agenteschat/adapters/command-policy";
import { type PluginId, type PluginPlatform, type PluginProgram, type PluginRecipe, pluginDir } from "./catalog";

// The runner puts both on each agent's PATH, so they live beside the command policy that both import.
export { PLUGIN_BIN, PLUGIN_RUN };
/** What the agent runs: its launcher when the recipe has one, else the program; empty for a plugin with none. */
export const pluginCommand = (recipe: Pick<PluginRecipe, "program" | "serverToken" | "launcher">) =>
  recipe.program ? `~/${recipe.serverToken || recipe.launcher ? PLUGIN_RUN : PLUGIN_BIN}/${recipe.program.name}` : "";
/** Where the computer asks for a short-lived token (`plugins/tokens.ts`). */
export const pluginTokenUrl = (publicUrl: string) => `${publicUrl.replace(/\/$/, "")}/api/plugins/token`;

/** A shell word for any text: single-quoted, its own quotes closed and reopened. */
export const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

const MARK = "AGENTES_PLUGIN";

/** The last `AGENTES_PLUGIN <word> [rest]` line of a script's output. */
export function markerOf(output: string): { word: string; rest: string } | null {
  const lines = output.split("\n").filter((l) => l.startsWith(`${MARK} `));
  const last = lines.at(-1);
  if (!last) return null;
  const [, word = "", ...rest] = last.trim().split(" ");
  return { word, rest: rest.join(" ") };
}

/** The lines every script starts with: its folders, made private to the agent's user. */
function prelude(plugin: PluginId) {
  return [
    "set -u",
    "umask 077",
    `P="$HOME/${pluginDir(plugin)}"`,
    `B="$HOME/${PLUGIN_BIN}"`,
    'mkdir -p "$P" "$B" || exit 2',
  ].join("\n");
}

const PLATFORM_CASE = [
  'case "$(uname -s)-$(uname -m)" in',
  "  Linux-x86_64|Linux-amd64) k=linux-x86_64 ;;",
  "  Linux-aarch64|Linux-arm64) k=linux-aarch64 ;;",
  "  Darwin-x86_64) k=darwin-x86_64 ;;",
  "  Darwin-arm64|Darwin-aarch64) k=darwin-arm64 ;;",
  `  *) echo "${MARK} unsupported $(uname -s)-$(uname -m)"; exit 3 ;;`,
  "esac",
].join("\n");

/**
 * A variable's name, and a value a launcher sets as it is (`{dir}` aside, an address's `:` too): nothing the shell
 * would read in it.
 */
const VARIABLE = /^[A-Z_][A-Z0-9_]*$/;
const PLAIN_VALUE = /^[\w./{}:-]*$/;

/**
 * A recipe's launcher (`launcher`), the program's own words passed on as they are: the variables the program never
 * takes from a command cleared, its own set (`{dir}`: the plugin's folder), then the program in its place.
 */
export function launcherText(
  plugin: PluginId,
  program: PluginProgram,
  launcher: NonNullable<PluginRecipe["launcher"]>,
): string {
  const names = [...launcher.clear, ...Object.keys(launcher.set)];
  const values = Object.values(launcher.set);
  if (!names.every((n) => VARIABLE.test(n)) || !values.every((v) => PLAIN_VALUE.test(v))) {
    throw new Error(`${plugin}'s launcher sets something the shell would read`);
  }
  return [
    "#!/bin/sh",
    ...(launcher.clear.length > 0 ? [`unset ${launcher.clear.join(" ")}`] : []),
    ...Object.entries(launcher.set).map(
      ([name, value]) => `${name}="${value.replaceAll("{dir}", `$HOME/${pluginDir(plugin)}`)}"; export ${name}`,
    ),
    `exec "$HOME/${PLUGIN_BIN}/${program.name}" "$@"`,
  ].join("\n");
}

/**
 * Downloads the pinned release for this computer, checks its SHA-256, and puts the program in place (atomically, so a
 * running one keeps going), with its launcher when the recipe has one (`launcher`). Ends `installed` or `have` (that
 * version is already there), else `unsupported`, `no_downloader`, `download`, `checksum`, `unpack` or `runs` (it
 * doesn't start here: a missing library).
 */
export function installScript(plugin: PluginId, program: PluginProgram, launcher?: PluginRecipe["launcher"]): string {
  const builds = Object.entries(program.builds) as [PluginPlatform, PluginProgram["builds"][PluginPlatform]][];
  const name = program.name;
  // A program with a launcher is checked through it, with its own variables: it starts as the agent will run it.
  const runs = launcher ? `"$HOME/${PLUGIN_RUN}/${name}"` : `"$B/${name}"`;
  return [
    prelude(plugin),
    PLATFORM_CASE,
    'case "$k" in',
    ...builds.map(([k, b]) => `  ${k}) u=${shq(b.url)}; s=${shq(b.sha256)}; a=${shq(b.archive)} ;;`),
    "esac",
    // The launcher first: a program already in place gets it too.
    ...(launcher
      ? [
          `R="$HOME/${PLUGIN_RUN}"`,
          'mkdir -p "$R" || exit 2',
          `printf '%s\\n' ${shq(launcherText(plugin, program, launcher))} > "$R/.${name}.new" && chmod 755 "$R/.${name}.new" && mv -f "$R/.${name}.new" "$R/${name}" || { echo "${MARK} unpack"; exit 8; }`,
        ]
      : []),
    `if [ -x "$B/${name}" ] && [ "$(cat "$P/version" 2>/dev/null)" = ${shq(program.version)} ]; then echo "${MARK} have"; exit 0; fi`,
    't="$(mktemp -d "${TMPDIR:-/tmp}/agentes-plugin.XXXXXX")" || exit 4',
    `trap 'rm -rf "$t"' EXIT`,
    "if command -v curl >/dev/null 2>&1; then",
    `  curl -fsSL --retry 2 --max-time 240 -o "$t/dl" "$u" || { echo "${MARK} download"; exit 5; }`,
    "elif command -v wget >/dev/null 2>&1; then",
    `  wget -q -T 240 -O "$t/dl" "$u" || { echo "${MARK} download"; exit 5; }`,
    `else echo "${MARK} no_downloader"; exit 6; fi`,
    'if command -v sha256sum >/dev/null 2>&1; then h="$(sha256sum "$t/dl" | cut -d\' \' -f1)";',
    'else h="$(shasum -a 256 "$t/dl" | cut -d\' \' -f1)"; fi',
    `[ "$h" = "$s" ] || { echo "${MARK} checksum"; exit 7; }`,
    'if [ "$a" = tar.gz ]; then',
    `  mkdir "$t/x" && tar -xzf "$t/dl" -C "$t/x" || { echo "${MARK} unpack"; exit 8; }`,
    `  f="$(find "$t/x" -type f -name ${shq(name)} | head -n 1)"`,
    `  [ -n "$f" ] || { echo "${MARK} unpack"; exit 8; }`,
    'else f="$t/dl"; fi',
    `chmod 755 "$f" && cp "$f" "$B/.${name}.new" && chmod 755 "$B/.${name}.new" && mv -f "$B/.${name}.new" "$B/${name}" || { echo "${MARK} unpack"; exit 8; }`,
    `if [ "$(uname -s)" = Darwin ]; then xattr -d com.apple.quarantine "$B/${name}" 2>/dev/null; fi`,
    // A program built against a C library this computer hasn't (wacli on Alpine) fails here, not at its first use.
    `${runs} --version >/dev/null 2>&1 || ${runs} version >/dev/null 2>&1 || ${runs} --help >/dev/null 2>&1 || { echo "${MARK} runs"; exit 9; }`,
    `printf '%s' ${shq(program.version)} > "$P/version"`,
    `echo "${MARK} installed"`,
  ].join("\n");
}

/** Stops what a sign-in in the background runs (`login/pid`, and `login/child`, a program it waits on). */
const STOP_LOGIN = 'for f in child pid; do if [ -f "$L/$f" ]; then kill "$(cat "$L/$f")" 2>/dev/null; fi; done';

/**
 * Starts a sign-in that waits for a person, in the background: its output in `login/out`, its exit code in
 * `login/exit` once it ends, its pid in `login/pid` (a sign-in started again stops the one before). `body` runs with
 * `$L` (that folder) and `$B` set; it must not read the command's own input. A body that waits on a program of its
 * own writes that program's pid to `login/child`, so stopping the sign-in stops it too.
 */
function backgroundLogin(plugin: PluginId, body: string): string {
  return [
    prelude(plugin),
    'L="$P/login"',
    STOP_LOGIN,
    'rm -rf "$L" && mkdir -p "$L" || exit 2',
    `cat > "$L/run.sh" <<'AGENTES_PLUGIN_RUN'`,
    'L="$1"; B="$2"',
    body,
    'echo "$?" > "$L/exit.tmp" && mv -f "$L/exit.tmp" "$L/exit"',
    "AGENTES_PLUGIN_RUN",
    'nohup sh "$L/run.sh" "$L" "$B" </dev/null >/dev/null 2>&1 &',
    'echo "$!" > "$L/pid"',
    `echo "${MARK} started"`,
  ].join("\n");
}

/**
 * How a sign-in in the background is now: `EXIT <code>` (empty while it runs) then the end of its output. Waits up
 * to `waitSeconds` for its output to grow past `seen` bytes or for it to end, so a person's scan shows within a
 * second while the computer is asked about twice a minute.
 */
export function loginStatusScript(plugin: PluginId, seen: number, waitSeconds: number): string {
  return [
    prelude(plugin),
    'L="$P/login"',
    `[ -d "$L" ] || { echo "${MARK} none"; exit 0; }`,
    "n=0",
    `while [ ! -f "$L/exit" ] && [ "$(wc -c < "$L/out" 2>/dev/null || echo 0)" -le ${Math.max(0, Math.floor(seen))} ] && [ "$n" -lt ${Math.max(0, Math.floor(waitSeconds))} ]; do sleep 1; n=$((n+1)); done`,
    'echo "SIZE $(wc -c < "$L/out" 2>/dev/null || echo 0)"',
    'echo "EXIT $(cat "$L/exit" 2>/dev/null)"',
    "echo ---",
    'tail -c 6000 "$L/out" 2>/dev/null',
    "echo",
    `echo "${MARK} status"`,
  ].join("\n");
}

/** Reads `loginStatusScript`'s answer. */
export function loginStatusOf(stdout: string): { size: number; exit: number | null; out: string; none: boolean } {
  if (markerOf(stdout)?.word === "none") return { size: 0, exit: null, out: "", none: true };
  // macOS's `wc -c` pads its count with spaces (`SIZE        42`): read as 0, every long-poll would return at once.
  const size = Number(/^SIZE +(\d+)/m.exec(stdout)?.[1] ?? 0);
  const exitText = /^EXIT ?(\d*)/m.exec(stdout)?.[1] ?? "";
  const at = stdout.indexOf("\n---\n");
  const out = at === -1 ? "" : stdout.slice(at + 5).replace(new RegExp(`\\n?${MARK} status\\s*$`), "");
  return { size, exit: exitText === "" ? null : Number(exitText), out, none: false };
}

/** Stops a sign-in in the background (closing the flow, or a new one). */
export function stopLoginScript(plugin: PluginId): string {
  return [prelude(plugin), 'L="$P/login"', STOP_LOGIN, 'rm -rf "$L"', `echo "${MARK} stopped"`].join("\n");
}

// ── WhatsApp (wacli) ─────────────────────────────────────────────

/**
 * Links the computer as a device of the person's WhatsApp: a code to scan (`qr_code` events), or with `phone` a
 * code to type on the phone (`pair_code`). It ends by itself once the first sync goes quiet.
 */
export function whatsappLoginScript(phone: string | null): string {
  const digits = phone?.replace(/\D/g, "") ?? "";
  return backgroundLogin(
    "whatsapp",
    `"$B/wacli" --events auth --qr-format text --idle-exit 30s${digits ? ` --phone ${digits}` : ""} > "$L/out" 2>&1`,
  );
}

/** Whether WhatsApp is linked, and as which number: `wacli auth status --json`. */
export const whatsappCheckScript = () =>
  [prelude("whatsapp"), '"$B/wacli" --json auth status', `echo "${MARK} checked"`].join("\n");

/**
 * Keeps the link alive and the mirror fresh (WhatsApp drops a linked device that stays away for weeks). Without `--once`
 * a sync goes on for ever, whatever `--idle-exit` says; quiet, it doesn't show the person as available meanwhile, which
 * would hold back their phone's notifications.
 */
export const whatsappKeepScript = () =>
  [
    prelude("whatsapp"),
    '"$B/wacli" sync --once --presence-mode quiet --idle-exit 30s >/dev/null 2>&1',
    '"$B/wacli" --json auth status',
  ].join("\n");

// ── X API (xurl) ─────────────────────────────────────────────────

/** The name of the X app xurl keeps for the plugin. */
const X_APP = "agentes";

/** Gives xurl the team's X app (its keys from the Vault, in this command's environment only). */
export function xConfigureScript(callbackUrl: string): string {
  return [
    prelude("x-api"),
    `"$B/xurl" auth apps remove ${X_APP} >/dev/null 2>&1`,
    `"$B/xurl" auth apps add ${X_APP} --client-id "$XURL_CLIENT_ID" --client-secret "$XURL_CLIENT_SECRET" --redirect-uri ${shq(callbackUrl)} > "$P/configure.log" 2>&1 || { tail -n 5 "$P/configure.log"; echo "${MARK} configure"; exit 10; }`,
    `"$B/xurl" auth default ${X_APP} >/dev/null 2>&1`,
    `echo "${MARK} configured"`,
  ].join("\n");
}

/**
 * The sign-in with X in the background: xurl prints the page to open and waits for the address X sends the browser
 * back to, which the server writes to `login/code` when our callback gets it (`xCodeScript`).
 */
export function xLoginScript(callbackUrl: string): string {
  return backgroundLogin(
    "x-api",
    [
      `( n=0; while [ ! -s "$L/code" ] && [ "$n" -lt 900 ]; do sleep 1; n=$((n+1)); done; cat "$L/code" 2>/dev/null ) | REDIRECT_URI=${shq(callbackUrl)} "$B/xurl" auth oauth2 --app ${X_APP} --headless > "$L/out" 2>&1`,
    ].join("\n"),
  );
}

/** Hands the sign-in in the background the address X sent the person's browser to. */
export function xCodeScript(redirect: string): string {
  return [
    prelude("x-api"),
    'L="$P/login"',
    `[ -d "$L" ] || { echo "${MARK} none"; exit 0; }`,
    `printf '%s\\n' ${shq(redirect)} > "$L/code.tmp" && mv -f "$L/code.tmp" "$L/code"`,
    `echo "${MARK} sent"`,
  ].join("\n");
}

/** The account xurl is signed in to: `/2/users/me`. */
export const xCheckScript = () => [prelude("x-api"), '"$B/xurl" /2/users/me', `echo "${MARK} checked"`].join("\n");

// ── A token the server signs (App Store Connect) ─────────────────

/** The install's credential, as the configure step receives it (sealed to the computer, ADR 0144). */
export const PLUGIN_CREDENTIAL = "AGENTES_PLUGIN_CREDENTIAL";

/**
 * The person's key stays in the Vault (ADR 0280 §4): the computer keeps only the install's credential, as a header
 * file curl reads (never on a command line), a `token` script that asks the server for a short-lived token with it,
 * and a launcher under the program's name that points the program's variable at that script. A person's own
 * profile or token for the same program is set aside by the launcher, never touched.
 */
export function serverTokenConfigureScript(recipe: PluginRecipe, tokenUrl: string): string {
  const program = recipe.program;
  const env = recipe.serverToken?.env;
  if (!program || !env) throw new Error(`${recipe.id} has no server token`);
  const token = [
    "#!/bin/sh",
    `P="$HOME/${pluginDir(recipe.id)}"`,
    "if command -v curl >/dev/null 2>&1; then",
    `  exec curl -fsS --max-time 30 -X POST -H @"$P/header" ${shq(tokenUrl)}`,
    "fi",
    `exec wget -q -T 30 -O - --header="$(cat "$P/header")" --post-data= ${shq(tokenUrl)}`,
  ].join("\n");
  const launcher = [
    "#!/bin/sh",
    "unset ASC_PROFILE ASC_BEARER_TOKEN",
    `${env}="\\"$HOME/${pluginDir(recipe.id)}/token\\""`,
    `export ${env}`,
    `exec "$HOME/${PLUGIN_BIN}/${program.name}" "$@"`,
  ].join("\n");
  return [
    prelude(recipe.id),
    `R="$HOME/${PLUGIN_RUN}"`,
    'mkdir -p "$R" || exit 2',
    `[ -n "\${${PLUGIN_CREDENTIAL}:-}" ] || { echo "${MARK} configure"; exit 10; }`,
    `printf 'Authorization: Bearer %s\\n' "$${PLUGIN_CREDENTIAL}" > "$P/header" || exit 2`,
    `printf '%s\\n' ${shq(token)} > "$P/token" && chmod 700 "$P/token" || exit 2`,
    `printf '%s\\n' ${shq(launcher)} > "$R/.${program.name}.new" && chmod 755 "$R/.${program.name}.new" && mv -f "$R/.${program.name}.new" "$R/${program.name}" || exit 2`,
    // A token now, so a refusal shows here and not at the agent's first command.
    `"$P/token" > /dev/null 2> "$P/configure.log" || { tail -n 5 "$P/configure.log"; echo "${MARK} configure"; exit 10; }`,
    `echo "${MARK} configured"`,
  ].join("\n");
}

// ── App Store Connect (asc) ──────────────────────────────────────

/** The apps the key reaches: `asc apps list`, through the launcher (a token the server signed). */
export const ascCheckScript = () =>
  [prelude("app-store-connect"), `"$HOME/${PLUGIN_RUN}/asc" apps list --output json`, `echo "${MARK} checked"`].join(
    "\n",
  );

// ── Google Play Console (gplay) ──────────────────────────────────

/** Writes the service account's key where gplay reads it and signs gplay in with it. */
export const gplayConfigureScript = () =>
  [
    prelude("google-play"),
    "export GPLAY_NO_UPDATE=1",
    `printf '%s' "$GPLAY_SERVICE_ACCOUNT" > "$P/service-account.json" || exit 2`,
    `"$B/gplay" auth login --service-account "$P/service-account.json" > "$P/configure.log" 2>&1 || { tail -n 5 "$P/configure.log"; echo "${MARK} configure"; exit 10; }`,
    `echo "${MARK} configured"`,
  ].join("\n");

/** The apps the service account reaches (none until a person invites it in Play Console): `gplay apps list`. */
export const gplayCheckScript = () =>
  [
    prelude("google-play"),
    "export GPLAY_NO_UPDATE=1",
    '"$B/gplay" apps list --output json 2>&1',
    `echo "${MARK} checked $?"`,
  ].join("\n");

// ── HeyGen (heygen) ──────────────────────────────────────────────

/**
 * HeyGen's device sign-in in the background (`heygen auth login --device`, through its launcher, so the session goes
 * to the plugin's folder): it prints HeyGen's page and a code, then waits until the person types the code there and
 * approves, or the code runs out (10 minutes). The program starts it only on a terminal, so it runs on one of its own
 * that nobody sees: `script` (util-linux's or BusyBox's, the BSD one on macOS), its screen in `login/out`, read by
 * the server like any sign-in's (`loginStatusScript`). A plain one (`TERM=dumb`): no colours, and no questions to a
 * terminal nobody answers. The program is the terminal's own process (`exec`), so stopping `script` stops it.
 */
export function heygenLoginScript(): string {
  return backgroundLogin(
    "heygen",
    [
      `cd "$HOME/${PLUGIN_RUN}" || exit 2`,
      'command -v script >/dev/null 2>&1 || { echo "script: not found" > "$L/out"; exit 127; }',
      "TERM=dumb; export TERM",
      'case "$(uname -s)" in',
      '  Darwin) script -q /dev/null ./heygen auth login --device > "$L/out" 2>&1 & ;;',
      '  *) SHELL=/bin/sh script -qfc "exec ./heygen auth login --device" /dev/null > "$L/out" 2>&1 & ;;',
      "esac",
      'echo "$!" > "$L/child"',
      'wait "$!"',
    ].join("\n"),
  );
}

/** The account heygen is signed in to: `heygen user me get`, through its launcher. Ends `checked <exit code>`. */
export const heygenCheckScript = () =>
  [prelude("heygen"), `"$HOME/${PLUGIN_RUN}/heygen" user me get 2>&1`, `echo "${MARK} checked $?"`].join("\n");

// ── Removing ─────────────────────────────────────────────────────

/**
 * Signs the program out and removes what the plugin put on the computer: its files, its program (only the one it
 * installed), and the sign-in it made. A person's own config of the same program (another asc profile) stays.
 */
export function removeScript(plugin: PluginId, program: PluginProgram | null): string {
  const out: string[] = [prelude(plugin), 'L="$P/login"', STOP_LOGIN];
  if (plugin === "whatsapp") out.push('[ -x "$B/wacli" ] && "$B/wacli" auth logout >/dev/null 2>&1');
  if (plugin === "x-api") out.push(`[ -x "$B/xurl" ] && "$B/xurl" auth apps remove ${X_APP} >/dev/null 2>&1`);
  // Through its launcher, so the session signed out (and revoked at HeyGen) is the plugin's, never a person's own. It
  // asks HeyGen over the network: given 15 seconds, so the folder still goes when HeyGen doesn't answer.
  if (plugin === "heygen") {
    out.push(
      `if [ -x "$HOME/${PLUGIN_RUN}/heygen" ]; then`,
      `  "$HOME/${PLUGIN_RUN}/heygen" auth logout >/dev/null 2>&1 &`,
      "  l=$!; n=0",
      '  while kill -0 "$l" 2>/dev/null && [ "$n" -lt 15 ]; do sleep 1; n=$((n+1)); done',
      '  kill "$l" 2>/dev/null',
      "fi",
    );
  }
  if (program) {
    out.push(
      `if [ -f "$P/version" ]; then rm -f "$B/${program.name}"; fi`,
      `rm -f "$HOME/${PLUGIN_RUN}/${program.name}"`,
    );
  }
  out.push('rm -rf "$P"', `echo "${MARK} removed"`);
  return out.join("\n");
}
