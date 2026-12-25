import { describe, expect, test } from "bun:test";
import { type ApiClient, ApiError, type CustomConnectStart } from "@agenteschat/client";
import {
  ADA_ID,
  asked,
  controls,
  type FakeState,
  field,
  meWithRole,
  ORG_ID,
  press,
  seedState,
  show,
  submit,
  type,
  words,
} from "../render";

const { ConnectFormScreen } = await import("../../src/features/connectors/ConnectForm");
const { ToolsScreen } = await import("../../src/features/connectors/ToolsScreen");

type Request = Parameters<ApiClient["customConnectors"]["connect"]>[1];
const ADDRESS = "https://tickets.example.com/mcp";

/** The form of a server by address, and what each Connect sent it. `answer`: the server's, else it connects. */
async function form(
  params: Record<string, string>,
  {
    state = seedState(),
    answer,
    servers,
  }: { state?: FakeState; answer?: () => CustomConnectStart; servers?: ApiClient["customConnectors"] } = {},
) {
  const sent: Request[] = [];
  await show(<ConnectFormScreen params={params} />, {
    state,
    server: (api) => {
      if (servers) api.customConnectors = servers;
      const { connect } = api.customConnectors;
      api.customConnectors = {
        ...api.customConnectors,
        connect: async (org, request) => {
          sent.push(request);
          return answer?.() ?? connect(org, request);
        },
      };
    },
  });
  return sent;
}

/** A server connected with a header, `X-Tenant`, as the workspace has it. */
async function connected(state: FakeState) {
  const { api } = await show(null, { state });
  const made = await api.customConnectors.connect(ORG_ID, {
    serverUrl: ADDRESS,
    returnTo: "/",
    headers: [{ name: "X-Tenant", value: "acme" }],
  });
  if (made.status !== "connected") throw new Error(made.status);
  return { id: made.server.id, servers: api.customConnectors };
}

const refuse = (code: string, params?: Record<string, unknown>) => () => {
  throw new ApiError(400, code, "refused", params);
};
const mine = () => {
  const state = seedState();
  for (const agent of state.agents) if (agent.id === ADA_ID) agent.ownerUserId = state.me?.user.id ?? null;
  return state;
};

describe("connecting a server by its address", () => {
  const forAda = { mcpUrl: ADDRESS, initialAgentIds: ADA_ID, advanced: "1" };
  const headers = [{ name: "X-Tenant", value: "acme" }];

  test.each(["by its sign-in", "with a key", "with the headers alone, from the key's field"])(
    "%s: only the agents it was asked for get it, and the headers typed go too",
    async (how) => {
      const sent = await form(forAda, { state: mine() });
      await press("Request headers");
      await type("Name of header 1", "X-Tenant");
      await type("Value of header 1", "acme");
      if (how !== "by its sign-in") await press("API key");
      if (how === "with a key") await type(/ key$/, "made-up-key");
      if (how.endsWith("field")) await submit(/ key$/);
      else await press("Connect");
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ initialAgentIds: [ADA_ID], headers, personal: true, serverUrl: ADDRESS });
      expect(sent[0]?.apiKey).toBe(how === "with a key" ? "made-up-key" : undefined);
    },
  );

  test.each([
    ["Automatic", () => press("Connect")],
    ["API key", () => submit(/ key$/)],
  ])("a header it refuses is in sight again with why, connected through %s", async (way, connect) => {
    await form(forAda, { state: mine(), answer: refuse("connector.header_value", { header: "X-Tenant", index: 0 }) });
    await press("Request headers");
    await type("Name of header 1", "X-Tenant");
    await press(way);
    await press("Request headers");
    await press("Hide advanced settings");
    expect(words()).not.toContain("Request headers");
    await connect();
    expect(field("Name of header 1").value).toBe("X-Tenant");
    expect(words()).toContain("Type a value for X-Tenant");
  });

  test("a server that wants a key too says to check the headers it was sent, which are in sight", async () => {
    await form(forAda, { state: mine(), answer: () => ({ status: "needs_key" }) });
    await press("Request headers");
    await type("Name of header 1", "X-Tenant");
    await type("Value of header 1", "acme");
    await press("Request headers");
    await press("Hide advanced settings");
    await press("Connect");
    expect(words()).toContain(
      "The server didn't accept these headers. Check their values, or connect with an API key.",
    );
    expect(field("Name of header 1").value).toBe("X-Tenant");
  });

  test("only apps it approved: who manages connectors is pointed to the workspace's own app, else to a key", async () => {
    const state = seedState();
    const { id, servers } = await connected(state);
    await form({ id, mode: "reconnect", why: "not_approved", advanced: "1" }, { state, servers });
    expect(words()).toContain("You can connect it with your own app there.");
    await press("API key");
    expect(words()).not.toContain("You can connect it with your own app there.");
    expect(words()).toContain("If it gives you an API key, you can connect with that.");
  });
});

describe("the headers an account already has", () => {
  const again = { mode: "reconnect", advanced: "1" };
  const STAY = "Saved: X\u2011Tenant. It stays unless you type new ones.";
  const UNREADABLE = "The saved headers couldn't be read. Type them again, or remove them.";

  test("couldn't be read: refused each time, never dropped for the person nor said to stay again", async () => {
    const state = seedState();
    const { id, servers } = await connected(state);
    let refusal = refuse("connector.headers_unreadable");
    const sent = await form({ ...again, id }, { state, servers, answer: () => refusal() });
    expect(words()).toContain(STAY);
    await press("Automatic");
    await press("Request headers");
    await press("Hide advanced settings");
    await press("Connect");
    refusal = refuse("connector.unreachable");
    await press("Connect");
    // No word about headers in the request: the account keeps what it has.
    expect(sent.map((request) => [request.connectionId, request.headers])).toEqual([
      [id, undefined],
      [id, undefined],
    ]);
    expect(words()).toContain(UNREADABLE);
    // Typing one and taking it back changes nothing about the saved ones.
    await press("Add header");
    await type("Name of header 1", "X-Tenant");
    await press("Remove header 1");
    expect(words()).toContain(UNREADABLE);
    expect(words()).not.toContain(STAY);
  });

  test("go only once the person removes them", async () => {
    const state = seedState();
    const { id, servers } = await connected(state);
    const sent = await form({ ...again, id }, { state, servers });
    await press("Automatic");
    await press("Remove");
    await press("Connect");
    expect(sent.map((request) => request.headers)).toEqual([[]]);
  });

  test("stay when a new one typed is refused and taken back", async () => {
    const state = seedState();
    const { id, servers } = await connected(state);
    const answer = refuse("connector.header_value", { header: "X-Region", index: 0 });
    const sent = await form({ ...again, id }, { state, servers, answer });
    await press("Automatic");
    await press("Add header");
    await type("Name of header 1", "X-Region");
    await press("Connect");
    expect(words()).toContain("Type a value for X-Region");
    await press("Remove header 1");
    expect(words()).toContain(STAY);
    await press("Connect");
    expect(sent.map((request) => request.headers)).toEqual([[{ name: "X-Region", value: "" }], undefined]);
  });

  test.each([
    ["the server wanting a key", "Automatic", (): CustomConnectStart => ({ status: "needs_key" })],
    ["the sign-in's page closed", "Automatic", (): CustomConnectStart => ({ status: "oauth", authorizeUrl: ADDRESS })],
    ["a key refused", "API key", refuse("connector.unreachable")],
  ])("stay after %s: a key sent next leaves them alone", async (_, way, answer) => {
    const state = seedState();
    const { id, servers } = await connected(state);
    const sent = await form({ ...again, id }, { state, servers, answer });
    await press(way);
    if (way === "API key") await type(/ key$/, "made-up-key");
    await press("Connect");
    await press("API key");
    await type(/ key$/, "made-up-key");
    await press("Connect");
    expect(sent.map((request) => request.headers)).toEqual([undefined, undefined]);
  });

  test("a new key goes to the same account, which keeps them", async () => {
    const state = seedState();
    const { id, servers } = await connected(state);
    const sent = await form({ ...again, id }, { state, servers });
    await type(/ key$/, "made-up-key");
    await press("Connect");
    expect(sent.map(({ connectionId, apiKey, headers }) => [connectionId, apiKey, headers])).toEqual([
      [id, "made-up-key", undefined],
    ]);
  });

  test("couldn't be read where the form names none: said under the rows all the same", async () => {
    await form(
      { mcpUrl: ADDRESS, initialAgentIds: ADA_ID },
      { state: mine(), answer: refuse("connector.headers_unreadable") },
    );
    await press("Connect");
    expect(words()).toContain(UNREADABLE);
  });
});

describe("what a server's tools may do", () => {
  test("a pick saves that tool alone, at once, as the person's decision", async () => {
    const state = seedState();
    const { id, servers } = await connected(state);
    await show(<ToolsScreen connectionId={id} />, {
      state,
      server: (api) => {
        api.customConnectors = servers;
      },
    });
    const decisions = () =>
      asked(state, "customConnectors.saveTools").map((args) => (args[2] as { tools: unknown }).tools);
    await press("Create ticket");
    await press("Asks for approval");
    expect(decisions()).toEqual([
      [{ name: "create_ticket", access: "approval", label: "Create ticket", confirmed: true }],
    ]);
    // One that came in unsettled: its own level, picked, settles it.
    await press("Close ticket");
    await press("Asks for approval");
    expect(decisions().slice(1)).toEqual([
      [{ name: "close_ticket", access: "approval", label: "Close ticket", confirmed: true }],
    ]);
    // Nothing waits for a Save, nor asks to accept what the server suggests.
    expect(controls()).toEqual([
      "Create ticket",
      "Close ticket",
      "Delete customer",
      "List tickets",
      "Get ticket",
      "Look for new tools",
    ]);
  });

  test("who may not change the server reads the levels and picks none", async () => {
    const state = seedState();
    const { id, servers } = await connected(state);
    meWithRole(state, []);
    await show(<ToolsScreen connectionId={id} />, {
      state,
      server: (api) => {
        api.customConnectors = servers;
      },
    });
    expect(controls()).toContain("Create ticket (off)");
  });
});

test("the key's form links to the page where the service makes one", async () => {
  await form({ def: "github", advanced: "1" });
  await press("API key");
  expect(words()).toContain("How to get it on github.com");
});
