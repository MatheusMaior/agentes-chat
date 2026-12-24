#!/usr/bin/env bun
/**
 * Rewrites the coding CLIs' pins (`packages/providers/src/cli-pins.ts`, ADR 0228 §6) from each vendor's latest stable
 * release, read by `readCliRelease` (`@agenteschat/providers/cli-releases`). Prints what changed; with nothing new it
 * leaves the file as it is. The `cli-pins` workflow runs it daily with `--check` and keeps one issue saying what is
 * behind; a person runs it and opens the pull request.
 *
 *   bun scripts/cli-pins.ts            rewrite the file
 *   bun scripts/cli-pins.ts --check    say what is new, change nothing (exit 1 when something is)
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLI_PINS, type CliBuild, type CliPin, PIN_CLIS, type PinCli } from "../packages/providers/src/cli-pins";
import { type CliRelease, isNewerVersion, readCliRelease } from "../packages/providers/src/cli-releases";

const FILE = path.join(import.meta.dir, "../packages/providers/src/cli-pins.ts");

/** One CLI's entry as the file writes it. */
function render(cli: PinCli, pin: CliPin): string {
  const build = (p: string, b: CliBuild) =>
    [
      `      ${JSON.stringify(p)}: {`,
      `        url: ${JSON.stringify(b.url)},`,
      `        hash: ${b.hash.algorithm}(${JSON.stringify(b.hash.value)}),`,
      `        archive: ${JSON.stringify(b.archive)},`,
      ...(b.strip ? [`        strip: ${b.strip},`] : []),
      `        executable: ${JSON.stringify(b.executable)},`,
      ...(b.launch?.length ? [`        launch: ${JSON.stringify(b.launch)},`] : []),
      ...(b.from ? [`        from: ${JSON.stringify(b.from)},`] : []),
      "      },",
    ].join("\n");
  const builds = Object.entries(pin.builds)
    .map(([p, b]) => build(p, b as CliBuild))
    .join("\n");
  return `  ${cli}: {\n    version: ${JSON.stringify(pin.version)},\n    builds: {\n${builds}\n    },\n  },`;
}

const check = process.argv.includes("--check");
let source = readFileSync(FILE, "utf8");
const changed: string[] = [];
for (const cli of PIN_CLIS) {
  let next: CliRelease;
  try {
    next = await readCliRelease(cli, { known: CLI_PINS[cli], githubToken: process.env.GITHUB_TOKEN });
  } catch (err) {
    console.error(`${cli}: kept ${CLI_PINS[cli].version} (${err instanceof Error ? err.message : String(err)})`);
    continue;
  }
  if (JSON.stringify(next) === JSON.stringify(CLI_PINS[cli])) continue;
  // A pin never goes down: a vendor that moved back is waited out.
  const offered = next.behind ?? next.version;
  if (isNewerVersion(CLI_PINS[cli].version, offered)) {
    console.error(`${cli}: kept ${CLI_PINS[cli].version} (the vendor's ${offered} is older)`);
    continue;
  }
  changed.push(`${cli} ${CLI_PINS[cli].version} → ${next.version}`);
  // Each entry starts at `  <cli>: {` and ends at the first `  },` at its own depth.
  const start = source.indexOf(`\n  ${cli}: {\n`);
  const end = source.indexOf("\n  },", start + 1);
  if (start < 0 || end < 0) throw new Error(`${cli}: its entry isn't where it should be`);
  source = `${source.slice(0, start + 1)}${render(cli, next)}${source.slice(end + "\n  },".length)}`;
}
// The address constants above the list stay as they were; the entries carry their own.
if (changed.length) {
  console.log(changed.join("\n"));
  if (check) process.exit(1);
  writeFileSync(FILE, source);
} else console.log("every pin is current");
