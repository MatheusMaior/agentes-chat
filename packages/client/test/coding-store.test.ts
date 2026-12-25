import { expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { ComputerDevice, CustomServer, CustomTool } from "../src/api/types";
import {
  codingStoreApp,
  codingStoreApps,
  codingStoreSearch,
  computerAppOpeners,
  isT3Server,
  orcaDevices,
  orcaSetup,
  t3Servers,
} from "../src/lib/coding-store";
import { availableMaestriComputers, wireFields } from "../src/lib/maestri-pairing";
import { rankStore } from "../src/lib/store-search";

test("coding apps have their own store keys and open the right setup", () => {
  expect(codingStoreApp("coding:t3")).toMatchObject({
    provider: "t3",
    category: "dev",
    label: "T3 Code",
    target: "mcp",
  });
  expect(codingStoreApp("coding:orca")).toMatchObject({
    provider: "orca",
    category: "dev",
    label: "Orca",
    target: "computer",
  });
  expect(codingStoreApp("coding:maestri")).toMatchObject({
    provider: "maestri",
    category: "dev",
    label: "Maestri",
    target: "computer",
    iconUrl: "/brands/maestri.png",
  });
  expect(codingStoreApp("t3")).toBeUndefined();
  expect(codingStoreApp("plugin:orca")).toBeUndefined();
});

test("computer settings receive only device ids and each pairing opens its own editor", () => {
  const opened: string[] = [];
  const open = computerAppOpeners((id) => opened.push(`computer ${id}`), {
    maestri: (id) => opened.push(`pairing ${id}`),
  });
  open("t3", "server");
  open("maestri", "link");
  open("orca", "desktop");
  expect(opened).toEqual(["pairing link", "computer desktop"]);
});

test("store search finds coding apps by name, CLI, localized category and description", () => {
  const i18n = i18next.createInstance();
  void i18n.init({ lng: "pt-BR", fallbackLng: "en", resources, initAsync: false });
  const t = i18n.t as TFunction;
  const find = (query: string) =>
    rankStore(codingStoreApps, query, (app) => codingStoreSearch(t, app)).map((hit) => hit.item.provider);
  expect(find("T3 Code")[0]).toBe("t3");
  expect(find("t3code")[0]).toBe("t3");
  expect(find("orca-ide")[0]).toBe("orca");
  expect(find("maestri wire")[0]).toBe("maestri");
  expect(find("repositorios locais")[0]).toBe("orca");
  for (const query of ["coding", "programacao", "desenvolvimento"]) {
    expect(find(query)).toEqual(expect.arrayContaining(["t3", "orca", "maestri"]));
  }
});

test("Wire requires a fresh pairing per computer and a pinned key on the tailnet", () => {
  const computers = [
    { id: "laptop", label: "Laptop" },
    { id: "desk", label: "Desktop" },
  ];
  expect(availableMaestriComputers({ computers, links: [{ machineId: "laptop" }] })).toEqual(computers.slice(1));
  expect(availableMaestriComputers()).toEqual([]);
  const securityKey = Array(32).fill("AB").join(":");
  expect(wireFields("7434", "", "")).toBeNull();
  expect(wireFields("7434", "100.65.0.31", securityKey)).toBeNull();
  expect(wireFields("7434", "100.65.0.31", "ab".repeat(32))).toBeNull();
  for (const host of [
    "127.0.0.1",
    "100.100.100.200",
    "100.65.0.999",
    "100.128.0.1",
    "100.63.255.254",
    "https://example.com",
  ]) {
    expect(wireFields("7434", host, securityKey)).toBe("coding.maestriUntrusted");
  }
  expect(wireFields("7434", "100.65.0.31", "")).toBe("coding.maestriUntrusted");
  expect(wireFields("7434", "100.65.0.31", "ab:cd")).toBe("coding.maestriUntrusted");
  for (const port of ["0", "65536", "-1", "77.1", "bad"])
    expect(wireFields(port, "", "")).toBe("errors.said.checkAddress");
});

test("T3 discovery keeps every renamed team account and ignores personal accounts and lookalikes", () => {
  const createdAt = "2026-10-01T12:00:00.000Z";
  const launch: CustomTool = {
    name: "t3_thread_launch",
    description: "Start a thread",
    label: "Start a thread",
    readOnlyHint: false,
    access: null,
    firstSeenAt: createdAt,
  };
  const team: CustomServer = {
    id: "team",
    serverUrl: "https://tools.example.com/mcp",
    label: "Build box",
    authType: "oauth",
    tools: [launch],
    reviewedAt: null,
    createdAt,
  };
  const other = { ...team, id: "other", ownerUserId: null, label: "Project B" };
  const personal = { ...team, id: "personal", ownerUserId: "sam" };
  const lookalike = { ...team, id: "fake", label: "T3 Code", tools: [{ ...launch, name: "t3_thread_launch_preview" }] };
  expect(isT3Server({ ...lookalike, tools: [] })).toBe(false);
  expect(t3Servers([personal, team, lookalike, other])).toEqual([team, other]);
});

const mac: ComputerDevice = {
  id: "mac",
  machineKind: "connected",
  name: "Build box",
  description: "",
  os: "darwin",
  arch: "arm64",
  hostname: "build",
  cpus: 12,
  memoryGb: 36,
  ownerUserId: "sam",
  belongsToWorkspace: false,
  spill: { own: true },
  systemMode: false,
  audience: { mode: "owner", userIds: [], roleIds: [] },
  status: { kind: "ready" },
  maxTasks: 1,
  toolchains: { orca: "1.0" },
  lastSeenAt: null,
  mayUse: true,
  mayManage: true,
  phones: [],
};

test("Orca needs both computer access and explicit command access, including on older servers", () => {
  expect(
    orcaDevices([mac, { ...mac, commandsAllowed: false }, { ...mac, commandsAllowed: true, mayUse: false }]),
  ).toEqual([]);
});

test("Orca recognizes each platform's IDE and excludes the Linux screen reader and empty toolchains", () => {
  const darwin = { ...mac, commandsAllowed: true };
  const linux = { ...darwin, id: "linux", os: "linux", toolchains: { "orca-ide": "1.0" } };
  expect(
    orcaDevices([
      darwin,
      { ...darwin, os: "linux" },
      { ...darwin, toolchains: {} },
      { ...darwin, toolchains: { orca: "" } },
      { ...linux, os: "win32" },
      linux,
    ]),
  ).toEqual([darwin, linux]);
});

test("a connected computer says the one thing Orca still needs there, until it is ready", () => {
  const mac = {
    id: "mac",
    machineKind: "connected",
    os: "darwin",
    ownerUserId: "me",
    mayUse: true,
    commandsAllowed: false,
    status: { kind: "ready" },
    toolchains: {},
  } as unknown as ComputerDevice;
  const needs = (d: Partial<ComputerDevice>, here?: string) =>
    orcaSetup([{ ...mac, ...d }], "me", here).waiting.map((row) => row.need);
  expect(needs({ status: { kind: "offline" } as ComputerDevice["status"] })).toEqual(["online"]);
  expect(needs({})).toEqual(["commands"]);
  expect(needs({ commandsAllowed: true })).toEqual(["app"]);
  // On Linux, "orca" is the screen reader.
  expect(needs({ os: "linux", commandsAllowed: true, toolchains: { orca: "present" } })).toEqual(["app"]);
  const done = orcaSetup([{ ...mac, commandsAllowed: true, toolchains: { orca: "present" } }], "me");
  expect(done).toMatchObject({ waiting: [], ready: [{ id: "mac" }] });
  // Orca doesn't run on Windows, and a colleague's computer is theirs to set up, unless the person is on it.
  expect(needs({ os: "windows" })).toEqual([]);
  expect(needs({ ownerUserId: "ana" })).toEqual([]);
  expect(needs({ ownerUserId: "ana" }, "mac")).toEqual(["commands"]);
});
