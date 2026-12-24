import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { approvalDetail, approvalPlace, whereOnCard } from "@agenteschat/client/lib/approval-review";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import type { AskKind } from "../../src/features/chat/ask-store";
import { askReasonLines, askTitleOf, askWaitingLine } from "../../src/features/chat/logic";
import { hasOwnMark } from "../../src/features/connectors/logic";
import { APPROVAL_STATES, PREVIEW_APPROVALS } from "../../src/features/preview/approval-states";
import { translator } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");
/** A function's source, up to the next declaration at the file's top level. */
const fn = (source: string, name: string) => {
  const start = source.indexOf(`function ${name}(`);
  expect({ name, found: start >= 0 }).toEqual({ name, found: true });
  const ends = ["\nfunction ", "\nexport ", "\nconst "].map((next) => source.indexOf(next, start + 1));
  return source.slice(start, Math.min(...ends.filter((at) => at > 0)));
};

describe("the approval card in a conversation", () => {
  test("the reason stays whole before deciding in the conversation and the dock, even with a details sheet", () => {
    for (const inRow of [true, false]) {
      expect(askReasonLines("approval", false, inRow, true)).toBeUndefined();
      expect(askReasonLines("approval", false, inRow, false)).toBeUndefined();
      expect(askReasonLines("approval", true, inRow, true)).toBe(inRow ? 3 : 1);
      expect(askReasonLines("secret", false, inRow, true)).toBe(inRow ? 3 : 1);
    }
  });

  test("what titles a request: what it asks for, else the agent's words when they ask, else its kind's words", () => {
    const card = (kind: AskKind, heading: boolean, lead: string, headless = false) =>
      askTitleOf({ kind, heading, lead, headless });
    // An action, a secret's label: what it asks for, whatever the agent said.
    expect(card("approval", true, "Pra liberar o deploy")).toBe("heading");
    expect(card("secret", true, "")).toBe("heading");
    // A question, the browser it needs you in, with no heading: the agent's words are what it asks.
    for (const kind of ["question", "location", "browser", "desktop", "code", "approval", "secret"] as const)
      expect([kind, card(kind, false, "Qual o nome do cliente?")]).toEqual([kind, "lead"]);
    // A card that offers a change: its kind titles it, the agent's words go under it.
    for (const kind of ["proposal", "agent", "team", "firstTask"] as const)
      expect([kind, card(kind, false, "Posso criar um agente de vendas?")]).toEqual([kind, "kind"]);
    // No words to title it: the kind's, or nothing when what it holds already says what happened.
    expect(card("question", false, "")).toBe("kind");
    expect(card("team", false, "Convites enviados", true)).toBeNull();
  });

  test("no phone card shows the values a request runs with: a connector's line says where it acts, in words", async () => {
    const pt = await translator("pt-BR");
    // Every connector's request the preview draws: its line is the card's own where, never a list of its values.
    const github = { kind: "connector" as const, name: "GitHub", logo: true };
    const connectors = PREVIEW_APPROVALS.filter((a) => a.connector);
    expect(connectors.length).toBeGreaterThanOrEqual(4);
    for (const a of connectors) {
      const title = approvalTitle(pt, a);
      const line = approvalDetail(a, { title, service: "GitHub" });
      const { card } = whereOnCard(approvalPlace(a), title, github);
      expect([a.id, card]).toEqual([a.id, line]);
      expect([a.id, /: |=/.test(line)]).toEqual([a.id, false]);
    }
    expect(
      approvalDetail({ tool: "request_permission", params: { permission: "browser:use" }, detail: "" }, { t: pt }),
    ).toBe("O acesso fica ativo até ser revogado.");
    const access = APPROVAL_STATES.find((s) => s.name === "10-connector-access")?.approval;
    if (!access) throw new Error("Missing connector access preview");
    expect(approvalTitle(pt, access)).toContain("GitHub");
    expect(approvalDetail(access, { t: pt })).toBe(
      "O acesso inclui todas as ferramentas deste conector e vale até ser revogado. As regras de aprovação continuam valendo.",
    );
    // The Drive permission notice also appears in the conversation. It names the public audience and duration
    // without exposing the identifiers or approval snapshot that the server needs to run the request.
    const permission = approvalDetail(
      {
        tool: "request_public_link",
        detail: "internal description",
        params: {
          file_id: "private-id",
          minutes: 90,
          snapshot: { title: "Reel.mp4", count: 1, digest: "private-hash" },
        },
      },
      { t: pt },
    );
    expect(permission).toContain("Reel.mp4");
    expect(permission).toContain("sem login");
    expect(permission).toContain("90 min");
    expect(permission).not.toMatch(/private-|internal description/);
    for (const [snapshot, duration] of [
      [{ title: "Reel.mp4" }, "60 min"], // already pending under the old default
      [{ name: "Reel.mp4", minutes: 1440 }, "24 horas"],
      [{ name: "Reel.mp4", minutes: "never" }, "Sem expiração"],
    ] as const) {
      const line = approvalDetail(
        {
          tool: "request_public_link",
          detail: "internal description",
          params: { snapshot: { ...snapshot, count: 1, digest: "private-hash", replaces: true } },
        },
        { t: pt },
      );
      expect(line).toContain(duration);
      expect(line).toContain("sem login");
      expect(line).toContain("substitui");
      expect(line).not.toMatch(/private-|internal description/);
    }
    const root = join(import.meta.dir, "../../src");
    const sources = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
    const read = (f: string) => readFileSync(join(root, f), "utf8");
    for (const f of sources) expect([f, read(f).includes("approvalSummary")]).toEqual([f, false]);
    expect(sources.filter((f) => read(f).includes("approvalDetail(")).sort()).toEqual([
      "features/ai/OfferApprovals.tsx",
      "features/approvals/RequestScreens.tsx",
      "features/approvals/parts.tsx",
      "features/task-manager/TaskScreen.tsx",
    ]);
    const ask = fn(src("task-manager/TaskScreen.tsx"), "AskOk");
    expect(ask).toContain("const where = useApprovalWhere(a, title);");
    expect(ask).toContain("const detail = a.connector ? null : approvalDetail(a, { t });");
    expect(ask).toContain("mark={where.marked ? <ApprovalMark approval={a} size={WHERE_MARK} bare /> : null}");
    expect(ask.indexOf("<WhereLine")).toBeLessThan(ask.indexOf("{detail}"));
    const details = src("approvals/RequestScreens.tsx");
    expect(details).toContain("const detail = !a.connector && !a.email && !command ? approvalDetail(a, { t }) : null;");
    expect(details).toContain("const facts = approvalTable({ ...a, params }, Number.POSITIVE_INFINITY, nameOf, true);");
  });

  test("only other approvers need a waiting line, with all names and only while the request waits", () => {
    const names = "esperando Rui, João e a equipe de engenharia";
    expect(askWaitingLine(names, false)).toBe("Esperando Rui, João e a equipe de engenharia");
    expect(askWaitingLine(names, true)).toBeNull();
    expect(askWaitingLine("you", false)).toBeNull();
    expect(askWaitingLine(null, false)).toBeNull();
  });

  test("no tile and no plate: a connector's mark at the text's size, the app's own tools and a mailbox bare", () => {
    const asks = src("chat/asks.tsx");
    const card = fn(asks, "AskCard");
    for (const gone of ["plate", "heading.tile", '<Text variant="callout"'])
      expect([gone, card.includes(gone)]).toEqual([gone, false]);
    expect(card).toContain('<Text variant="cardTitle">{heading.title}</Text>');
    expect(asks).toContain("export const WHERE_MARK = 14;");
    // No message on a plate inside a request of a card of several: the request's screen shows it whole.
    const item = fn(src("chat/cards.tsx"), "ApprovalGroupItem");
    for (const gone of ["ApprovalLetter", "sunken", "borderRadius"])
      expect([gone, item.includes(gone)]).toEqual([gone, false]);
    // Where: only a connector's, only what the title doesn't say, its own name after its mark; the app's own tools and
    // a mailbox, nothing.
    const github = { kind: "connector" as const, name: "GitHub", logo: true };
    const own = { kind: "builtin" as const, name: "agentes.chat tool" };
    const mail = { kind: "mail" as const, name: "ana@acme.com" };
    expect(whereOnCard("acme/loja", "Atualizar a descrição do PR #128", github)).toEqual({
      card: "acme/loja",
      marked: true,
    });
    expect(whereOnCard("acme/app", "Rodar deploy em acme/app", github)).toEqual({ card: "GitHub", marked: true });
    expect(whereOnCard(null, "Rodar código python", own)).toEqual({ card: null, marked: false });
    expect(whereOnCard("#geral", "Postar em #geral", own)).toEqual({ card: null, marked: false });
    expect(whereOnCard("vendas.csv", "Rodar o script", own)).toEqual({ card: null, marked: false });
    expect(whereOnCard(null, "Responder a ana@acme.com", mail)).toEqual({ card: null, marked: false });
    // The request's screen keeps the mailbox it goes from.
    const where = fn(src("approvals/parts.tsx"), "useApprovalWhere");
    expect(where).toContain("return { card: null, marked: false, target: from };");
  });

  test("a service with no mark of its own goes by its name, never by a letter on a colored tile", () => {
    // A server with no icon, or the catalog still loading: its name in the words, once, and no mark.
    const acme = { kind: "connector" as const, name: "Acme", logo: false };
    expect(whereOnCard("projeto-x", "Sincronizar a base", acme)).toEqual({ card: "projeto-x · Acme", marked: false });
    expect(whereOnCard(null, "Sincronizar a base", acme)).toEqual({ card: "Acme", marked: false });
    // What has a mark: the catalog's one-color icon, its maker's own, a server's uploaded icon.
    expect(hasOwnMark({ iconUrl: "/connectors/acme.svg" })).toBe(true);
    expect(hasOwnMark({ iconUrl: "/brands/acme.svg" })).toBe(true);
    const uploaded =
      "/api/app/connector-icons/0f8fad5b-d9cb-469f-a165-70867728950e/7c9e6679-7425-40de-944b-e07fc1f90ae7/0123456789abcdef.png";
    expect(hasOwnMark(null, uploaded)).toBe(true);
    for (const none of [null, { iconUrl: null }, { iconUrl: "https://example.com/x.svg" }])
      expect([none, hasOwnMark(none)]).toEqual([none, false]);
    // The source says it, and the card and each request of a card of several draw a mark only then.
    expect(src("approvals/parts.tsx")).toContain("logo: hasOwnMark(def, custom?.image) };");
  });
});
