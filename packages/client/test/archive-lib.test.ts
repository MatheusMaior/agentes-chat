import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { ArchiveImpact } from "../src/index";
import { ARCHIVE_NOBODY, archiveChoices, archiveGroupText, defaultTakeover, hasDependents } from "../src/lib/archive";

const pt = i18next.createInstance();
void pt.init({ lng: "pt-BR", resources, initAsync: false, interpolation: { escapeValue: false } });
const t: TFunction = pt.t.bind(pt);

const none: ArchiveImpact = {
  routines: { count: 0, names: [] },
  widgets: { count: 0, boards: [] },
  tasks: { count: 0, items: [] },
  channels: { count: 0, leads: [], answers: [] },
  approvals: { count: 0 },
  surfaces: [],
  successors: [],
  suggested: null,
};

describe("the archive dialog's words and choices, web and phone alike", () => {
  test("each group's line: a few names and how many more, only what may be read", () => {
    const text = archiveGroupText(t, {
      ...none,
      routines: { count: 17, names: ["Avaliações", "Resumo", "Relatório"] },
      widgets: { count: 9, boards: ["Vendas", "Operação"] },
      tasks: {
        count: 3,
        items: [
          { number: 41, title: "Revisar contrato" },
          { number: 52, title: "Fechar o mês" },
        ],
      },
      channels: { count: 4, leads: ["suporte"], answers: ["vendas"] },
      surfaces: [{ plugin: "telegram", account: "@loja_bot" }],
    });
    expect(text.routines).toBe("Avaliações, Resumo e mais 15");
    expect(text.widgets).toBe("Nos painéis Vendas e Operação");
    expect(text.tasks).toBe("#41 Revisar contrato, #52 Fechar o mês e mais 1");
    expect(text.channels).toBe("Conduz #suporte e atua em #vendas");
    expect(text.surfacesTitle).toBe("Telegram");
    expect(text.surfaces).toBe("@loja_bot para de responder");
    // Tasks limited to a conversation, private channels and boards: counted, never named.
    const hidden = archiveGroupText(t, {
      ...none,
      tasks: { count: 2, items: [] },
      channels: { count: 1, leads: [], answers: [] },
    });
    expect(hidden.tasks).toBeUndefined();
    expect(hidden.channels).toBeUndefined();
    expect(hidden.widgets).toBe("Nos painéis do workspace");
  });

  test("the suggested agent takes over by default; nobody when there is none to hand to", () => {
    const shown = [{ id: "a" }, { id: "b" }];
    expect(defaultTakeover({ ...none, successors: ["a", "b"], suggested: "b" }, shown)).toBe("b");
    expect(defaultTakeover({ ...none, successors: ["a"], suggested: null }, shown)).toBe(ARCHIVE_NOBODY);
    expect(defaultTakeover({ ...none, successors: [], suggested: "b" }, [])).toBe(ARCHIVE_NOBODY);
    // The team not loaded yet: its row reads "nobody", so nobody is what goes.
    expect(defaultTakeover({ ...none, successors: ["b"], suggested: "b" }, [])).toBe(ARCHIVE_NOBODY);
    const chosen = { routines: "a", tasks: ARCHIVE_NOBODY, channels: "b" } as const;
    expect(archiveChoices((g) => chosen[g])).toEqual({ routines: "a", tasks: null, channels: "b" });
    expect(hasDependents(none)).toBe(false);
    expect(hasDependents({ ...none, surfaces: [{ plugin: "whatsapp", account: null }] })).toBe(true);
  });
});
