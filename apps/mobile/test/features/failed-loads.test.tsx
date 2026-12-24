import { expect, test } from "bun:test";
import { type ApiClient, ApiError } from "@agenteschat/client";
import type { ReactNode } from "react";
import { press, show, until, words } from "../render";

const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");
const { ConversationListScreen } = await import("../../src/features/chats/ConversationListScreen");
const { ThreadsScreen } = await import("../../src/features/chats/ThreadsScreen");
const { BoardScreen } = await import("../../src/features/dashboards/BoardScreen");
const { BoardEditScreen } = await import("../../src/features/dashboards/BoardEditScreen");
const { ShareScreen } = await import("../../src/features/dashboards/ShareScreen");
const { OrganizeScreen } = await import("../../src/features/dashboards/OrganizeScreen");
const { WidgetScreen } = await import("../../src/features/dashboards/WidgetScreen");
const { WidgetEditScreen } = await import("../../src/features/dashboards/WidgetEditScreen");
const { DriveScreen } = await import("../../src/features/drive/DriveScreen");
const { IssuesScreen } = await import("../../src/features/issues/IssuesScreen");
const { MemoryScreen } = await import("../../src/features/memory/MemoryScreen");
const { RoutinesScreen } = await import("../../src/features/routines/RoutinesScreen");
const { SearchResults } = await import("../../src/features/search/SearchResults");
const { SectorScreen } = await import("../../src/features/team/SectorScreen");
const { TeamScreen } = await import("../../src/features/team/TeamScreen");
const { VaultAccessScreen } = await import("../../src/features/vault/VaultAccessScreen");
const { VaultConnectScreen } = await import("../../src/features/vault/VaultConnectScreen");
const { VaultConnectionScreen } = await import("../../src/features/vault/VaultConnectionScreen");
const { VaultItemScreen } = await import("../../src/features/vault/VaultItemScreen");
const { VaultScreen } = await import("../../src/features/vault/VaultScreen");
const { WikiScreen } = await import("../../src/features/wiki/WikiScreen");

/** Each screen, and what it reads that didn't answer. */
const SCREENS: [string, ReactNode, string][] = [
  ["Inbox", <ActivityScreen key="" />, "notifications.list"],
  ["the conversations", <ConversationListScreen key="" />, "chat.channels"],
  ["the threads", <ThreadsScreen key="" />, "threads.list"],
  ["the team", <TeamScreen key="" />, "agentGroups.list"],
  ["a department", <SectorScreen key="" id="g1" />, "agentGroups.list"],
  ["tasks", <IssuesScreen key="" />, "issues.list"],
  ["routines", <RoutinesScreen key="" />, "routines.list"],
  ["Drive", <DriveScreen key="" />, "artifacts.page"],
  ["the wiki", <WikiScreen key="" />, "wiki.tree"],
  ["the memory", <MemoryScreen key="" />, "memory.listAll"],
  ["a board", <BoardScreen key="" id="b1" />, "dashboards.get"],
  ["a board's name", <BoardEditScreen key="" id="b1" />, "dashboards.get"],
  ["who sees a board", <ShareScreen key="" id="b1" />, "dashboards.get"],
  ["a board's order", <OrganizeScreen key="" id="b1" />, "dashboards.get"],
  ["a widget", <WidgetScreen key="" id="w1" />, "dashboards.widget"],
  ["a widget's fields", <WidgetEditScreen key="" id="w1" field="title" />, "dashboards.widget"],
  ["the Vault", <VaultScreen key="" />, "vault.overview"],
  ["a Vault item", <VaultItemScreen key="" id="i1" />, "vault.item"],
  ["who uses a Vault item", <VaultAccessScreen key="" itemId="i1" />, "vault.item"],
  ["an app connected to the Vault", <VaultConnectionScreen key="" id="c1" />, "vault.overview"],
  [
    "connecting an app to the Vault",
    <VaultConnectScreen key="" kind="onepassword" connectionId="c1" />,
    "vault.overview",
  ],
];

test.each(SCREENS)(
  "%s that didn't load says so, never as an empty one, and Try again asks again",
  async (_, ui, read) => {
    const [area, method] = read.split(".") as [keyof ApiClient, string];
    let asked = 0;
    const down = async () => {
      asked++;
      throw new ApiError(500, "internal", "Down");
    };
    await show(ui, { server: (api) => Object.assign(api, { [area]: { ...api[area], [method]: down } }) });
    expect(words()).toContain("Couldn't load this");
    const before = asked;
    await press("Try again");
    expect(asked).toBeGreaterThan(before);
  },
);

test("a search that failed says so, never that nothing was found, and Try again asks again", async () => {
  let down = true;
  await show(<SearchResults q="zebra" onClear={() => {}} />, {
    server: (api) => {
      const query = api.search.query;
      api.search.query = async (...input) => {
        if (down) throw new ApiError(500, "internal", "Down");
        return query(...input);
      };
    },
  });
  await until(() => expect(words()).toContain("Couldn't load this"));
  expect(words()).not.toContain("Nothing found for");
  down = false;
  await press("Try again");
  expect(words()).toContain("Nothing found for “zebra”.");
});
