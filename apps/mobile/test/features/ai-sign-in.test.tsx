import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  type AccountLoginStatus,
  type AiAccounts,
  type ApiClient,
  ApiError,
  type MachineAccount,
} from "@agenteschat/client";
import { LOGIN_RECONNECT_MS } from "@agenteschat/client/lib/machines";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { fakeAgentBrain, fakeMachinesOf } from "../../../web/test/fake-api";
import {
  ATLAS_ID,
  asked,
  controls,
  field,
  ORG_ID,
  phone,
  press,
  seedState,
  settle,
  show,
  type,
  until,
  words,
} from "../render";

const { AddAccount } = await import("../../src/features/ai/AddAccount");
const { ConnectAiStart } = await import("../../src/features/ai/ConnectAi");

const account = (id: string, email: string, over: Partial<MachineAccount> = {}): MachineAccount => ({
  id,
  kind: "claude_code",
  label: "Claude",
  email,
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  ...over,
});

let client: QueryClient | undefined;
/** Hands the test the app's cache: `readAgain` stands in for the next poll. */
const Client = () => {
  client = useQueryClient();
  return null;
};
async function readAgain() {
  await client?.invalidateQueries();
  await settle();
}

const OFFLINE = new ApiError(503, "machine.offline", "The computer is offline");
const CODE = "a-code-of-this-sign-in#st4te";

/**
 * Claude's sign-in begun on the office computer. `answer`: what the computer says of it when asked, now and later
 * (`flow.answer`); an error is a read that failed.
 */
async function signIn(
  answer: AccountLoginStatus | Error,
  props: Partial<ComponentProps<typeof AddAccount>> = {},
  patch?: (api: ApiClient) => void,
) {
  const state = seedState();
  const flow = { state, answer, added: [] as string[], used: [] as string[] };
  await show(
    <>
      <Client />
      <AddAccount
        machineId="office"
        kind="claude_code"
        computer="Office"
        onAdded={(a) => void flow.added.push(a.id)}
        {...props}
      />
    </>,
    {
      state,
      server: (api) => {
        api.machines.accountLogin = async () => {
          if (flow.answer instanceof Error) throw flow.answer;
          return flow.answer;
        };
        patch?.(api);
        fakeMachinesOf.get(api)?.setAiAccounts({
          accounts: [{ ...account("mine", "ana@example.com"), machineId: "x", computer: "X" }],
          computers: [],
        });
      },
    },
  );
  await press("Sign in with Claude");
  await settle();
  return flow;
}

const began = (flow: { state: ReturnType<typeof seedState> }) =>
  asked(flow.state, "machines.beginAccountLogin").map((args) => args.slice(1));

describe("whose account a sign-in brings back", () => {
  test("no address is asked for: Claude's page picks the account, the one it is for is only its hint", async () => {
    const flow = await signIn({ state: "waiting" }, { email: "ana@example.com" });
    expect(document.querySelectorAll("input, textarea")).toHaveLength(1);
    expect(field(/code/i).value).toBe("");
    expect(began(flow)).toEqual([["office", "claude_code", { email: "ana@example.com" }]]);
  });

  test("the account it was for thinks at once", async () => {
    const flow = await signIn(
      { state: "done", account: account("new", "Ana@example.com") },
      { email: "ana@example.com" },
    );
    expect(flow.added).toEqual(["new"]);
  });

  test("another one never thinks by itself: it says both addresses, and is used or taken off as the person says", async () => {
    const other: AccountLoginStatus = { state: "done", account: account("new", "bia@example.com") };
    const kept = await signIn(other, { email: "ana@example.com" });
    expect(words()).toContain("bia@example.com");
    expect(words()).toContain("ana@example.com");
    expect(kept.added).toEqual([]);
    await press("Use bia@example.com");
    expect(kept.added).toEqual(["new"]);
    expect(asked(kept.state, "machines.removeAccount")).toEqual([]);

    const left = await signIn(other, { email: "ana@example.com" });
    await press("Try again");
    expect(asked(left.state, "machines.removeAccount")).toEqual([[ORG_ID, "office", "new"]]);
    expect(left.added).toEqual([]);
    // From the start, with a sign-in of its own.
    await press("Sign in with Claude");
    expect(began(left)).toHaveLength(2);
  });

  test("signing in again as someone else keeps that account for its agents only when the person says so", async () => {
    const [came, props] = [
      { state: "failed", signedInAs: "bia@example.com" },
      { email: "ana@example.com", again: "mine" },
    ] as const;
    let keep = () => {};
    const flow = await signIn(came, props, (api) => {
      const { keepSignedInAccount } = api.machines;
      api.machines.keepSignedInAccount = async (...args) => {
        const kept = await keepSignedInAccount(...args);
        await new Promise<void>((resolve) => {
          keep = resolve;
        });
        return kept;
      };
    });
    expect(began(flow)).toEqual([["office", "claude_code", { accountId: "mine", email: "ana@example.com" }]]);
    expect(words()).toContain("bia@example.com");
    expect(words()).toContain("ana@example.com");
    expect(flow.added).toEqual([]);
    await press("Use bia@example.com");
    expect(controls()).toEqual(["Try again (off)", "Use bia@example.com (off)"]);
    keep();
    expect(asked(flow.state, "machines.keepSignedInAccount")).toEqual([[ORG_ID, "office", "mine", "bia@example.com"]]);
    await until(() => expect(flow.added).toEqual(["mine"]));

    // Refused: said, with nothing added.
    const refused = await signIn(came, props, (api) => {
      api.machines.keepSignedInAccount = async () => {
        throw new ApiError(409, "machine.offline", "offline");
      };
    });
    const said = words();
    await press("Use bia@example.com");
    expect(words()).not.toBe(said);
    expect(controls()).toEqual(["Try again", "Use bia@example.com"]);
    expect(refused.added).toEqual([]);

    // Starting over takes nothing off, however the computer tells of the other one: it is still the person's account.
    for (const answer of [came, { state: "done", account: account("mine", "bia@example.com") }] as const) {
      const again = await signIn(answer, props);
      expect(words()).toContain("bia@example.com");
      await press("Try again");
      expect(asked(again.state, "machines.removeAccount")).toEqual([]);
      expect(asked(again.state, "machines.keepSignedInAccount")).toEqual([]);
    }
  });

  test("an account already here is named, and offered to the agent in view only while it is free", async () => {
    const used: string[] = [];
    const onUse = (a: MachineAccount) => void used.push(a.id);
    const came = (over: Partial<MachineAccount> = {}): AccountLoginStatus => ({
      state: "failed",
      duplicate: { label: "Claude 2", account: account("had", "bia@example.com", over) },
    });
    for (const [status, props, offers] of [
      [came(), { onUse }, true],
      [came(), {}, false],
      [came({ usedBy: ["Ada"] }), { onUse }, false],
      [came({ status: "signed_out" }), { onUse }, false],
    ] as const) {
      await signIn(status, props);
      expect(words()).toContain("bia@example.com");
      expect(controls()).toEqual(["Try again", ...(offers ? ["Use bia@example.com"] : [])]);
    }
    await signIn(came(), { onUse });
    await press("Use bia@example.com");
    expect(used).toEqual(["had"]);
  });
});

describe("a sign-in while the computer or the server is away", () => {
  afterEach(() => void setSystemTime());

  test("reads that fail for a while say Reconnecting with the same sign-in kept, then that the computer didn't answer", async () => {
    const flow = await signIn(OFFLINE);
    expect(words()).toContain("Reconnecting…");
    expect(field(/code/i).value).toBe("");
    flow.answer = { state: "waiting" };
    await readAgain();
    expect(words()).not.toContain("Reconnecting…");
    expect(began(flow)).toHaveLength(1);
    flow.answer = OFFLINE;
    await readAgain();
    expect(words()).toContain("Reconnecting…");
    setSystemTime(new Date(Date.now() + LOGIN_RECONNECT_MS + 1000));
    await readAgain();
    expect(words()).toContain("No answer from Office.");
    expect(controls()).toEqual(["Try again"]);
  });

  test("what the computer says is never waited out: a read refused for good, a sign-in failed or out of time", async () => {
    for (const [answer, line] of [
      [new ApiError(403, "machine.forbidden", "No"), "Try again"],
      [{ state: "failed" }, "Try again"],
      [{ state: "expired" }, "The time to sign in ran out."],
    ] as const) {
      await signIn(answer);
      expect(words()).toContain(line);
      expect(words()).not.toContain("Reconnecting…");
      expect(controls()).toEqual(["Try again"]);
    }
  });

  test("a sign-in the computer won't start says why", async () => {
    await signIn({ state: "waiting" }, {}, (api) => {
      api.machines.beginAccountLogin = async () => {
        throw new ApiError(409, "account.claude_login_starting", "Not ready", { computer: "Office" });
      };
    });
    expect(words()).toContain("getting ready on Office");
    expect(controls()).toEqual(["Try again"]);
  });

  test("a code goes by itself as it lands, and one that couldn't go is never called wrong", async () => {
    const waiting: AccountLoginStatus = { state: "waiting" };
    const flow = await signIn(waiting);
    await type(/code/i, CODE);
    await until(() => expect(asked(flow.state, "machines.sendAccountCode")).toHaveLength(1));

    for (const [error, says] of [
      [OFFLINE, "No answer from Office."],
      [new ApiError(400, "machine.bad_code", "No"), "Check it and try again."],
    ] as const) {
      await signIn(waiting, {}, (api) => {
        api.machines.sendAccountCode = async () => {
          throw error;
        };
      });
      await type(/code/i, CODE);
      await until(() => expect(words()).toContain(says));
      expect(field(/code/i).value).toBe(CODE);
    }
  });
});

describe("a plan's page for an agent", () => {
  /** Claude's plan page for Atlas; `computer.online` is what the page reads next. */
  async function planPage(online: boolean, host = false) {
    const state = seedState();
    const computer = { machineId: "office", name: "Office", online };
    for (const a of state.agents) a.ownerUserId = "u-walter";
    await show(
      <>
        <Client />
        <ConnectAiStart />
      </>,
      {
        state,
        params: { plan: "claude", agentId: ATLAS_ID },
        server: (api) => {
          api.agents.brain = async () => fakeAgentBrain(ATLAS_ID, { computer: { ...computer }, ownSignIn: false });
          fakeMachinesOf.get(api)?.pair({
            id: "office",
            name: "Office",
            online,
            ...(host ? { kind: "host", lastSeenAt: null } : {}),
          });
        },
      },
    );
    const now = async (next: boolean) => {
      computer.online = next;
      await readAgain();
    };
    return { state, now };
  }

  test("its computer offline: said alone, with a key as the way on; the steps come with it", async () => {
    const page = await planPage(false);
    expect(words()).not.toContain("Sign in with Claude");
    expect(controls()).toContain("Use an API key now");
    expect(words()).toMatch(/Office\b.*offline/i);
    await page.now(true);
    expect(controls()).toContain("Sign in with Claude");
    expect(controls()).not.toContain("Use an API key now");
  });

  test("offline under a sign-in, the steps stay with nothing over them, and the same sign-in goes on", async () => {
    const page = await planPage(true);
    await press("Sign in with Claude");
    await page.now(false);
    expect(words()).not.toMatch(/offline/i);
    expect(controls()).not.toContain("Use an API key now");
    // A code that lands meanwhile waits in its field for Send.
    await type(/code/i, CODE);
    expect(controls()).toContain("Send to Office (off)");
    await page.now(true);
    expect(asked(page.state, "machines.sendAccountCode")).toEqual([]);
    await press("Send to Office");
    await until(() => expect(asked(page.state, "machines.sendAccountCode")).toHaveLength(1));
    expect(asked(page.state, "machines.beginAccountLogin")).toHaveLength(1);
    expect(asked(page.state, "machines.cancelAccountLogin")).toEqual([]);
  });

  test("with no agent of mine yet, a computer that goes away under a sign-in keeps the steps too", async () => {
    const state = seedState();
    for (const a of state.agents) a.ownerUserId = "u-joao";
    const office = (online: boolean): AiAccounts => ({
      accounts: [],
      computers: [
        {
          machineId: "office",
          name: "Office",
          online,
          mine: true,
          canAdd: true,
          keys: true,
          brains: { claude_code: true, codex: true },
        },
      ],
    });
    let goes = () => {};
    const page = (
      <>
        <Client />
        <ConnectAiStart />
      </>
    );
    await show(page, {
      state,
      params: { plan: "claude" },
      server: (api) => {
        const machines = fakeMachinesOf.get(api);
        machines?.pair({ id: "office", name: "Office" });
        machines?.setAiAccounts(office(true));
        goes = () => machines?.setAiAccounts(office(false));
      },
    });
    await press("Sign in with Claude");
    goes();
    await readAgain();
    await type(/code/i, CODE);
    expect(field(/code/i).value).toBe(CODE);
    expect(asked(state, "machines.cancelAccountLogin")).toEqual([]);
  });

  test("the server's own computer connecting for the first time keeps the steps in view, with no key over the wait", async () => {
    await planPage(false, true);
    expect(words()).toContain("connects within a minute");
    expect(controls()).toContain("Sign in with Claude (off)");
    expect(controls()).not.toContain("Use an API key now");
  });
});

test("signed in for nobody in particular, the flow goes on to who uses it, the agents with no AI checked", async () => {
  await show(<ConnectAiStart />, {
    params: { add: "1", plan: "claude" },
    server: (api) => {
      const fake = fakeMachinesOf.get(api);
      fake?.pair({ id: "office", name: "Office" });
      fake?.setAiAccounts({
        accounts: [],
        computers: [
          {
            machineId: "office",
            name: "Office",
            online: true,
            mine: true,
            canAdd: true,
            keys: true,
            brains: { claude_code: true, codex: true },
          },
        ],
      });
      api.machines.accountLogin = async () => ({ state: "done", account: account("new", "ana@example.com") });
    },
  });
  await press("Sign in with Claude");
  await until(() => expect(phone.opened).toEqual(["/who-uses?account=new&idle=1&added=1"]));
});
