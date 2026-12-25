import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AiChoice, PlanChoice } from "@agenteschat/client/lib/no-ai";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ConnectChoices } from "@/components/arrival/ConnectChoices";
import { createFakeApi, seedState } from "./fake-api";
import { renderPage, screen, settle } from "./render";

/*
 * Which AI (ADR 0160), as flat rows everywhere the choices show (ADR 0264): each maker's bare mark, its name and the
 * chevron on one line; no card, no chip, no description. The only line under a name is a fact that changes the pick
 * (the plan doesn't run on that computer's system). The other plans' row leads with three of their makers and opens
 * them here.
 */

afterEach(() => cleanup());

const choices = async (
  opts: { mayAddKey?: boolean; dims?: (c: PlanChoice) => boolean; offSystem?: (c: PlanChoice) => string | null } = {},
) => {
  const picked: AiChoice[] = [];
  // In a box's padding, as wherever it shows: a flat row's hover reaches past the text on both sides.
  await renderPage(
    <div style={{ padding: "0 16px" }}>
      <ConnectChoices
        mayAddKey={opts.mayAddKey ?? true}
        dims={opts.dims ?? (() => false)}
        {...(opts.offSystem ? { offSystem: opts.offSystem } : {})}
        onPick={(c) => picked.push(c)}
      />
    </div>,
    { api: createFakeApi(seedState()) },
  );
  await settle(2);
  return picked;
};
const list = () => document.querySelector(".arrival-opts") as HTMLElement;
const rows = () =>
  [...list().querySelectorAll(":scope > .ac-optrow")].map((r) => ({
    title: r.querySelector(".ac-optrow__title")?.textContent,
    line: r.querySelector(".ac-optrow__desc")?.textContent,
  }));

describe("the AI's choices as flat rows (ConnectChoices)", () => {
  test("one line a choice: the two plans most people have, the others, a key, and starting free last; no chip", async () => {
    await choices();
    expect(list().classList.contains("ac-optlinks--flat")).toBe(true);
    expect(rows()).toEqual([
      { title: "Claude", line: undefined },
      { title: "ChatGPT", line: undefined },
      { title: "Outro plano", line: undefined },
      { title: "Chave de API", line: undefined },
      { title: "Começar grátis com o OpenCode", line: undefined },
    ]);
    expect(list().querySelector(".ac-chip")).toBeNull();
    expect(list().querySelector(".ac-optrow__side")).toBeNull();
    // Every row leads with its mark (or the key's icon), a chevron at its end.
    expect(list().querySelectorAll(":scope > .ac-optrow > .ac-optrow__lead")).toHaveLength(5);
    expect(list().querySelectorAll(":scope > .ac-optrow > .ac-optrow__go")).toHaveLength(5);
  });

  test("each maker's bare mark at a line icon's size; the other plans' row, a stack of three makers", async () => {
    await choices();
    const lead = (title: string) =>
      within(list()).getByRole("button", { name: title }).closest(".ac-optrow")?.querySelector(".ac-optrow__lead");
    expect(lead("Claude")?.querySelector(".ac-brand")?.classList.contains("ac-brand--xs")).toBe(true);
    expect(lead("Começar grátis com o OpenCode")?.querySelector(".ac-brand")?.getAttribute("data-mark")).toBeTruthy();
    const stack = lead("Outro plano")?.querySelector(".ac-brand-stack");
    expect(stack?.querySelectorAll(":scope > .ac-brand")).toHaveLength(3);
  });

  test("the other plans open here, each its own row; a pick says which", async () => {
    const picked = await choices();
    const others = within(list()).getByRole("button", { name: "Outro plano" });
    expect(others.getAttribute("aria-expanded")).toBe("false");
    await act(async () => fireEvent.click(others));
    await settle(2);
    const titles = rows().map((r) => r.title);
    expect(titles.slice(0, 5)).toEqual(["Claude", "ChatGPT", "Gemini", "Grok", "Cursor"]);
    expect(titles).not.toContain("Outro plano");
    await act(async () => fireEvent.click(within(list()).getByRole("button", { name: "Grok" })));
    await act(async () =>
      fireEvent.click(within(list()).getByRole("button", { name: "Começar grátis com o OpenCode" })),
    );
    expect(picked).toEqual(["grok", "zen"]);
  });

  test("no key for who may not add one; a plan that can't sign in now dims its mark", async () => {
    await choices({ mayAddKey: false, dims: (c) => c === "claude" });
    expect(rows().map((r) => r.title)).not.toContain("Chave de API");
    const claude = within(list()).getByRole("button", { name: "Claude" }).closest(".ac-optrow");
    expect(claude?.querySelector(".ac-brand--off")).not.toBeNull();
    expect(
      screen().getByRole("button", { name: "ChatGPT" }).closest(".ac-optrow")?.querySelector(".ac-brand--off"),
    ).toBeNull();
  });

  test("a plan that doesn't run on the computer's system says so under its name, the only line a row gets", async () => {
    await choices({ offSystem: (c) => (c === "chatgpt" || c === "cursor" ? "Windows" : null) });
    const byTitle = Object.fromEntries(rows().map((r) => [r.title, r.line]));
    expect(byTitle.Claude).toBeUndefined();
    expect(byTitle.ChatGPT).toContain("Windows");
    // One of the other plans can't run there: their row says which before it opens.
    expect(byTitle["Outro plano"]).toContain("Cursor");
  });
});
