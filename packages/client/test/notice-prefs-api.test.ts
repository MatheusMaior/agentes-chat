import { expect, test } from "bun:test";
import { createHttpApi } from "../src/api/http-client";

/** The person's notification choices, from this server and from one that knows fewer of them. */

function server(knows: string[]) {
  const asked: string[] = [];
  const api = createHttpApi({
    baseUrl: "https://chat.example.com",
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const all = new URL(String(url)).searchParams.get("all") ?? "";
      asked.push(`${init?.method ?? "GET"} ${all}`);
      if (knows.includes(all)) return Response.json({ categories: [], phones: 0 });
      return Response.json({ error: { code: "invalid_request", message: "all" } }, { status: 400 });
    }) as typeof fetch,
  }).notifications;
  return { api, asked };
}

test("every choice is asked for, and a server from before the newest answers with those it knows", async () => {
  const now = server(["1", "2"]);
  await now.api.prefs("o1");
  await now.api.setPref("o1", "agentCalls", false);
  expect(now.asked).toEqual(["GET 2", "PUT 2"]);
  const before = server(["1"]);
  expect(await before.api.prefs("o1")).toEqual({ categories: [], phones: 0 });
  await before.api.setPref("o1", "tasks", true);
  expect(before.asked).toEqual(["GET 2", "GET 1", "PUT 2", "PUT 1"]);
});
