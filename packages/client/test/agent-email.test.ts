import { expect, test } from "bun:test";
import { createHttpApi } from "../src/api/http-client";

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
