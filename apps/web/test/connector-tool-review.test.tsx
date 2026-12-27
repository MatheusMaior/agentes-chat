import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CustomServer, CustomTool } from "@agenteschat/client";
import {
  matchTool,
  partsOf,
  reviewDecisions,
  reviewToolsOf,
  subjectLabel,
  toolName,
} from "@agenteschat/client/lib/tool-review";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ToolReview, type ToolReviewState } from "@/components/ToolReview";
import { createI18n } from "@/i18n";
import { createFakeApi, seedState } from "./fake-api";
import { renderPage, screen } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

const pt = createI18n("pt-BR").t as TFunction;
const en = createI18n("en").t as TFunction;

/** A tool as the backend lists it: at the level it works at (ADR 0016 addendum of 2026-12-09). */
function tool(name: string, level: "read" | "write" | "approval", extra: Partial<CustomTool> = {}): CustomTool {
  const { subject, ...nameParts } = partsOf(name);
  return {
    name,
    description: `${name} (from the server)`,
    readOnlyHint: null,
    suggestedAccess: level,
    access: null,
    level,
    suggestionSource: "verb",
    suggestionReason: null,
    sensitive: level === "approval",
    pending: false,
    off: false,
    nameParts,
    subject,
    label: name,
    firstSeenAt: "2026-10-16T00:00:00.000Z",
    ...extra,
  };
}

const SERVER: CustomServer = {
  id: "srv-ads",
  serverUrl: "https://ads.example.com/mcp",
  label: "Ads",
  authType: "oauth",
  reviewedAt: null,
  createdAt: "2026-10-16T00:00:00.000Z",
  tools: [
    tool("campaign_list", "read"),
    tool("campaign_budget_update", "write"),
    tool("campaign_delete", "approval"),
    tool("ad_get", "read"),
    tool("ad_copy", "write"),
    // The judge guessed "write": a guess comes in asking for approval, marked "Nova".
    tool("pixel_track", "approval", {
      suggestedAccess: "write",
      suggestionSource: "judge",
      suggestionReason: "changes_undoable",
      sensitive: false,
      pending: true,
    }),
    tool("report_task_run", "approval", {
      suggestionSource: "judge_failed",
      suggestionReason: "unknown",
      sensitive: false,
      pending: true,
    }),
  ],
};

function Harness({ onState }: { onState: (s: ToolReviewState) => void }) {
  const { t } = useTranslation();
  const tools = reviewToolsOf(t, SERVER);
  const [state, setState] = useState<ToolReviewState>({ levels: {}, decided: new Set() });
  return (
    <ToolReview
      name="Ads"
      tools={tools}
      state={state}
      onChange={(s) => {
        setState(s);
        onState(s);
      }}
    />
  );
}

async function mount() {
  const ref: { state: ToolReviewState } = { state: { levels: {}, decided: new Set() } };
  await renderPage(<Harness onState={(s) => (ref.state = s)} />, { api: createFakeApi(seedState()) });
  return { ref };
}

const row = (name: string) => document.querySelector(`[data-row="${name}"]`) as HTMLElement | null;
const checked = (radiogroup: HTMLElement) =>
  within(radiogroup)
    .getAllByRole("radio")
    .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;

describe("readable names, subjects and search", () => {
  test("names in the person's language from the parts; the technical name only for search", () => {
    expect(toolName(pt, { verb: "get", words: ["campaign", "budget"] }, "campaign_budget_get")).toBe(
      "Ver orçamento da campanha",
    );
    expect(toolName(en, { verb: "get", words: ["campaign", "budget"] }, "campaign_budget_get")).toBe(
      "Get campaign budget",
    );
    expect(toolName(pt, { verb: "list", words: ["tickets"] }, "list_tickets")).toBe("Listar chamados");
    expect(toolName(pt, { verb: "list", words: ["adgroup"] }, "adgroup_list")).toBe("Listar grupos de anúncios");
    // Words we don't know stay as the server wrote them; no verb: the name, readable.
    expect(toolName(pt, { verb: "track", words: ["pixel", "zorb"] }, "pixel_zorb_track")).toBe("Registrar pixel zorb");
    expect(toolName(pt, { verb: null, words: ["ping"] }, "ping")).toBe("Ping");
    expect(subjectLabel(pt, "campaign")).toBe("Campanhas");
    expect(subjectLabel(en, "adgroup")).toBe("Ad groups");
    expect(subjectLabel(pt, "zorb")).toBe("Zorb");
    expect(subjectLabel(pt, "other")).toBe("Outras");
    expect(partsOf("bc_member_remove")).toEqual({ verb: "remove", words: ["bc", "member"], subject: "bc" });
    expect(matchTool({ label: "Ver orçamento da campanha", name: "campaign_budget_get" }, "orcamento")).toEqual({
      ok: true,
      tech: false,
    });
    expect(matchTool({ label: "Ver orçamento da campanha", name: "campaign_budget_get" }, "budget get")).toEqual({
      ok: true,
      tech: true,
    });
    expect(matchTool({ label: "Ver orçamento", name: "x_get" }, "zzz").ok).toBe(false);
  });

  test("what Continuar saves: each level; a “Nova” tool nobody set stays “Nova”", () => {
    const tools = reviewToolsOf(pt, SERVER);
    const body = reviewDecisions(tools, { campaign_list: "off", pixel_track: "approval" }, new Set(["pixel_track"]));
    const by = Object.fromEntries(body.map((b) => [b.name, b]));
    expect(by.campaign_list).toMatchObject({ access: "off", confirmed: false });
    expect(by.pixel_track).toMatchObject({ access: "approval", confirmed: true });
    expect(by.report_task_run).toMatchObject({ access: "approval", confirmed: false });
    // Nobody touched it: sent as it is, never as someone's decision.
    expect(by.campaign_delete).toMatchObject({ access: "approval", confirmed: false });
  });
});

describe("the tools step", () => {
  test("nothing waits for a decision: the levels the tools work at, every tool in its subject", async () => {
    await mount();
    expect(screen().queryByRole("region", { name: /Precisam da sua decisão/ })).toBeNull();
    expect(screen().queryByRole("button", { name: "Aceitar as sugestões" })).toBeNull();
    expect(screen().queryByRole("button", { name: /^Confirmar/ })).toBeNull();
    expect(document.querySelector(".ac-toolpx-ask, .ac-toolpx-spark")).toBeNull();
    const done = screen().getByRole("region", { name: "Pronto. Já está funcionando." });
    expect(done.querySelector(".ac-toolpx-agent")).toBeTruthy();
    expect(done.textContent).toContain("O agente já sabe o que pode fazer sozinho no Ads.");
    const bar = within(done).getByRole("img");
    expect(bar.getAttribute("aria-label")).toBe("2 consultam · 2 mudam · 3 pedem aprovação");
    expect(done.textContent).toContain("2 só consultam");
    expect(done.textContent).toContain("2 mudam coisas");
    expect(done.textContent).toContain("3 pedem sua aprovação");
    expect(screen().queryByRole("button", { name: /^Rever/ })).toBeNull();
  });

  test("a tool whose level was a guess says “Nova” (why on hover), and its subject counts it", async () => {
    await mount();
    const head = screen().getByRole("button", { name: /^Pixels/ });
    expect(head.textContent).toContain("1 ferramenta · 1 pede aprovação · 1 nova");
    await click(head);
    const track = row("pixel_track") as HTMLElement;
    const mark = track.querySelector(".tr-new") as HTMLElement;
    expect(mark.textContent).toBe("Nova");
    expect(mark.getAttribute("title")).toBe("não apaga nada nem gasta dinheiro");
    // The technical name only on hover; the level it came in at (approval, the guess being a guess), checked.
    expect(track.textContent).not.toContain("pixel_track");
    expect(track.getAttribute("title")).toContain("pixel_track");
    const subject = screen().getByRole("region", { name: "Pixels" });
    expect(checked(within(subject).getByRole("radiogroup", { name: "Nível de Registrar pixel" }))).toBe("Aprovação");
    // A tool the name decided is never "Nova".
    expect(screen().getByRole("button", { name: /^Campanhas/ }).textContent).not.toContain("nova");
  });

  test("picking a level for a “Nova” tool is a person's: the mark goes; other tools only change level", async () => {
    const { ref } = await mount();
    await click(screen().getByRole("button", { name: /^Pixels/ }));
    const subject = screen().getByRole("region", { name: "Pixels" });
    await click(
      within(within(subject).getByRole("radiogroup", { name: "Nível de Registrar pixel" })).getByRole("radio", {
        name: "Muda",
      }),
    );
    expect(ref.state.levels.pixel_track).toBe("write");
    expect(ref.state.decided.has("pixel_track")).toBe(true);
    expect(row("pixel_track")?.querySelector(".tr-new")).toBeNull();
    expect(screen().getByRole("button", { name: /^Pixels/ }).textContent).not.toContain("nova");
    await click(screen().getByRole("button", { name: /^Campanhas/ }));
    const campaigns = screen().getByRole("region", { name: "Campanhas" });
    const budget = within(campaigns).getByRole("radiogroup", { name: "Nível de Alterar orçamento da campanha" });
    await click(within(budget).getByRole("radio", { name: "Consulta" }));
    expect(ref.state.levels.campaign_budget_update).toBe("read");
    expect(ref.state.decided.has("campaign_budget_update")).toBe(false);
    expect(ref.state.decided.has("pixel_track")).toBe(true);
  });

  test("subjects: strip and summary; four options, two for sensitive tools", async () => {
    await mount();
    const head = screen().getByRole("button", { name: /^Campanhas/ });
    expect(head.textContent).toContain("3 ferramentas · 1 consulta · 1 muda · 1 pede aprovação");
    expect(within(head).getByRole("img").getAttribute("aria-label")).toBe("1 consulta · 1 muda · 1 pede aprovação");
    expect(head.getAttribute("aria-expanded")).toBe("false");
    await click(head);
    const subject = screen().getByRole("region", { name: "Campanhas" });
    const budget = within(subject).getByRole("radiogroup", { name: "Nível de Alterar orçamento da campanha" });
    expect(
      within(budget)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Consulta", "Muda", "Aprovação", "Desligada"]);
    const del = within(subject).getByRole("radiogroup", { name: "Nível de Apagar campanha" });
    expect(
      within(del)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Aprovação", "Desligada"]);
    await click(within(budget).getByRole("radio", { name: "Desligada" }));
    expect(screen().getByRole("button", { name: /^Campanhas/ }).textContent).toContain("1 desligada");
    expect(row("campaign_budget_update")?.hasAttribute("data-off")).toBe(true);
  });

  test("one search across subjects: readable names, technical names (then shown), nothing found", async () => {
    await mount();
    const search = screen().getByRole("searchbox", { name: "Buscar ferramenta" });
    await type(search, "duplicar");
    expect(row("ad_copy")?.textContent).toContain("Duplicar anúncio");
    expect(row("ad_copy")?.textContent).not.toContain("ad_copy");
    expect(screen().getByRole("button", { name: /^Anúncios/ }).textContent).toContain("1 de 2 ferramentas");
    expect(row("campaign_list")).toBeNull();
    await type(search, "budget_update");
    expect(row("campaign_budget_update")?.textContent).toContain("campaign_budget_update");
    await type(search, "zzz");
    expect(document.body.textContent).toContain("Nada encontrado com “zzz”.");
  });
});
