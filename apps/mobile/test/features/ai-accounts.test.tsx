import { expect, test } from "bun:test";
import type { AiAccounts, ApiClient, Credential } from "@agenteschat/client";
import { fakeMachinesOf } from "../../../web/test/fake-api";
import {
  asked,
  controls,
  field,
  meWithRole,
  ORG_ID,
  phone,
  press,
  seedState,
  show,
  type,
  until,
  words,
} from "../render";

const { RenameAiAccountScreen } = await import("../../src/features/ai/AiAccounts");
const { AiAccountScreen } = await import("../../src/features/ai/AiHubScreens");
const { ConnectAiStart } = await import("../../src/features/ai/ConnectAi");
const { UsageScreen } = await import("../../src/features/usage/UsageScreen");

/** IA e uso on Contas, the list of every AI. */
const AccountList = () => <UsageScreen opens="accounts" />;

type Account = AiAccounts["accounts"][number];
const EMAIL = "ana@example.com";

/** One of my Claude logins on the office computer, signed out unless said. */
const login = (over: Partial<Account> = {}): Account => ({
  id: "a1",
  kind: "claude_code",
  label: "Claude",
  email: EMAIL,
  plan: "max",
  status: "signed_out",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "office",
  computer: "Office",
  ...over,
});
const computer = (machineId: string, name: string): AiAccounts["computers"][number] => ({
  machineId,
  name,
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
});

/** My two computers, the laptop first, with these logins on them. */
const withLogins =
  (accounts: Account[]) =>
  (api: ApiClient): void => {
    const fake = fakeMachinesOf.get(api);
    fake?.pair({ id: "laptop", name: "Laptop" });
    fake?.pair({ id: "office", name: "Office" });
    fake?.setAiAccounts({ accounts, computers: [computer("laptop", "Laptop"), computer("office", "Office")] });
  };

test("an account signed out goes to a sign-in of its own, a coding plan's to its new key", async () => {
  for (const [account, button] of [
    [login(), "Sign in again"],
    [login({ kind: "codex", email: null }), "Sign in again"],
    [login({ provider: "zai", email: null }), "Replace the key"],
  ] as const) {
    await show(<AiAccountScreen accountId="a1" />, { server: withLogins([account]) });
    await press(button);
    expect(phone.opened).toEqual(["/connect-ai?again=a1"]);
  }
});

test("that sign-in is for that very login, where it lives, though another of the same plan is free", async () => {
  const state = seedState();
  await show(<ConnectAiStart />, {
    state,
    params: { again: "a1" },
    server: withLogins([login({ id: "free", status: "active", machineId: "laptop" }), login()]),
  });
  expect(words()).toStartWith("Sign in to Claude again");
  await press("Sign in with Claude");
  expect(asked(state, "machines.beginAccountLogin")).toEqual([
    [ORG_ID, "office", "claude_code", { accountId: "a1", email: EMAIL }],
  ]);
});

test("with no agent of mine, that login is signed in on the computer it lives on, never taken for done by another", async () => {
  for (const [lives, other] of [
    ["office", "laptop"],
    ["laptop", "office"],
  ] as const) {
    const state = seedState();
    for (const a of state.agents) a.ownerUserId = "u-joao";
    const accounts = [login({ id: "free", status: "active", machineId: other }), login({ machineId: lives })];
    await show(<ConnectAiStart />, {
      state,
      params: { again: "a1" },
      server: withLogins(accounts),
    });
    expect(controls()).not.toContain("Done");
    await press("Sign in with Claude");
    expect(asked(state, "machines.beginAccountLogin")).toEqual([
      [ORG_ID, lives, "claude_code", { accountId: "a1", email: EMAIL }],
    ]);
  }
});

test("an account is renamed on a screen of its own: the keyboard waits for a tap, Save for a new name", async () => {
  // A server from before the accounts' own pages sends no `hub`: there the row's tap is the menu.
  const older = (api: ApiClient) => {
    withLogins([login({ id: "a2" })])(api);
    const { aiAccounts } = api.machines;
    api.machines.aiAccounts = async (...args) => ({ ...(await aiAccounts(...args)), hub: undefined });
  };
  for (const [screen, server, menu, accountId] of [
    [<AiAccountScreen key="page" accountId="a1" />, withLogins([login()]), "Options", "a1"],
    [<AccountList key="list" />, older, EMAIL, "a2"],
  ] as const) {
    await show(screen, { server });
    await press(menu);
    await press("Rename");
    expect(phone.opened).toEqual([{ pathname: "/ai-account-rename", params: { machineId: "office", accountId } }]);
  }
  const state = seedState();
  await show(<RenameAiAccountScreen machineId="office" accountId="a1" />, { state, server: withLogins([login()]) });
  expect(document.activeElement === field("Name")).toBe(false);
  expect(controls()).toEqual(["Save (off)"]);
  await type("Name", "  Ana's   Claude ");
  await press("Save");
  expect(asked(state, "machines.renameAccount")).toEqual([[ORG_ID, "office", "a1", "Ana's Claude"]]);
  expect(phone.back).toBe(1);
});

const KEY: Credential = {
  id: "k1",
  provider: "anthropic",
  label: "Team key",
  keyHint: "7f2a",
  createdAt: "2026-10-01T00:00:00.000Z",
  revokedAt: null,
};

test("a new key replaces the old one in a sheet: hidden as it is typed, sent once, the sheet gone once it is saved", async () => {
  const state = seedState();
  state.credentials = [{ ...KEY }];
  let saved = () => {};
  const sent: unknown[] = [];
  await show(<AccountList />, {
    state,
    server: (api) => {
      const rotate = api.agents.rotateCredential;
      api.agents.rotateCredential = async (...args) => {
        sent.push(args);
        const done = await rotate(...args);
        await new Promise<void>((resolve) => {
          saved = resolve;
        });
        return done;
      };
    },
  });
  await press(/^Team key/);
  await press("Replace the key");
  expect(field("Replace Team key").type).toBe("password");
  await type("Replace Team key", "short");
  expect(controls()).toEqual(["Save key (off)"]);
  await type("Replace Team key", " fake-key-for-tests ");
  await press("Save key");
  expect(controls()).toEqual(["Save key (off)"]);
  expect(sent).toEqual([[ORG_ID, "k1", { apiKey: "fake-key-for-tests" }]]);
  saved();
  await until(() => expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0));
});

test("while the workspace is on hold nothing is added and no key replaced, only taken away", async () => {
  for (const held of [false, true]) {
    const state = seedState();
    state.credentials = [{ ...KEY }];
    const org = state.me?.organizations[0];
    if (org && held) org.standing = { state: "hold", reason: "payment" };
    await show(<AccountList />, {
      state,
      server: (api) => fakeMachinesOf.get(api)?.setSetup({ state: "ready" }),
    });
    expect(controls().includes("Connect an AI")).toBe(!held);
    await press(/^Team key/);
    expect(controls()).toEqual(["Make default", ...(held ? [] : ["Replace the key"]), "Delete"]);
  }
});

test("everyone sees which keys the workspace has; only who manages them opens one", async () => {
  for (const permissions of [["manage_credentials"], []] as const) {
    const state = seedState();
    meWithRole(state, [...permissions]);
    state.credentials = [{ ...KEY }];
    await show(<AccountList />, { state });
    const row = controls().find((name) => name.startsWith("Team key"));
    expect(row?.endsWith("(off)")).toBe(permissions.length === 0);
  }
});
