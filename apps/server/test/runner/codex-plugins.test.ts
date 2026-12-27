import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  accountPlugins,
  type CodexPlugin,
  CodexPluginWatch,
  openPlugins,
  putStandIn,
  RETRY_AFTER_MS,
} from "../../runner/codex-plugins";
import { removeDirs, tempDir, waitFor } from "./helpers";

/**
 * What Codex reads before it downloads a plugin (0.172.0 and 0.180.0): the version's folder, and the receipt beside it
 * naming the account's plugin. `codexSkips` is that check.
 */

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const MARKET = "openai-curated-remote";
const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 25, 12);
const mail = (version = "1.0.0"): CodexPlugin => ({
  marketplace: MARKET,
  name: "mail",
  version,
  remoteId: "plugin_mail",
});

function codexHome() {
  const home = tempDir("codex-plugins-");
  dirs.push(home);
  const base = path.join(home, "plugins", "cache", MARKET, "mail");
  const receipt = path.join(base, ".codex-remote-plugin-install.json");
  return {
    home,
    base,
    versions: () => readdirSync(base).filter((n) => !n.startsWith(".")),
    /** As Codex leaves a plugin it installed: its version alone, whole. */
    install: (version: string, text = version) => {
      mkdirSync(path.join(base, version, "skills"), { recursive: true });
      writeFileSync(path.join(base, version, "skills", "SKILL.md"), text);
      writeFileSync(receipt, JSON.stringify({ schema_version: 1, remote_plugin_id: "plugin_mail" }));
    },
    skill: (version: string) => readFileSync(path.join(base, version, "skills", "SKILL.md"), "utf8"),
    codexSkips: (version = "1.0.0") =>
      existsSync(path.join(base, version)) &&
      JSON.parse(readFileSync(receipt, "utf8")).remote_plugin_id === "plugin_mail",
  };
}

test("the account's plugins, from Codex's list: installed ones with a version; a name that is a path is left out", () => {
  const p = { name: "mail", version: "1.0.0", remotePluginId: "plugin_mail", installed: true };
  expect(
    accountPlugins({
      marketplaces: [
        {
          name: MARKET,
          plugins: [
            p,
            { ...p, name: "off", installed: false },
            { ...p, name: "local", remotePluginId: null },
            { ...p, name: "unversioned", version: null },
            { ...p, name: "../../sessions" },
            { ...p, name: "dots", version: ".." },
          ],
        },
        { name: "../x", plugins: [p] },
        { name: "empty" },
      ],
    }),
  ).toEqual([mail()]);
  for (const none of [null, undefined, "x", {}, { marketplaces: {} }]) expect(accountPlugins(none)).toEqual([]);
});

test("a plugin that fails is tried again later each time, and never more than a day later", async () => {
  const c = codexHome();
  let now = NOW;
  for (const wait of [...RETRY_AFTER_MS, 24 * 60 * MIN]) {
    expect(await putStandIn(c.home, mail(), now)).toBe(now + wait);
    openPlugins(c.home, now + wait - 1);
    expect(c.codexSkips()).toBe(true);
    now += wait;
    openPlugins(c.home, now);
    expect(c.codexSkips()).toBe(false);
  }
});

test("a failed update keeps the version that works, under the new one's name", async () => {
  const c = codexHome();
  c.install("1.9.0", "old");
  await putStandIn(c.home, mail("1.10.0"), NOW);
  // Codex loads the highest version: the copy, with the skills the agent had.
  expect(c.skill("1.10.0")).toBe("old");
  expect(c.skill("1.9.0")).toBe("old");
  expect(c.codexSkips("1.10.0")).toBe(true);
  // The one after it: copied from what Codex installed, and the last stand-in goes.
  await putStandIn(c.home, mail("1.11.0"), NOW);
  expect(c.versions().sort()).toEqual(["1.11.0", "1.9.0"]);
  expect(c.skill("1.11.0")).toBe("old");
  // Nothing is left beside the cache.
  expect(readdirSync(path.join(c.home, "plugins"))).toEqual(["cache"]);
});

test("what Codex installed is never touched", async () => {
  const c = codexHome();
  c.install("1.0.0");
  expect(await putStandIn(c.home, mail(), NOW)).toBeNull();
  openPlugins(c.home, NOW);
  expect(c.codexSkips()).toBe(true);
  expect(readdirSync(path.join(c.base, "1.0.0"))).toEqual(["skills"]);
});

test("a marker that can't be read, or a wait the clock made endless, is due now", async () => {
  const c = codexHome();
  await putStandIn(c.home, mail(), NOW);
  // The clock went back two days.
  openPlugins(c.home, NOW - 48 * 60 * MIN);
  expect(c.codexSkips()).toBe(false);
  openPlugins(c.home, NOW);
  expect(c.codexSkips()).toBe(true);
  writeFileSync(path.join(c.base, "1.0.0", ".agentes-retry.json"), "{");
  openPlugins(c.home, NOW);
  expect(c.codexSkips()).toBe(false);
});

test("half a stand-in, left by a runner that ended, goes after an hour", () => {
  const c = codexHome();
  const [old, fresh] = ["1", "2"].map((n) => path.join(c.home, "plugins", `.agentes-stand-in-${n}`)) as [
    string,
    string,
  ];
  for (const d of [old, fresh]) mkdirSync(d, { recursive: true });
  utimesSync(old, new Date(Date.now() - 61 * MIN), new Date(Date.now() - 61 * MIN));
  openPlugins(c.home);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(fresh)).toBe(true);
  // A home without plugins, or not there: nothing to do.
  openPlugins(path.join(c.home, "none"));
});

const listOf = (p: CodexPlugin) => ({
  marketplaces: [
    {
      name: p.marketplace,
      plugins: [{ name: p.name, version: p.version, remotePluginId: p.remoteId, installed: true }],
    },
  ],
});

function watch(home: string, over: { account?: boolean; startMs?: number; eachMs?: number } = {}) {
  const said: string[] = [];
  const w = new CodexPluginWatch({ home, account: true, log: (l) => said.push(l), startMs: 60_000, ...over });
  return { w, said };
}

test("a process waits for the plugins it lacks, and for no other", async () => {
  const c = codexHome();
  const { w, said } = watch(c.home);
  // Its list isn't here yet.
  expect(w.pending()).toBe(true);
  w.listed(listOf(mail()));
  expect(w.pending()).toBe(true);
  c.install("1.0.0");
  expect(w.pending()).toBe(false);
  await w.done;
  expect(said).toEqual(["codex plugins: 1 in the account, 1 installed now, 0 failed"]);

  const next = watch(c.home);
  next.w.listed(listOf(mail()));
  expect(next.w.pending()).toBe(false);
  expect(next.said).toEqual([]);
  // An older Codex, or an account without plugins.
  const none = watch(c.home);
  none.w.listed(null);
  expect(none.w.pending()).toBe(false);
});

test("a Codex slow to start takes nothing from its plugins' time", async () => {
  const c = codexHome();
  const { w } = watch(c.home, { startMs: 100, eachMs: 1 });
  await Bun.sleep(150);
  w.listed(listOf(mail()));
  expect(w.pending()).toBe(true);
  await waitFor(() => !w.pending());
  await w.done;
  expect(c.codexSkips()).toBe(true);
});

test("its time over, a plugin still missing waits for its next try, unless the folder is the person's own", async () => {
  const c = codexHome();
  const own = watch(c.home, { account: false, startMs: 0, eachMs: 1 });
  own.w.listed(listOf(mail()));
  await waitFor(() => !own.w.pending());
  await own.w.done;
  expect(existsSync(c.base)).toBe(false);
  expect(own.said).toEqual(["codex plugins: 1 in the account, 0 installed now, 1 failed"]);

  const first = watch(c.home, { startMs: 0, eachMs: 1 });
  first.w.listed(listOf(mail()));
  await waitFor(() => !first.w.pending());
  await first.w.done;
  expect(c.codexSkips()).toBe(true);
  // The next process has nothing to download.
  openPlugins(c.home);
  const second = watch(c.home);
  second.w.listed(listOf(mail()));
  expect(second.w.pending()).toBe(false);
});

test("two processes on one account count one failure once", async () => {
  const c = codexHome();
  const [a, b] = [watch(c.home, { startMs: 0, eachMs: 20 }), watch(c.home)];
  for (const { w } of [a, b]) w.listed(listOf(mail()));
  await waitFor(() => !a.w.pending());
  await a.w.done;
  expect(b.w.pending()).toBe(false);
  await b.w.done;
  const mark = JSON.parse(readFileSync(path.join(c.base, "1.0.0", ".agentes-retry.json"), "utf8"));
  expect(mark.times).toBe(1);
});
