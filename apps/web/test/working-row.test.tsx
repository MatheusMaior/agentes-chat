import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const ids = { threadId: null, runId: "r-live", agentId: ADA_ID };

const open = async () => {
  const state = seedState();
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const ev = (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
  return { state, ev };
};
const started = (ev: (event: Record<string, unknown>) => Promise<void>) =>
  ev({ type: "agent.run", ...ids, status: "running", startedAt: new Date(Date.now() - 73_000).toISOString() });
/** At work for a while already, on a step. */
const thinking = async (ev: (event: Record<string, unknown>) => Promise<void>) => {
  await started(ev);
  await ev({ type: "agent.tool", ...ids, tool: "read_file", toolUseId: "t1", detail: "apps/api/auth/refresh.ts" });
  await settle(3);
};
/** At work for a while already, writing its reply (an older server's delta carries some of it). */
const writing = async (ev: (event: Record<string, unknown>) => Promise<void>) => {
  await started(ev);
  await ev({ type: "agent.typing", ...ids });
  await ev({ type: "agent.delta", ...ids, seq: 0, text: "O refresh expira cedo." });
  await settle(3);
};
/** The conversation's last row while it works, and its line. */
const tail = () => document.querySelector(".working-tail") as HTMLElement;
const line = () => tail().querySelector(".working-tail__line") as HTMLElement;
/** The bar above the composer: it holds no work any more. */
const bar = () => document.querySelector(".channel__composer > .ac-typing") as HTMLElement;
const row = () => document.querySelector('[data-run-id="r-live"]') as HTMLElement | null;
const typing = (ev: (event: Record<string, unknown>) => Promise<void>) =>
  ev({ type: "user.typing", userId: "u-joao", threadId: null, ttlMs: 6000 });
const cancels = (state: ReturnType<typeof seedState>) => state.calls.filter((c) => c.method === "agents.cancelRun");

describe("while it works the conversation's last row says it, as a reply on its way: no row of its own, writing or not", () => {
  test("on a step: its face in its aura, what it does and its time, no stop; the bar above the composer is empty", async () => {
    const { state, ev } = await open();
    await thinking(ev);
    await act(() => new Promise((r) => setTimeout(r, 2100)));
    await settle(2);
    expect(row()).toBeNull();
    expect(document.querySelector(".ac-msg--waiting")).toBeNull();
    // The last thing in the conversation.
    expect(tail().parentElement?.lastElementChild).toBe(tail());
    expect(tail().querySelector(".working-tail__face .ac-avatar--agent > .ac-aura")).not.toBeNull();
    // One aura behind the face, its light inside it.
    expect(tail().querySelectorAll(".ac-aura > .ac-aura__light")).toHaveLength(1);
    expect(line().querySelector(".ac-typing__text")?.textContent).toBe("Ada mexendo nos arquivos do PC · refresh.ts…");
    expect(line().querySelector(".ac-typing__step")?.getAttribute("title")).toBe(
      "mexendo nos arquivos do PC · refresh.ts…",
    );
    expect(line().querySelector(".run-tail__clock")?.textContent).toBe("1 min");
    expect(bar().dataset.active).toBe("false");
    expect(bar().textContent).toBe("");
    // The row says only what it does: the composer's stop is the one.
    expect(within(line()).queryByRole("button", { name: "Parar" })).toBeNull();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Parar a Ada" })));
    await settle(2);
    expect(cancels(state)).toHaveLength(1);
  });

  test("its first minute shows no time", async () => {
    const { ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running", startedAt: new Date(Date.now() - 20_000).toISOString() });
    await settle(3);
    expect(line().querySelector(".run-tail__clock")?.textContent).toBe("");
  });

  test("writing: still no row and none of its words; the row says it writes and its time, the composer stops it", async () => {
    const { state, ev } = await open();
    await writing(ev);
    expect(row()).toBeNull();
    expect(document.body.textContent).not.toContain("O refresh expira cedo.");
    expect(line().querySelector(".ac-typing__text")?.textContent).toBe("Ada escrevendo…");
    expect(line().querySelector(".run-tail__clock")?.textContent).toBe("1 min");
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Parar a Ada" })));
    await settle(2);
    expect(cancels(state)).toHaveLength(1);
  });

  test("someone typing beside it: her row stays hers, his words go above the composer, never his face in her row", async () => {
    const { ev } = await open();
    await thinking(ev);
    await typing(ev);
    await settle(2);
    expect(line().querySelector(".ac-typing__text")?.textContent).toBe("Ada mexendo nos arquivos do PC · refresh.ts…");
    const took = line().querySelector(".run-tail__clock") as HTMLElement;
    expect(took.textContent).toBe("1 min");
    // Her row holds her alone: no other face, nobody else's words.
    expect(tail().querySelectorAll(".ac-avatar")).toHaveLength(1);
    expect(tail().textContent).not.toContain("João");
    expect(tail().querySelector(".ac-avatar--person, .ac-typing__dots")).toBeNull();
    // He is the line above the composer: dots and words, no face.
    expect(bar().dataset.typing).toBe("true");
    expect(bar().querySelector(".ac-typing__text")?.textContent).toBe("João está digitando…");
    expect(bar().querySelector(":scope > .ac-typing__dots")).not.toBeNull();
    expect(bar().querySelector(".ac-typing__tok, .ac-avatar")).toBeNull();
  });

  test("reading the web: how many sites it reads, their names under the line, and both stay until it answers", async () => {
    const { ev } = await open();
    await started(ev);
    const web = (first: string, second: string) =>
      ev({
        type: "agent.web",
        ...ids,
        toolUseId: "w1",
        looks: [
          { site: "www.guia.example", state: first },
          { site: "blog.example", state: second },
        ],
      });
    const names = () =>
      within(within(tail()).getByRole("list", { name: "Sites que olhou" }))
        .getAllByRole("listitem")
        .map((li) => li.querySelector(".web-sites__name")?.textContent);
    await ev({ type: "agent.tool", ...ids, tool: "web_fetch", toolUseId: "w1" });
    await web("open", "open");
    await settle(3);
    expect(line().querySelector(".ac-typing__text")?.textContent).toBe("Ada lendo 2 sites…");
    // One already read: the number is the call's, so the line doesn't turn at each page.
    await web("done", "open");
    await settle(3);
    expect(line().querySelector(".ac-typing__text")?.textContent).toBe("Ada lendo 2 sites…");
    await web("done", "failed");
    await ev({ type: "agent.tool", ...ids, tool: null, toolUseId: "w1" });
    await settle(3);
    expect(line().querySelector(".ac-typing__text")?.textContent).not.toContain("lendo 2 sites");
    expect(names()).toEqual(["guia.example", "blog.example"]);
  });

  test("only what it does now: no trail of what it did under its line, the line level with its face", async () => {
    const { ev } = await open();
    await started(ev);
    await ev({ type: "agent.tool", ...ids, tool: "read_file", toolUseId: "t1", said: "Primeiro o login" });
    await ev({ type: "agent.tool", ...ids, tool: "search_context", toolUseId: "t2" });
    await ev({ type: "agent.tool", ...ids, tool: "read_file", toolUseId: "t3" });
    await settle(3);
    await act(() => new Promise((r) => setTimeout(r, 3100)));
    await settle(2);
    // What it did is its reply's block once it posts; the row says what it does now, in one line.
    expect(tail().querySelector(".working-tail__trail")).toBeNull();
    expect(tail().querySelectorAll(".working-tail__line")).toHaveLength(1);
    expect(line().classList.contains("ac-captop")).toBe(false);
  });
});

test("the composer's own stop is there too while the row speaks", async () => {
  const { ev } = await open();
  await writing(ev);
  expect(line()).not.toBeNull();
  expect(screen().getByRole("button", { name: "Parar a Ada" })).toBeTruthy();
});
