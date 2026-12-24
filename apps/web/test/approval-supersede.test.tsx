import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const BODY =
  "Oi, Rita. Obrigado pelo retorno sobre o relatório semanal. Corrigimos o filtro de datas e o painel já mostra a semana certa. Se mais alguma coisa parecer estranha, responda este e-mail que a gente olha na hora.";

/** Two replies to one received email on one card: the first replaced by the second, asked in a later turn. */
function replaced() {
  const state = seedState();
  const [merge] = state.approvals;
  if (!merge) throw new Error("no approval");
  const reply = (id: string, text: string, minutes: number) => ({
    ...merge,
    id,
    tool: "reply_to_received_email",
    scope: "mail:send",
    title: "Mail: reply_to_received_email",
    detail: "reply_to_received_email",
    connector: "mailservice",
    params: {
      email_id: "3f2a9c1e-5b7d-4e8f-a1c2-d3e4f5a6b7c8",
      inbox_id: "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
      subject: "Re: Feedback de Rita",
      text,
    },
    createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
  });
  const decidedAt = new Date(Date.now() - 60_000).toISOString();
  state.approvals.splice(
    0,
    1,
    {
      ...reply("ap-old", "Oi, Rita. Obrigado pelo retorno.", 5),
      status: "canceled",
      supersededById: "ap-new",
      decidedAt,
    },
    reply("ap-new", BODY, 1),
  );
  const cardMessage = state.messages.find((m) => m.id === "msg-card");
  if (cardMessage) cardMessage.meta = { ...cardMessage.meta, approvalId: "ap-old" };
  return state;
}

describe("an approval the agent asked for again", () => {
  test("the replaced one is one muted line on the card; the new one reads as the message, its ids only in the details", async () => {
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(replaced()) });
    await settle(4);
    await act(async () => r.sockets.last().open());
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    const old = card.querySelector('.rq__item[data-status="canceled"]') as HTMLElement;
    expect(old.classList.contains("rq__item--replaced")).toBe(true);
    // Its title and one quiet line; no time while the newer one waits, the card's one time being when it was asked
    // (ADR 0273, addendum of 2026-12-03).
    expect(old.querySelector(".rq__result:not([data-tone]) .rq__result-text")?.textContent).toBe(
      "Substituída pela versão abaixo",
    );
    // One line: no values, no message, no buttons.
    expect(old.querySelector(".rq-letter")).toBeNull();
    expect(old.querySelector("button")).toBeNull();
    const fresh = card.querySelector('.rq__item[data-status="pending"]') as HTMLElement;
    // The ids say nothing to a person: not on the card's line.
    expect(fresh.textContent).not.toContain("3f2a9c1e");
    expect(fresh.textContent).not.toContain("Email id");
    // The message as it goes out, in what "Detalhes" opens.
    expect(fresh.querySelector(".rq-mail")).toBeNull();
    await act(async () => fireEvent.click(within(fresh).getByRole("button", { name: "Ver detalhes" })));
    await settle(2);
    const letter = fresh.querySelector(".rq-mail") as HTMLElement;
    expect(letter.querySelector(".rq-mail__subject")?.textContent).toBe("Re: Feedback de Rita");
    expect(letter.querySelector(".rq-mail__to")?.textContent).toBe("Para quem enviou a mensagem");
    expect(letter.querySelector(".rq-mail__body")?.textContent).toBe(BODY);
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("asked again on a card of its own: the old card says it was replaced, the one to decide is the newest", async () => {
    const state = replaced();
    const card = state.messages.find((m) => m.id === "msg-card");
    if (!card) throw new Error("no card");
    // The agent said something in between, then asked again: its new card comes last.
    state.messages.push(
      {
        ...card,
        id: "msg-between",
        body: "Ajustei o texto.",
        meta: {},
        createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
      },
      {
        ...card,
        id: "msg-card-new",
        meta: { ...card.meta, approvalId: "ap-new" },
        createdAt: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    const fresh = state.approvals.find((a) => a.id === "ap-new");
    if (fresh) fresh.messageId = "msg-card-new";
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    await act(async () => r.sockets.last().open());
    const rows = [...document.querySelectorAll("[data-message-id]")].map((el) => el.getAttribute("data-message-id"));
    expect(rows.indexOf("msg-card-new")).toBeGreaterThan(rows.indexOf("msg-card"));
    const old = document.querySelector('[data-message-id="msg-card"]') as HTMLElement;
    expect(old.querySelector('[data-status="pending"]')).toBeNull();
    expect(old.textContent).toContain("Substituída pela versão abaixo");
    const latest = document.querySelector('[data-message-id="msg-card-new"]') as HTMLElement;
    expect(within(latest).getByRole("button", { name: "Recusar" })).toBeTruthy();
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("worst case: an unbreakable subject, long addresses and mixed scripts wrap inside the message", async () => {
    const state = seedState();
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    state.approvals.splice(0, 1, {
      ...merge,
      tool: "send_email",
      scope: "mail:send",
      title: "Mail: send_email",
      detail: "send_email",
      connector: "mailservice",
      params: {
        to: ["maximiliano.de.albuquerque.vasconcelos.e.silva@subdominio-muito-longo.example.com", "x@example.com"],
        subject: `Atualização_${"A".repeat(90)}`,
        html: `<p>こんにちは 🎉 ${"palavra ".repeat(80)}</p>`,
      },
    });
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    await act(async () => r.sockets.last().open());
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Ver detalhes" })));
    await settle(2);
    const preview = card.querySelector(".rq-mail") as HTMLElement;
    expect(preview.querySelector(".rq-mail__to")?.textContent).toStartWith("Para maximiliano.");
    // The markup is not the message: its words are.
    expect(preview.querySelector(".rq-mail__body")?.textContent).toStartWith("こんにちは 🎉 palavra");
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });
});
