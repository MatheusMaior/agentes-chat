import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CodingAction, CodingTarget, CodingTask } from "@agenteschat/client";
import { cleanup, within } from "@testing-library/react";
import { finishWho } from "./catalog";
import { ADA_ID, createFakeApi, ENG_ID, meWithRole, ORG_ID, seedState } from "./fake-api";
import { click, pick, press, typeIn } from "./new-agent-flow";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

const title = "Fix totals in the cart";
const threadPanel = () => within(screen().getByRole("complementary", { name: "Thread" }));

async function openTask(overrides: Partial<CodingTask> = {}, update?: string) {
  const state = seedState();
  state.messages.push({
    id: "coding-m1",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Started.",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { codingTask: { id: "ct1" } },
    createdAt: new Date().toISOString(),
  });
  if (update)
    state.messages.push({
      id: "coding-update",
      channelId: ENG_ID,
      threadId: "coding-m1",
      author: { type: "agent", id: ADA_ID },
      body: update,
      mentionedAgentIds: [],
      agentRunId: null,
      meta: { readOutside: true, codingUpdate: { id: "ct1", provider: overrides.provider ?? "t3" } },
      createdAt: new Date().toISOString(),
    });
  const api = createFakeApi(state);
  const task: CodingTask = {
    id: "ct1",
    threadId: "coding-m1",
    provider: "t3",
    title,
    project: "acme/shop",
    state: "waiting",
    text: "Should I include guest carts?",
    url: "t3-thread://v2/env/mcp:launch:012abc",
    prUrl: null,
    prState: null,
    ci: null,
    canControl: true,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
  const actions: CodingAction[] = [];
  api.code.task = async () => task;
  api.code.act = async (org, id, input) => {
    expect([org, id]).toEqual([ORG_ID, task.id]);
    actions.push(input);
    if (input.action === "refresh")
      return {
        ...task,
        state: "completed",
        text: "Fixed.",
        prState: "open",
        prUrl: "https://example.com/shop/pull/17",
        ci: "passed",
      };
    return { ...task, state: input.action === "stop" ? "stopped" : "working", text: null };
  };
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=coding-m1`, { api });
  await settle(10);
  await showIn(app.services, "en");
  const thread = threadPanel();
  const details = async () => {
    await click(thread.getByRole("button", { name: "Coding details" }));
    await settle(4);
    return within(screen().getByRole("complementary", { name: "Coding details" }));
  };
  return { thread, details, actions };
}

test("a deep link opens the thread panel over the conversation with Git and controls tucked away", async () => {
  const { thread, details, actions } = await openTask({ state: "working", text: null, branch: "fix/past" });
  expect(screen().getByRole("main").querySelector(".channel__messages")).toBeTruthy();
  expect(thread.getByRole("button", { name: "Close panel" })).toBeTruthy();
  expect(thread.queryByText("fix/past")).toBeNull();
  expect(thread.queryByRole("button", { name: "Discuss in chat" })).toBeNull();
  const panel = await details();
  expect(panel.getByRole("button", { name: "Copy branch name" })).toBeTruthy();
  await click(panel.getByRole("button", { name: "Refresh" }));
  await settle(5);
  expect(actions).toEqual([{ action: "refresh" }]);
  expect(panel.getByText("Checks passed")).toBeTruthy();
  expect(panel.getByRole("link", { name: /PR open/ })).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Stop" })).toBeNull();
  await press(panel.getByRole("button", { name: "Close" }), "Escape");
  await settle(5);
  expect(screen().queryByRole("complementary", { name: "Coding details" })).toBeNull();
  expect(threadPanel().getByRole("combobox")).toBeTruthy();
});

test("an Orca session with no branch or link offers only available actions", async () => {
  const { thread, details, actions } = await openTask({
    provider: "orca",
    url: null,
    branch: null,
    state: "working",
    text: null,
  });
  const panel = await details();
  expect(panel.queryByRole("button", { name: "Copy branch name" })).toBeNull();
  expect(panel.queryByRole("link")).toBeNull();
  await click(panel.getByRole("button", { name: "Stop" }));
  expect(actions).toEqual([{ action: "stop" }]);
  expect(thread.getByText(/Orca · Stopped/)).toBeTruthy();
});

test("no controls or personal request to act for another reader", async () => {
  const { thread, details } = await openTask({ text: null, canControl: false });
  expect(thread.getByText(/Pending in app/)).toBeTruthy();
  expect(thread.queryByRole("link", { name: /Open in T3 Code/ })).toBeNull();
  const panel = await details();
  expect(panel.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(panel.queryByRole("button", { name: "Refresh" })).toBeNull();
});

test("a native decision links the requester to the app, without replacing the chat field", async () => {
  const { thread } = await openTask({ text: null }, "Please authorize the test run.");
  const update = thread.getByText("Please authorize the test run.").closest("[data-message-id]");
  if (!update) throw new Error("missing decision");
  expect(update.textContent).toContain("Forwarded from T3 Code");
  expect(
    within(update as HTMLElement)
      .getByRole("link", { name: /Open in T3 Code/ })
      .getAttribute("href"),
  ).toBe("https://app.t3.codes/threads/env/mcp%3Alaunch%3A012abc");
  expect(thread.getByRole("combobox")).toBeTruthy();
});

test("a dropped connection offers a read without repeating the launch or a message", async () => {
  const { thread, actions } = await openTask({ state: "disconnected", text: null });
  expect(thread.getByText(/Work may still be running/)).toBeTruthy();
  await click(thread.getByRole("button", { name: "Check connection" }));
  expect(actions).toEqual([{ action: "refresh" }]);
});

test("an agent owner without management permission never requests the coding destination", async () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (!org || !ada || !state.me) throw new Error("Missing agent or member");
  org.role = "member";
  ada.ownerUserId = state.me.user.id;
  const api = createFakeApi(state);
  let requests = 0;
  const settings = api.code.agentCoding;
  api.code.agentCoding = async (orgId, agentId) => {
    requests++;
    return settings(orgId, agentId);
  };
  const page = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer`, { api });
  await settle(10);
  await showIn(page.services, "en");
  expect(document.querySelector("#agp-sec-computer")).toBeTruthy();
  expect(screen().queryByRole("button", { name: /Coding app/ })).toBeNull();
  expect(requests).toBe(0);
});

test("the T3 shortcut opens the workspace MCP flow, preserving the route back and the app choice", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const path = `/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer`;
  const page = await renderApp(path, { api });
  await settle(10);
  await showIn(page.services, "en");
  await click(screen().getByRole("button", { name: /Coding app/ }));
  const form = within(screen().getByRole("dialog"));
  expect(form.getByRole("combobox", { name: "Preferred app" }).textContent).toContain("Automatic");
  await click(form.getByRole("button", { name: "Connect T3 Code" }));
  const connect = within(screen().getByRole("dialog"));
  expect(connect.getByText(/Sharing & access/)).toBeTruthy();
  await typeIn(connect.getByLabelText("MCP server address"), "https://t3.example.com/mcp");
  await click(connect.getByRole("button", { name: "Advanced settings" }));
  expect(connect.queryByRole("radio", { name: /For me/ })).toBeNull();
  await click(connect.getByRole("button", { name: "Connect" }));
  await settle(6);
  const input = state.calls.find((c) => c.method === "customConnectors.connect")?.args[1];
  expect(input).toMatchObject({
    serverUrl: "https://t3.example.com/mcp",
    label: "T3 Code",
    returnTo: `${path}&codingApp=t3`,
  });
  expect(input).not.toHaveProperty("personal");
  expect(input).not.toHaveProperty("initialAgentIds");
  await press(screen().getByRole("dialog"), "Escape");
  await settle(4);
  expect(screen().getByRole("button", { name: "Connect T3 Code" })).toBeTruthy();
});

test("after OAuth the agent manager chooses access before project discovery and saving", async () => {
  const api = createFakeApi(seedState());
  const made = await api.customConnectors.connect(ORG_ID, {
    serverUrl: "https://oauth.example.com/mcp",
    label: "T3 Code",
    returnTo: "/",
  });
  if (made.status !== "connected") throw new Error("missing server");
  const connectionId = made.server.id;
  const settings = await api.code.agentCoding(ORG_ID, ADA_ID);
  api.code.agentCoding = async () => ({
    ...settings,
    connections: [{ id: connectionId, label: "Team", providers: ["t3"] }],
  });
  const calls: string[] = [];
  api.code.projects = async (_o, _a, target) => {
    calls.push(target.connectionId ?? "");
    return [{ id: "shop", name: "Shop" }];
  };
  api.code.setAgentCoding = async (_o, _a, input) => {
    calls.push("save");
    return { ...settings, ...input };
  };
  await renderApp(
    `/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer&codingApp=t3&connected=custom:${connectionId}`,
    { api },
  );
  await settle(12);
  expect(calls).toEqual([]);
  await finishWho();
  await settle(6);
  expect(calls).toEqual([]);
  const form = within(screen().getByRole("dialog", { name: "App de programação" }));
  expect(form.getByRole("combobox", { name: "App preferido" }).textContent).toContain("Automático");
  expect(form.getByRole("link", { name: "Abrir conversa" }).getAttribute("href")).toBe(
    `/org/${ORG_ID}/dm/agent/${ADA_ID}`,
  );
  expect(form.queryByRole("button", { name: "Salvar" })).toBeNull();
  await pick(form.getByRole("combobox", { name: "App preferido" }), "T3 Code");
  await settle(4);
  expect(calls).toEqual([connectionId]);
  expect(form.getByRole("combobox", { name: "Conexão" }).textContent).toContain("Team");
  await pick(form.getByRole("combobox", { name: "Projeto padrão" }), "Shop");
  await click(form.getByRole("button", { name: "Salvar" }));
  expect(calls).toEqual([connectionId, "save"]);
});

test("a manager without workspace app access sees setup guidance without a personal sign-in", async () => {
  const state = seedState();
  meWithRole(state, ["manage_agents", "view_all_agents"]);
  const page = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer`, {
    api: createFakeApi(state),
  });
  await settle(10);
  await showIn(page.services, "en");
  await click(screen().getByRole("button", { name: /Coding app/ }));
  const form = within(screen().getByRole("dialog"));
  await pick(form.getByRole("combobox", { name: "Preferred app" }), "T3 Code");
  expect(form.getByText(/Ask whoever manages apps/)).toBeTruthy();
  expect(form.queryByRole("button", { name: "Connect T3 Code" })).toBeNull();
});

test("an agent manager can select the app and a project, then clear the destination", async () => {
  const api = createFakeApi(seedState());
  const current = {
    provider: null,
    connectionId: null,
    projectId: null,
    connections: [{ id: "c", label: "Development" }],
    pairings: [{ provider: "maestri" as const, id: "wire", label: "Studio" }],
    computers: [
      { id: "dev", label: "Dev workstation" },
      { id: "local", label: "Paired laptop" },
    ],
    defaultComputerId: "dev",
    hasComputer: true,
  };
  api.code.agentCoding = async () => current;
  const changes: CodingTarget[] = [];
  api.code.setAgentCoding = async (_org, _id, input) => {
    changes.push(input);
    return { ...current, ...input };
  };
  api.code.projects = async (_org, _id, input) => {
    if (input.provider === "t3") return [{ id: "p", name: "Shop" }];
    if (input.provider === "maestri" && input.connectionId === "wire") return [{ id: "ws", name: "Workspace Shop" }];
    return input.connectionId === "local" ? [{ id: "mobile", name: "Mobile app" }] : [{ id: "other", name: "Portal" }];
  };
  const page = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer`, { api });
  await settle(10);
  await showIn(page.services, "en");
  const editor = async () => {
    await click(screen().getByRole("button", { name: /Coding app/ }));
    return within(screen().getByRole("dialog", { name: "Coding app" }));
  };
  const form = await editor();
  await pick(form.getByRole("combobox", { name: "Preferred app" }), "T3 Code");
  await settle(4);
  expect(form.getByText(/Use T3 Code to fix/)).toBeTruthy();
  expect(form.getByText(/chatting with Ada/)).toBeTruthy();
  expect(form.getByRole("link", { name: "Review access" }).getAttribute("href")).toContain("service=on");
  await pick(form.getByRole("combobox", { name: "Default project" }), "Shop");
  await click(form.getByRole("button", { name: "Save" }));
  expect(changes).toEqual([{ provider: "t3", connectionId: "c", projectId: "p" }]);
  expect(screen().getByRole("link", { name: "Open chat" }).getAttribute("href")).toBe(
    `/org/${ORG_ID}/dm/agent/${ADA_ID}`,
  );
  const next = await editor();
  await pick(next.getByRole("combobox", { name: "Preferred app" }), "Orca");
  await settle(4);
  expect(next.getByRole("combobox", { name: "Default project" }).textContent).toContain("Let the agent choose");
  expect(next.getByRole("combobox", { name: "Computer" }).textContent).toContain("Dev workstation");
  await pick(next.getByRole("combobox", { name: "Default project" }), "Portal");
  await pick(next.getByRole("combobox", { name: "Computer" }), "Paired laptop");
  await settle(4);
  expect(next.getByRole("combobox", { name: "Default project" }).textContent).toContain("Let the agent choose");
  await pick(next.getByRole("combobox", { name: "Default project" }), "Mobile app");
  await click(next.getByRole("button", { name: "Save" }));
  expect(changes[1]).toEqual({ provider: "orca", connectionId: "local", projectId: "mobile" });
  const wire = await editor();
  await pick(wire.getByRole("combobox", { name: "Preferred app" }), "Maestri");
  await settle(4);
  expect(wire.getByRole("combobox", { name: "Computer" }).textContent).toContain("Studio");
  await pick(wire.getByRole("combobox", { name: "Default project" }), "Workspace Shop");
  await click(wire.getByRole("button", { name: "Save" }));
  expect(changes[2]).toEqual({ provider: "maestri", connectionId: "wire", projectId: "ws" });
  const clear = await editor();
  await pick(clear.getByRole("combobox", { name: "Preferred app" }), "Automatic");
  await click(clear.getByRole("button", { name: "Save" }));
  expect(changes[3]).toEqual({ provider: null, connectionId: null, projectId: null });
});

test("a new pairing on the same computer requires a fresh selection and clears the previous project", async () => {
  const api = createFakeApi(seedState());
  api.code.agentCoding = async () => ({
    provider: "maestri",
    connectionId: "old",
    projectId: "cart",
    connections: [],
    defaultComputerId: "studio",
    hasComputer: true,
    computers: [{ id: "studio", label: "Studio" }],
    pairings: [{ provider: "maestri", id: "fresh", label: "Studio" }],
  });
  const reads: (string | null)[] = [];
  api.code.projects = async (_org, _agent, input) => {
    reads.push(input.connectionId);
    return [{ id: "cart", name: "Cart" }];
  };
  const page = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer`, { api });
  await settle(10);
  await showIn(page.services, "en");
  await click(screen().getByRole("button", { name: /Coding app/ }));
  const form = within(screen().getByRole("dialog", { name: "Coding app" }));
  expect(reads).toEqual([]);
  expect(form.queryByRole("combobox", { name: "Default project" })).toBeNull();
  await pick(form.getByRole("combobox", { name: "Computer" }), "Studio");
  await settle(4);
  expect(reads).toEqual(["fresh"]);
  expect(form.getByRole("combobox", { name: "Default project" }).textContent).toContain("Let the agent choose");
});

test("Orca needs a computer and a paired computer is chosen explicitly before project discovery", async () => {
  const api = createFakeApi(seedState());
  api.code.agentCoding = async () => ({
    provider: null,
    connectionId: null,
    projectId: null,
    connections: [],
    defaultComputerId: null,
    hasComputer: false,
    computers: [{ id: "remote", label: "Remote desktop" }],
  });
  const reads: (string | null)[] = [];
  api.code.projects = async (_org, _agent, input) => {
    reads.push(input.connectionId);
    return [];
  };
  const page = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer`, { api });
  await settle(10);
  await showIn(page.services, "en");
  await click(screen().getByRole("button", { name: /Coding app/ }));
  const form = within(screen().getByRole("dialog", { name: "Coding app" }));
  await pick(form.getByRole("combobox", { name: "Preferred app" }), "Orca");
  expect(reads).toEqual([]);
  expect(form.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  await pick(form.getByRole("combobox", { name: "Computer" }), "Remote desktop");
  await settle(4);
  expect(reads).toEqual(["remote"]);
  expect(form.getByText(/No projects available/)).toBeTruthy();
  expect(form.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  await click(form.getByRole("button", { name: "Try again" }));
  expect(reads).toEqual(["remote", "remote"]);
});

test("Orca is unavailable until the agent has a suitable computer", async () => {
  const api = createFakeApi(seedState());
  const page = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=computer`, { api });
  await settle(10);
  await showIn(page.services, "en");
  await click(screen().getByRole("button", { name: /Coding app/ }));
  const form = within(screen().getByRole("dialog", { name: "Coding app" }));
  await click(form.getByRole("combobox", { name: "Preferred app" }));
  const orca = screen().getByRole("option", { name: "Orca" });
  expect(orca.getAttribute("aria-disabled") === "true" || orca.hasAttribute("disabled")).toBe(true);
});

test("two native coding threads keep their drafts, replies and destinations separate", async () => {
  localStorage.clear();
  const state = seedState();
  const api = createFakeApi(state);
  const tasks: CodingTask[] = ["coupon", "receipt"].map((id, i) => ({
    id,
    threadId: `root-${id}`,
    title: i ? "Fix receipt" : "Fix coupon",
    project: "acme/shop",
    provider: i ? "orca" : "t3",
    state: i ? "completed" : "waiting",
    text: i ? "Done" : "Which coupon?",
    url: null,
    prUrl: null,
    prState: null,
    ci: null,
    canControl: true,
    updatedAt: new Date().toISOString(),
  }));
  const add = (id: string, threadId: string | null, body: string, meta: Record<string, unknown>, person = false) =>
    state.messages.push({
      id,
      channelId: ENG_ID,
      threadId,
      author: person ? { type: "person", id: state.me?.user.id ?? "" } : { type: "agent", id: ADA_ID },
      body,
      mentionedAgentIds: [],
      agentRunId: null,
      meta,
      createdAt: new Date().toISOString(),
    });
  for (const task of tasks) {
    add(`req-${task.id}`, null, `Can you fix ${task.id}?`, {}, true);
    add(task.threadId ?? "", null, `I will check the ${task.id}.`, {
      codingTask: { id: task.id, requestId: `req-${task.id}`, acknowledged: true },
    });
    add(`answer-${task.id}`, task.threadId ?? null, task.text ?? "", {
      readOutside: true,
      codingUpdate: { id: task.id, provider: task.provider },
    });
    add(`agent-${task.id}`, task.threadId ?? null, "I can explain this.", {});
    if (!task.threadId) throw new Error("missing session thread");
    await state.openThread?.(ORG_ID, task.threadId, new Date().toISOString());
    await api.threads.update(ORG_ID, task.threadId, { title: task.title });
  }
  api.code.conversationTasks = async () =>
    tasks.map((task) => ({ ...task, agentId: ADA_ID, threadId: task.threadId ?? null }));
  const read = (id: string) => {
    const row = tasks.find((task) => task.id === id);
    if (!row) throw new Error("unknown task");
    return row;
  };
  api.code.task = async (_, id) => read(id);
  const actions: CodingAction[] = [];
  api.code.act = async (_, id, input) => {
    actions.push(input);
    return read(id);
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const main = () => within(screen().getByRole("main"));
  const conversation = screen().getByRole("main");
  const draft = main().getByRole("combobox") as HTMLTextAreaElement;
  await typeIn(draft, "A separate message for the channel");
  const box = () => threadPanel().getByRole("combobox", { name: "Responder na thread" }) as HTMLTextAreaElement;
  const open = async (name: RegExp) => {
    await click(main().getByRole("button", { name }));
    await settle(10);
    expect(screen().getByRole("main") === conversation).toBe(true);
    expect(threadPanel().queryByRole("button", { name: "Conversar no chat" })).toBeNull();
    expect(threadPanel().queryByRole("button", { name: /Enviar para (Orca|T3 Code)/ })).toBeNull();
  };
  const back = async () => {
    await click(threadPanel().getByRole("button", { name: "Fechar painel" }));
    await settle(10);
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
    expect(main().getByRole("combobox") === draft).toBe(true);
    expect(draft.value).toBe("A separate message for the channel");
  };
  expect(
    main()
      .getByRole("button", { name: /Fix coupon/ })
      .querySelector('[data-mark="t3"]'),
  ).toBeTruthy();
  expect(
    main()
      .getByRole("button", { name: /Fix receipt/ })
      .querySelector('[data-mark="orca"]'),
  ).toBeTruthy();
  expect(main().queryByText("Which coupon?")).toBeNull();
  expect(
    main().getByText("I will check the coupon.").closest("[data-message-id]")?.querySelectorAll(".thread-line"),
  ).toHaveLength(1);
  await open(/Ada via T3 Code.*Fix coupon.*Responder na thread/);
  expect(threadPanel().getByText("I will check the coupon.")).toBeTruthy();
  expect(actions).toEqual([]);
  expect(threadPanel().getByText("Encaminhada do T3 Code").closest("[data-message-id]")?.textContent).toContain(
    "Which coupon?",
  );
  expect(threadPanel().getByText("I can explain this.").closest("[data-message-id]")?.textContent).not.toContain(
    "Encaminhada",
  );
  expect(threadPanel().getByText("Can you fix coupon?")).toBeTruthy();
  expect(threadPanel().getByText("Which coupon?")).toBeTruthy();
  await typeIn(box(), "WINTER");
  await back();
  await open(/Fix receipt/);
  expect(threadPanel().getByText("Encaminhada do Orca")).toBeTruthy();
  expect(threadPanel().queryByText("Which coupon?")).toBeNull();
  expect(box().value).toBe("");
  await typeIn(box(), "Add tests");
  await press(box(), "Enter");
  await settle(12);
  expect(threadPanel().getByText("Add tests")).toBeTruthy();
  await back();
  await open(/Fix coupon/);
  expect(box().value).toBe("WINTER");
  await press(box(), "Enter");
  await settle(12);
  expect(box().value).toBe("");
  expect(threadPanel().getByText("WINTER", { selector: "p" })).toBeTruthy();
  expect(threadPanel().queryByText("Add tests")).toBeNull();
  expect(actions).toEqual([]);
});

test("two tasks in an existing discussion keep separate details and never replace the normal thread", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const tasks = ["Totals", "PDF"];
  for (const id of tasks)
    state.messages.push({
      id,
      channelId: ENG_ID,
      threadId: "m-1",
      author: { type: "agent", id: ADA_ID },
      body: id,
      meta: { codingTask: { id } },
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    });
  api.code.task = async (_, id) => ({
    id,
    title: id,
    threadId: "m-1",
    provider: "t3",
    project: "acme/shop",
    state: "working",
    canControl: true,
    url: null,
    prUrl: null,
    prState: null,
    ci: null,
    text: null,
    updatedAt: new Date().toISOString(),
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
  await settle(10);
  const panel = within(screen().getByRole("complementary", { name: "Thread" }));
  expect(panel.getByRole("combobox", { name: "Responder na thread" })).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Detalhes da programação" })).toBeNull();
  for (const title of tasks) expect(panel.getByText(title)).toBeTruthy();
  expect(panel.queryByRole("combobox", { name: "Tarefas desta thread" })).toBeNull();
});

test("the ordinary thread and its renamed title remain available when the app status cannot be read", async () => {
  const state = seedState();
  const message = {
    channelId: ENG_ID,
    author: { type: "agent", id: ADA_ID } as const,
    agentRunId: null,
    mentionedAgentIds: [],
    createdAt: new Date().toISOString(),
  };
  state.messages.push(
    { ...message, id: "launch", threadId: null, body: "Original name", meta: { codingTask: { id: "unavailable" } } },
    {
      ...message,
      id: "reply",
      threadId: "launch",
      body: "Prior response",
      meta: { readOutside: true, codingUpdate: { id: "unavailable" } },
    },
  );
  const api = createFakeApi(state);
  await state.openThread?.(ORG_ID, "launch", message.createdAt);
  await api.threads.update(ORG_ID, "launch", { title: "Renamed task" });
  api.code.task = async () => {
    throw new Error("offline");
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const main = () => within(screen().getByRole("main"));
  await click(main().getByRole("button", { name: /Renamed task/ }));
  await settle(10);
  expect(threadPanel().getByText("Prior response")).toBeTruthy();
  expect(threadPanel().getByText("Atualização do app")).toBeTruthy();
  expect(threadPanel().getByRole("combobox", { name: "Responder na thread" })).toBeTruthy();
});
