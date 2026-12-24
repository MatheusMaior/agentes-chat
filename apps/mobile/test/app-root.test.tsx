import { expect, spyOn, test } from "bun:test";
import { keys, RealtimeConnection } from "@agenteschat/client";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import * as testing from "../../../packages/ui/node_modules/@testing-library/react";
import { session } from "./native";
import { ORG_ID, seedState, settle, until, words } from "./render";

const { AppProviders } = await import("../src/providers/AppProviders");
const { useRowDirectory, useRowMeId } = await import("../src/features/chat/row-data");

const { act, render } = testing;
const start = spyOn(RealtimeConnection.prototype, "start").mockImplementation(() => {});
const onCatchUp = spyOn(RealtimeConnection.prototype, "onCatchUp");

/** What the server was asked for, by path, and what it answers: who is signed in, and nothing else. */
const asked: string[] = [];
const serve = (me: unknown) => {
  asked.length = 0;
  globalThis.fetch = (async (input: Request | string | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "https://chat.example.com");
    asked.push(pathname);
    return pathname === "/api/app/me"
      ? Response.json(me, { status: me ? 200 : 401 })
      : new Response("{}", { status: 404 });
  }) as typeof fetch;
};
let client: QueryClient;
function Screen() {
  client = useQueryClient();
  const names = useRowDirectory();
  return <span>{`me: ${useRowMeId()}, reading: ${names.loading}`}</span>;
}
const open = async () => {
  render(
    <AppProviders>
      <Screen />
    </AppProviders>,
  );
  await settle(8);
};

test("the app opens with nobody signed in and no workspace chosen", async () => {
  serve(null);
  await open();
  expect(words()).toContain("me: null");
});

test("in a workspace every row knows who I am, and a socket that was down reads again what it may have missed", async () => {
  const { me } = seedState();
  session.user = me?.user ?? null;
  serve(me);
  await open();
  await until(() => expect(words()).toContain(`me: ${me?.user.id}`));
  expect(start).toHaveBeenCalled();
  const old = keys.wiki(ORG_ID);
  client.setQueryData(old, []);
  asked.length = 0;
  await act(async () => onCatchUp.mock.calls.at(-1)?.[0](true));
  await until(() => expect(asked).toContain("/api/app/me"));
  expect(client.getQueryState(old)?.isInvalidated).toBe(true);
});
