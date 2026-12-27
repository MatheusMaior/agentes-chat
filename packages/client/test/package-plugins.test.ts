import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { PackageCard } from "../src/api/types";
import { actionCardOf } from "../src/lib/action-cards";
import { packagePluginRows } from "../src/lib/package-plugins";
import type { PluginInstall, PluginRecipe } from "../src/plugins/types";

const t = ((key: string) => key) as TFunction;
const owner = "u-editor";
const agents = ["luma", "cadu"].map((handle) => ({ id: `a-${handle}`, handle, canManage: true }));
const card: PackageCard = {
  kind: "agent_package",
  state: "installed",
  forUserId: owner,
  sourceMessageId: "message",
  fileId: "team",
  version: 1,
  digest: "f".repeat(64),
  name: "Studio",
  description: "",
  agents: agents.map(({ handle }) => ({ handle, name: handle, role: "Editor", appearance: {}, skills: [] })),
  agentIds: agents.map(({ id }) => id),
  totals: { skills: 0, pages: 0, columns: 0, tasks: 0, routines: 0, scripts: 0 },
  schedules: [],
  plugins: [{ plugin: "heygen", agent: "luma", why: "Record the weekly video." }],
};
const heygen: PluginRecipe = {
  id: "heygen",
  category: "marketing",
  brand: "heygen",
  brandColor: null,
  program: {
    name: "heygen",
    version: "0.13.0",
    source: "https://github.com/heygen-com/heygen-cli",
    license: "Apache-2.0",
  },
  steps: ["program", "device", "check"],
  fields: [],
  notice: null,
  keyOnServer: false,
};
const install = (status: PluginInstall["status"], agentId = "a-luma"): PluginInstall => ({
  id: `pi-${status}`,
  plugin: "heygen",
  agentId,
  status,
  step: null,
  account: null,
  error: null,
  version: null,
  machine: null,
  detail: {},
  installedByUserId: owner,
  readyAt: null,
  checkedAt: null,
  createdAt: "2026-12-15T12:00:00Z",
  updatedAt: "2026-12-15T12:00:00Z",
});
const row = (
  installs: PluginInstall[] = [],
  options: { user?: string; receipt?: PackageCard; team?: typeof agents; may?: boolean; recipes?: PluginRecipe[] } = {},
) =>
  packagePluginRows(
    t,
    options.receipt ?? card,
    options.user ?? owner,
    options.recipes ?? [heygen],
    installs,
    options.team ?? agents,
    options.may ?? true,
  )[0];

test("its sender installs it on the agent the package made, once the package is in, then follows the install", () => {
  expect(row()).toMatchObject({
    plugin: "heygen",
    label: "plugins.heygen.name",
    handle: "@luma",
    agentId: "a-luma",
    installId: null,
    action: "agentPackage.installPlugin",
    note: null,
    ready: false,
  });
  // Before the package is in, or for anyone else: the request alone.
  for (const options of [{ receipt: { ...card, state: "pending" as const } }, { user: "u-other" }])
    expect(row([], options)).toMatchObject({ action: null, note: null, ready: false });
  expect(row([install("installing")])).toMatchObject({ action: "plugins.settings.resume", installId: "pi-installing" });
  expect(row([install("waiting")])).toMatchObject({ action: "plugins.settings.resume", installId: "pi-waiting" });
  expect(row([install("ready")])).toMatchObject({ action: "actionCard.connected", installId: "pi-ready", ready: true });
  // Someone else's under way is theirs to finish.
  for (const status of ["installing", "waiting"] as const)
    expect(row([{ ...install(status), installedByUserId: "u-other" }])).toMatchObject({ action: null, note: null });
  // Theirs whose code ran out is installed again from the start; the sender's own asks for a new code where it is.
  const ranOut = { ...install("waiting"), detail: { expired: true } };
  expect(row([{ ...ranOut, installedByUserId: "u-other" }])).toMatchObject({
    action: "plugins.flow.tryAgain",
    installId: null,
  });
  expect(row([ranOut])).toMatchObject({ action: "plugins.settings.resume", installId: "pi-waiting" });
  // One that stopped is installed again from the start.
  expect(row([install("failed")])).toMatchObject({ action: "plugins.flow.tryAgain", installId: null });
  expect(row([install("broken")])).toMatchObject({ action: "plugins.settings.reconnect", installId: null });
  // Another agent's HeyGen is not this one's.
  expect(row([install("ready", "a-cadu")])).toMatchObject({ action: "agentPackage.installPlugin", ready: false });
});

test("the agent is the receipt's, whatever its handle now; who may not install it is told who does", () => {
  const renamed = agents.map((a) => (a.handle === "luma" ? { ...a, handle: "luz" } : a));
  expect(row([], { team: renamed })).toMatchObject({ handle: "@luz", agentId: "a-luma" });
  expect(row([], { may: false })).toMatchObject({ action: null, note: "agentPackage.pluginAsk" });
  const notMine = agents.map((a) => ({ ...a, canManage: false }));
  expect(row([], { team: notMine })).toMatchObject({ action: null, note: "agentPackage.pluginAsk" });
  // The agent gone, or a server that doesn't install it: unavailable.
  expect(row([], { team: agents.filter((a) => a.handle !== "luma") })).toMatchObject({
    action: null,
    note: "agentPackage.unavailable",
    handle: "@luma",
  });
  expect(row([], { recipes: [] })).toMatchObject({ action: null, note: "agentPackage.unavailable" });
  // A plugin this app doesn't know isn't drawn.
  expect(
    packagePluginRows(
      t,
      { ...card, plugins: [{ plugin: "fax", agent: "luma", why: "?" }] },
      owner,
      [],
      [],
      agents,
      true,
    ),
  ).toEqual([]);
});

test("a card's plugins are read as its MCPs are", () => {
  const meta = (plugins: unknown) => ({ actionCard: { ...card, plugins } });
  expect(actionCardOf(meta(card.plugins))).toMatchObject({ plugins: card.plugins });
  expect(actionCardOf(meta(undefined))).toMatchObject({ kind: "agent_package" });
  for (const bad of ["heygen", [{ plugin: "heygen", agent: "luma" }], [{ plugin: 1, agent: "luma", why: "" }], [null]])
    expect(actionCardOf(meta(bad))).toBeNull();
});
