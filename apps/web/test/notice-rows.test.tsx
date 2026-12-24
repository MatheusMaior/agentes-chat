import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const agentLine = (id: string, meta: Record<string, unknown>, body = "Deixei o recado para a equipe.") => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent" as const, id: ADA_ID },
  body,
  mentionedAgentIds: [],
  agentRunId: null,
  meta,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
});

test("only the intended recipient sees a pending feedback offer under an agent reply", async () => {
  const state = seedState();
  const offer = (id: string, forUserId: string, summary: string, status = "offered") =>
    agentLine(id, { feedbackOffer: { id, forUserId, summary, text: "Detalhes", state: status } });
  const me = state.me?.user.id;
  if (!me) throw new Error("missing session");
  state.messages = [
    offer("report-1", me, "Busca indisponível"),
    offer("report-2", "u-joao", "Falha na conexão"),
    offer("report-3", me, "Erro ao enviar", "dismissed"),
  ];
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  expect(screen().getByRole("group", { name: "Relato sobre o app" }).textContent).toContain("Busca indisponível");
  expect(document.body.textContent).not.toContain("Falha na conexão");
  expect(document.body.textContent).not.toContain("Erro ao enviar");
});

// The geometry guard lays these out at phone widths too: a sentence beside its action must never wrap a word a line.
test("a mention that woke nobody: the event pill and the reach line with its action, both the one automatic line", async () => {
  const state = seedState();
  const atlas = state.agents.find((a) => a.id === ATLAS_ID);
  if (atlas) atlas.audience = { mode: "people", userIds: [], roleIds: [] };
  state.messages.push(
    agentLine("m-reach", { reach: [{ agentId: ATLAS_ID, handle: "atlas", reason: "audience", userId: "u-joao" }] }),
    agentLine(
      "m-skip",
      { notice: { kind: "wake_skipped", text: "A menção não chamou ninguém.", refs: { agentHandles: "atlas" } } },
      "",
    ),
  );
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);

  // One of the conversation's automatic lines: its sentence, then its action as a word.
  const row = screen()
    .getByText(/Não consegui chamar o/)
    .closest(".ac-eventpill") as HTMLElement;
  expect(row.querySelector(".ac-eventpill__text")?.textContent).toContain("só quem cuida dele pode");
  expect(row.querySelector(".ac-eventpill__action")?.textContent).toBe("Deixar João falar com ele");
  expect(screen().getByText("A menção de Ada não chamou Atlas")).toBeTruthy();
});

test("an agent's Contact us button: only its person sees it, and it opens the support chat", async () => {
  const state = seedState({ authConfig: { supportChat: { url: "https://chat.example.com", websiteToken: "site" } } });
  const me = state.me?.user.id;
  if (!me) throw new Error("missing session");
  state.messages = [
    agentLine("m-contact", { contactOffer: { forUserId: me } }, "Não consigo mudar a cobrança daqui."),
    agentLine("m-other", { contactOffer: { forUserId: "u-joao" } }, "Isso precisa de alguém da equipe."),
  ];
  const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const rows = screen().getAllByRole("group", { name: "Fale conosco" });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("Uma pessoa do suporte pode ajudar com isso");
  await act(async () => fireEvent.click(rows[0]?.querySelector("button") as HTMLElement));
  await settle(2);
  expect(router.state.location.search).toMatchObject({ support: "chat" });
});
