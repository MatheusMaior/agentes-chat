import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type CodeSessionLink } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

/*
 * A code session's card in the conversation it was opened from (ADR 0215 §8, §11): the newest milestone each session
 * told there is the session's card (its title, project, change and state in words), the older ones stay lines. Who is
 * in the session opens it from the card; anyone else only reads where it got to.
 */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

type Milestone = "pr_opened" | "pr_merged" | "closed";

/** A milestone a session told in #eng, as its agent's notice (`meta.notice` of kind `code_session`). */
function milestone(id: string, sessionId: string, title: string, kind: Milestone, minutesAgo: number) {
  return {
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent" as const, id: ADA_ID },
    body: `Code session «${title}»: ${kind}`,
    mentionedAgentIds: [],
    agentRunId: null,
    meta: {
      notice: {
        kind: "code_session",
        from: `Code session «${title}»`,
        text: `${kind} for ${title}`,
        refs: {
          sessionId,
          milestone: kind,
          title,
          repo: "acme/web",
          ...(kind === "closed" ? {} : { number: "12", url: "https://github.com/acme/web/pull/12" }),
        },
      },
    },
    createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  };
}

/** The card's read of a session, as the server gives it for one of its notices. */
const link = (over: Partial<CodeSessionLink> & Pick<CodeSessionLink, "sessionId" | "title">): CodeSessionLink => ({
  repo: "acme/web",
  local: false,
  agentId: ADA_ID,
  state: "open",
  pr: null,
  stat: { files: 3, added: 52, removed: 10, at: "2026-12-01T12:00:00.000Z" },
  member: true,
  ...over,
});

/**
 * #eng with these notices; `links` is what the card reads for each notice (by its message id), a notice missing there
 * answers as a session this reader can't see.
 */
async function open(notices: ReturnType<typeof milestone>[], links: Record<string, CodeSessionLink>) {
  const state = seedState();
  state.messages.push(...notices);
  const api = createFakeApi(state);
  const asked: string[] = [];
  api.code.link = async (_orgId, messageId) => {
    asked.push(messageId);
    const found = links[messageId];
    if (!found) throw new ApiError(404, "not_found", "No such session");
    return found;
  };
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  await showIn(app.services, "en");
  return { ...app, asked };
}

const card = (title: string) => screen().getByRole("region", { name: `Code session “${title}”` });
const cards = () => [...document.querySelectorAll(".mi-linkcard[aria-label]")].map((c) => c.getAttribute("aria-label"));

test("only each session's newest milestone is its card; the older ones stay lines", async () => {
  const { asked } = await open(
    [
      milestone("m-login-pr", "cs-login", "Fix the login form", "pr_opened", 30),
      milestone("m-search-closed", "cs-search", "Search by tag", "closed", 20),
      milestone("m-login-merged", "cs-login", "Fix the login form", "pr_merged", 10),
    ],
    {
      "m-login-merged": link({ sessionId: "cs-login", title: "Fix the login form", state: "merged" }),
      "m-search-closed": link({ sessionId: "cs-search", title: "Search by tag", state: "closed" }),
    },
  );
  expect(cards()).toEqual(["Code session “Search by tag”", "Code session “Fix the login form”"]);
  // Each a card in the message cards' one frame (their width, corners and face), not words loose on the page.
  expect(card("Fix the login form").classList.contains("ac-msgcard")).toBe(true);
  // The pull request it opened before it was merged: the milestone's own line.
  expect(document.body.textContent).toContain("Session “Fix the login form”: PR #12 opened");
  expect(document.querySelector('.mi-linkrow[data-message-id="m-login-pr"]')).toBeNull();
  // The card is read only for the notices it stands on.
  expect([...new Set(asked)].sort()).toEqual(["m-login-merged", "m-search-closed"]);
});

test("each state in words, in the state's color: done for a pull request open or merged", async () => {
  await open(
    [
      milestone("m-a", "cs-a", "Working session", "pr_opened", 40),
      milestone("m-b", "cs-b", "Waiting on review", "pr_opened", 30),
      milestone("m-c", "cs-c", "Shipped", "pr_merged", 20),
      milestone("m-d", "cs-d", "Given up", "closed", 10),
    ],
    {
      "m-a": link({ sessionId: "cs-a", title: "Working session", state: "open" }),
      "m-b": link({ sessionId: "cs-b", title: "Waiting on review", state: "pr", pr: { number: 12, url: null } }),
      "m-c": link({ sessionId: "cs-c", title: "Shipped", state: "merged" }),
      "m-d": link({ sessionId: "cs-d", title: "Given up", state: "closed" }),
    },
  );
  const stateOf = (title: string) => {
    const st = card(title).querySelector(".code-st") as HTMLElement;
    return { text: st.textContent, done: st.classList.contains("code-st--ok") };
  };
  expect(stateOf("Working session")).toEqual({ text: "In progress", done: false });
  expect(stateOf("Waiting on review")).toEqual({ text: "PR open", done: true });
  expect(stateOf("Shipped")).toEqual({ text: "Merged", done: true });
  expect(stateOf("Given up")).toEqual({ text: "Session closed", done: false });
  // Its project and the size of its change, as the session's list says them.
  const meta = card("Working session").querySelector(".mi-head__meta") as HTMLElement;
  expect(meta.textContent).toContain("acme/web");
  expect(meta.querySelector(".code-n")?.textContent).toBe("+52 −10");
});

test("a change git hasn't counted yet, or that adds and removes nothing, shows no size", async () => {
  await open(
    [
      milestone("m-a", "cs-a", "Not read yet", "pr_opened", 20),
      milestone("m-b", "cs-b", "Nothing changed", "pr_opened", 10),
    ],
    {
      "m-a": link({ sessionId: "cs-a", title: "Not read yet", stat: { files: 0, added: 4, removed: 0, at: null } }),
      "m-b": link({
        sessionId: "cs-b",
        title: "Nothing changed",
        stat: { files: 0, added: 0, removed: 0, at: "2026-12-01T12:00:00.000Z" },
      }),
    },
  );
  expect(card("Not read yet").querySelector(".code-n")).toBeNull();
  expect(card("Nothing changed").querySelector(".code-n")).toBeNull();
});

test("who is in the session opens it from its title and See session; its PR opens on its host", async () => {
  const opened: unknown[][] = [];
  const realOpen = window.open;
  window.open = ((...args: unknown[]) => {
    opened.push(args);
    return null;
  }) as typeof window.open;
  try {
    const { router } = await open([milestone("m-pr", "cs-login", "Fix the login form", "pr_opened", 5)], {
      "m-pr": link({
        sessionId: "cs-login",
        title: "Fix the login form",
        state: "pr",
        pr: { number: 12, url: "https://github.com/acme/web/pull/12" },
      }),
    });
    const c = card("Fix the login form");
    expect(within(c).getByRole("link", { name: "Fix the login form" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/code/cs-login`,
    );
    await click(within(c).getByRole("button", { name: "Open PR #12" }));
    expect(opened).toEqual([["https://github.com/acme/web/pull/12", "_blank", "noopener"]]);
    await click(within(c).getByRole("button", { name: "See session" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/code/cs-login`);
  } finally {
    window.open = realOpen;
  }
});

test("someone outside the session only reads where it got to: no link and no See session", async () => {
  await open([milestone("m-closed", "cs-login", "Fix the login form", "closed", 5)], {
    "m-closed": link({ sessionId: "cs-login", title: "Fix the login form", state: "closed", member: false }),
  });
  const c = card("Fix the login form");
  expect(within(c).queryByRole("link")).toBeNull();
  expect(within(c).queryByRole("button", { name: "See session" })).toBeNull();
  expect(c.querySelector("h3")?.textContent).toBe("Fix the login form");
  // Nothing to press at all: no foot.
  expect(c.querySelector(".mi-linkcard__foot")).toBeNull();
  expect(c.querySelector(".code-st")?.textContent).toBe("Session closed");
});

test("a session the card can't read (gone, or not this reader's) keeps the milestone's line", async () => {
  await open([milestone("m-merged", "cs-gone", "Old work", "pr_merged", 5)], {});
  expect(cards()).toEqual([]);
  expect(document.body.textContent).toContain("Session “Old work”: PR #12 merged");
});
