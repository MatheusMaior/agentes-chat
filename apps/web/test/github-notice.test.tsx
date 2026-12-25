import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const notice = (
  id: string,
  refs: Record<string, string>,
  minutesAgo: number,
  text = "Pode revisar o teste?",
  kind = "github_event",
) => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent" as const, id: ATLAS_ID },
  body: "drive-by commented on PR #12 (acme/app) on GitHub: Pode revisar o teste?",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {
    notice: {
      kind,
      text,
      refs: {
        event: "comment",
        item: "pull_request",
        who: "drive-by",
        number: "12",
        repo: "acme/app",
        url: "https://github.com/acme/app/pull/12#issuecomment-1",
        ...refs,
      },
    },
  },
  createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});
const row = (id: string) => {
  const event = document.querySelector<HTMLElement>(`.channel__messages > .cn-pill[data-message-id="${id}"]`);
  if (!event) throw new Error(`Missing event ${id}`);
  return event;
};

test("a merge keeps the disclosure in its card's summary and opens the pull request link below it", async () => {
  const url = "https://github.com/acme/app/pull/12";
  const state = seedState({ messages: [notice("merged", { event: "merged", url }, 1, "")] });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);

  const card = row("merged").querySelector(".cn-github") as HTMLElement;
  const inside = within(card);
  const label = inside.getByText("drive-by fez o merge do PR #12 (acme/app) no GitHub");
  const show = inside.getByRole("button", { name: "Ver", expanded: false });
  // A quiet word and its chevron, as every event's, never a plated button.
  expect(show.classList.contains("ac-eventpill__more")).toBe(true);
  expect(show.closest(".cn-github__main")).toBe(label);
  expect(inside.queryByRole("link")).toBeNull();
  await act(async () => fireEvent.click(show));
  expect(inside.getByRole("link").getAttribute("href")).toBe(url);
  await act(async () => fireEvent.click(inside.getByRole("button", { name: "Ocultar", expanded: true })));
  expect(inside.queryByRole("link")).toBeNull();
});

test("a GitHub comment opens and closes inside its card, with one way to request a reply", async () => {
  const state = seedState();
  // The worst case the line must wrap, never cut: a long name and repository, and both of its actions.
  const long = {
    outside: "1",
    who: "Maria Aparecida dos Santos Figueiredo-Albuquerque",
    number: "123456",
    repo: "an-organization-with-a-long-name/a-repository-with-an-even-longer-name",
  };
  state.messages.push(
    notice("m-asked", { outside: "1", answeredBy: "u-joao" }, 3),
    notice("m-new", { outside: "1" }, 2),
    notice("m-long", long, 1),
  );
  const api = createFakeApi(state);
  const answer = api.chat.answerGitHub;
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  api.chat.answerGitHub = async (...args) => {
    await pending;
    return answer(...args);
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);

  expect(screen().getAllByText("drive-by comentou no PR #12 (acme/app) no GitHub").length).toBe(2);
  expect(screen().getByText(`${long.who} comentou no PR #${long.number} (${long.repo}) no GitHub`)).toBeTruthy();
  const card = row("m-new").querySelector(".cn-github") as HTMLElement;
  const inside = within(card);
  const show = inside.getByRole("button", { name: "Ver", expanded: false });
  const reply = inside.getByRole("button", { name: "Pedir resposta" }) as HTMLButtonElement;
  expect(inside.getAllByRole("button")).toEqual([show, reply]);
  expect(inside.queryByText("Pode revisar o teste?")).toBeNull();
  await act(async () => fireEvent.click(show));
  expect(inside.getByText("Pode revisar o teste?")).toBeTruthy();
  expect(inside.getByRole("link").getAttribute("href")).toBe("https://github.com/acme/app/pull/12#issuecomment-1");
  await act(async () => fireEvent.click(inside.getByRole("button", { name: "Ocultar", expanded: true })));
  expect(inside.queryByText("Pode revisar o teste?")).toBeNull();
  expect(show.getAttribute("aria-expanded")).toBe("false");

  // Only the ones nobody asked about yet.
  const ask = screen().getAllByRole("button", { name: "Pedir resposta" });
  expect(ask.length).toBe(2);
  await act(async () => fireEvent.click(reply));
  expect(reply.disabled).toBe(true);
  expect(reply.getAttribute("aria-busy")).toBe("true");
  await act(async () => fireEvent.click(reply));
  await act(async () => release());
  expect(reply.disabled).toBe(false);
  expect(reply.hasAttribute("aria-busy")).toBe(false);
  expect(state.calls.filter((c) => c.method === "chat.answerGitHub").map((c) => c.args)).toEqual([[ORG_ID, "m-new"]]);
});

test("a failed check can open its details, a reply can stand alone and an event without controls is the same card without them", async () => {
  const state = seedState({
    messages: [
      notice("check", { check: "Build" }, 3, "Build failed", "github_check"),
      notice("reply", { outside: "1", url: "" }, 2, ""),
      notice("plain", { url: "" }, 1, ""),
    ],
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const check = row("check");
  expect(check.querySelector(".cn-github__main [data-mark=github]")).toBeTruthy();
  expect(check.querySelector("time")?.textContent).toBeTruthy();
  const show = within(check).getByRole("button", { name: "Ver" });
  await act(async () => fireEvent.click(show));
  expect(within(check).getByText("Build failed")).toBeTruthy();
  expect(
    within(row("reply"))
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Pedir resposta"]);
  expect(row("plain").querySelector(".cn-github__main .cn-github__time")).toBeTruthy();
  expect(within(row("plain")).queryByRole("button")).toBeNull();
});

test("Compact keeps the GitHub mark and clock in its event columns and the controls in the card", async () => {
  const state = withChatPrefs(
    seedState({ messages: [notice("compact", { outside: "1" }, 2), notice("merge", { event: "merged" }, 1, "")] }),
    { channelStyle: "compact" },
  );
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  for (const event of [row("compact"), row("merge")]) {
    expect(event.querySelector(".ac-eventpill__mark [data-mark=github]")).toBeTruthy();
    expect(event.querySelector(".ac-eventpill__time")?.textContent).toBeTruthy();
  }
  expect(row("compact").querySelectorAll(".cn-github__actions button")).toHaveLength(2);
  const merge = row("merge");
  expect(merge.querySelector(".cn-github__actions")).toBeNull();
  expect(within(merge).getByRole("button", { name: "Ver", expanded: false })).toBeTruthy();
});
