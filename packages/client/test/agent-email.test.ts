import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { createHttpApi } from "../src/api/http-client";
import { keys } from "../src/api/keys";
import { type Approval, cacheApproval } from "../src/index";
import { applyWorkspaceEvent } from "../src/realtime/machines";

const waitUntil = async (done: () => boolean) => {
  for (let n = 0; n < 100 && !done(); n++) await Bun.sleep(5);
};

test("each call of the agents' own email asks its route", async () => {
  const asked: string[] = [];
  const api = createHttpApi({
    baseUrl: "https://chat.example.com",
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const { pathname, search } = new URL(String(url));
      asked.push([init?.method ?? "GET", pathname + search, ...(init?.body ? [String(init.body)] : [])].join(" "));
      return Response.json({});
    }) as typeof fetch,
  }).agentEmail;
  if (!api) throw new Error("no agentEmail");
  await api.list("o1", "a1");
  await api.list("o1", "a1", { filter: "held", q: "order 7", cursor: "next" });
  await api.thread("o1", "a1", "t1");
  await api.settings("o1", "a1");
  await api.update("o1", "a1", { writers: "team" });
  await api.workspace("o1");
  await api.updateWorkspace("o1", { agentIds: "all", enabled: false });
  const at = "/api/app/organizations/o1";
  expect(asked).toEqual([
    `GET ${at}/agents/a1/email`,
    `GET ${at}/agents/a1/email?filter=held&q=order+7&cursor=next`,
    `GET ${at}/agents/a1/email/threads/t1`,
    `GET ${at}/agents/a1/email/settings`,
    `PATCH ${at}/agents/a1/email/settings {"writers":"team"}`,
    `GET ${at}/email`,
    `PATCH ${at}/email {"agentIds":"all","enabled":false}`,
  ]);
});

test("a server older than the folders shows what it has of them, and any other refusal is one", async () => {
  const row = { id: "t1", lastIsOurs: false, state: null };
  const rows = [row, { ...row, id: "t2", lastIsOurs: true }, { ...row, id: "t3", state: "held" }];
  const refuse = (field: string) =>
    Response.json(
      { error: { code: "invalid_request", message: "no", params: { field, issue: "invalid" } } },
      { status: 400 },
    );
  let wrong = "filter";
  const api = createHttpApi({
    baseUrl: "https://chat.example.com",
    fetch: (async (url: string | URL | Request) =>
      new URL(String(url)).searchParams.has("filter")
        ? refuse(wrong)
        : Response.json({ threads: rows, counts: { waiting: 0, held: 1 }, nextCursor: null })) as typeof fetch,
  }).agentEmail;
  const ids = async (filter: "inbox" | "sent" | "held") =>
    (await api?.list("o1", "a1", { filter }))?.threads.map((t) => t.id);
  expect(await ids("inbox")).toEqual(["t1", "t2"]);
  expect(await ids("sent")).toEqual(["t2"]);
  await expect(ids("held")).rejects.toMatchObject({ status: 400 });
  wrong = "q";
  await expect(ids("inbox")).rejects.toMatchObject({ status: 400 });
});

test("on a server older than the folders, a page with nothing of a folder goes on to the next one", async () => {
  const held = { id: "t1", lastIsOurs: false, state: "held" };
  let last = 3;
  const asked: (string | null)[] = [];
  const api = createHttpApi({
    baseUrl: "https://chat.example.com",
    fetch: (async (url: string | URL | Request) => {
      const { searchParams } = new URL(String(url));
      if (searchParams.has("filter"))
        return Response.json(
          { error: { code: "invalid_request", message: "no", params: { field: "filter", issue: "invalid" } } },
          { status: 400 },
        );
      const cursor = searchParams.get("cursor");
      asked.push(cursor);
      const n = Number(cursor ?? 1);
      const threads = n === last ? [{ ...held, id: "t9", state: null }] : [held];
      return Response.json({ threads, counts: { waiting: 0, held: 5 }, nextCursor: n < last ? `${n + 1}` : null });
    }) as typeof fetch,
  }).agentEmail;
  const page = await api?.list("o1", "a1", { filter: "inbox" });
  expect(page?.threads.map((t) => t.id)).toEqual(["t9"]);
  expect([page?.nextCursor, asked]).toEqual([null, [null, "2", "3"]]);
  // There is email, though none of it is in the inbox: never "No email yet".
  expect(page?.counts).toEqual({ waiting: 0, held: 5, all: 1 });
  // It doesn't look through a whole mailbox each time either.
  last = 99;
  asked.length = 0;
  expect((await api?.list("o1", "a1", { filter: "inbox" }))?.nextCursor).toBe("11");
  expect(asked).toHaveLength(10);
});

test("a request that is made or decided reads the agents' email again: it says what waits", async () => {
  const qc = new QueryClient();
  const list = keys.agentEmailList("o1", "a1", "inbox", "");
  qc.setQueryData(list, {});
  cacheApproval(qc, "o1", { id: "p1", agentId: "a1", status: "refused" } as Approval);
  await waitUntil(() => qc.getQueryState(list)?.isInvalidated === true);
  expect(qc.getQueryState(list)?.isInvalidated).toBe(true);
});

test("the agents' email changed: every open list and conversation of it is read again", async () => {
  const qc = new QueryClient();
  const list = keys.agentEmailList("o1", "a1", "inbox", "");
  const thread = keys.agentEmailThread("o1", "a1", "t1");
  const elsewhere = keys.agentEmailThread("o2", "a1", "t1");
  for (const key of [list, thread, elsewhere]) qc.setQueryData(key, {});
  expect(applyWorkspaceEvent(qc, "o1", { type: "email.changed" })).toBe(true);
  const stale = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;
  await waitUntil(() => stale(list) === true);
  expect([stale(thread), stale(elsewhere)]).toEqual([true, false]);
});
