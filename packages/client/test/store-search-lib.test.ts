import { describe, expect, test } from "bun:test";
import type { ConnectorDef } from "../src/api/types";
import {
  connectorWords,
  editDistance,
  markedParts,
  rankStore,
  type StoreSearchDoc,
  storeAliases,
} from "../src/lib/store-search";

/** A slice of the store as a person reading Portuguese sees it: name, category, what it does, what agents can do. */
const STORE: (StoreSearchDoc & { key: string })[] = [
  {
    key: "github",
    name: "GitHub",
    category: "Desenvolvimento",
    description: "Código, PRs, issues e Actions.",
    words: ["Ler código, issues e pull requests", "Repositories, pull requests, issues and Actions."],
  },
  { key: "gitlab", name: "GitLab", category: "Desenvolvimento", description: "Projetos, merge requests e pipelines." },
  {
    key: "linear",
    name: "Linear",
    category: "Produto",
    description: "Issues, projetos e ciclos.",
    words: ["Ler e criar issues"],
  },
  { key: "notion", name: "Notion", category: "Docs", description: "Páginas e bancos de dados." },
  {
    key: "google-docs",
    name: "Google Docs",
    category: "Docs",
    description: "Documentos, lidos e escritos como texto.",
  },
  { key: "google-sheets", name: "Google Sheets", category: "Docs", description: "Planilhas, linhas e células." },
  { key: "drive", name: "Google Drive", category: "Docs", description: "Arquivos e pastas." },
  { key: "slack", name: "Slack", category: "Automação", description: "Canais, mensagens e threads." },
  {
    key: "stripe",
    name: "Stripe",
    category: "Pagamentos",
    description: "Clientes, pagamentos, assinaturas e faturas.",
  },
  { key: "paypal", name: "PayPal", category: "Pagamentos", description: "Pedidos, faturas e transações." },
  {
    key: "mercadopago",
    name: "Mercado Pago",
    category: "Pagamentos",
    description: "Pagamentos e checagem da integração.",
  },
  {
    key: "hubspot",
    name: "HubSpot",
    category: "Vendas",
    description: "Contatos, empresas, negócios, notas e tarefas.",
  },
  { key: "plugin:x-api", name: "X (API oficial)", category: "Redes sociais", description: "Posta e lê no X." },
  {
    key: "database",
    name: "Banco de dados",
    category: "Desenvolvimento",
    description: "Um banco Postgres, só leitura.",
  },
  { key: "pinterest", name: "Pinterest", category: "Redes sociais", description: "Pins e quadros.", soon: true },
  { key: "zapier", name: "Zapier", category: "Automação", description: "As ações que você liberou no Zapier." },
].map((d) => ({ ...d, aliases: [d.key, ...storeAliases(d.key)] }));

const find = (query: string) => rankStore(STORE, query, (d) => d).map((h) => h.item.key);

describe("the store's search", () => {
  test("nothing typed finds nothing (the store shows its shelves instead)", () => {
    expect(find("")).toEqual([]);
    expect(find("   ")).toEqual([]);
  });

  test("a name first, then what starts with it, then what only says it", () => {
    expect(find("git")[0]).toBe("github");
    expect(find("git").slice(0, 2).sort()).toEqual(["github", "gitlab"]);
    expect(find("notion")).toEqual(["notion"]);
    expect(find("google")).toEqual(["google-docs", "google-sheets", "drive"]);
  });

  test("case and accents don't matter, either way", () => {
    expect(find("AUTOMACAO")).toEqual(["slack", "zapier"]);
    expect(find("código")[0]).toBe("github");
    expect(find("codigo")[0]).toBe("github");
  });

  test("words in any order, each found somewhere", () => {
    expect(find("sheets google")).toEqual(["google-sheets"]);
    expect(find("drive google")).toEqual(["drive"]);
  });

  test("a slip of the keys still finds the name", () => {
    expect(find("notoin")).toEqual(["notion"]);
    expect(find("gihtub")[0]).toBe("github");
    expect(find("slak")).toEqual(["slack"]);
    // Still being typed: on its way to "hubspot".
    expect(find("hubspt")).toEqual(["hubspot"]);
  });

  test("by what it does: its description, a plural or singular, what agents can do", () => {
    expect(find("planilha")).toEqual(["google-sheets"]);
    expect(find("faturas").sort()).toEqual(["paypal", "stripe"]);
    expect(find("pull request")).toEqual(["github"]);
  });

  test("by its category: every service of it, in the store's order", () => {
    expect(find("pagamentos")).toEqual(["stripe", "paypal", "mercadopago"]);
  });

  test("a name it goes by that no language translates", () => {
    expect(find("twitter")).toEqual(["plugin:x-api"]);
    expect(find("postgres")).toEqual(["database"]);
    expect(find("crm")).toEqual(["hubspot"]);
    expect(find("gh")[0]).toBe("github");
  });

  test("a name typed without its spaces, and joining words left out", () => {
    expect(find("mercadopago")).toEqual(["mercadopago"]);
    expect(find("banco de dados")[0]).toBe("database");
  });

  test("a long query needs most of its words, not every one", () => {
    expect(find("criar issue no github")[0]).toBe("github");
    expect(find("criar issue no github")).toContain("linear");
    // Two words: both, always.
    expect(find("notion zzzz")).toEqual([]);
  });

  test("coming soon goes after what opens, unless its name is what was typed", () => {
    expect(find("pinterest")).toEqual(["pinterest"]);
    expect(find("redes")).toEqual(["plugin:x-api", "pinterest"]);
    // A name holding what was typed doesn't put it before a service that opens.
    const shelf = [
      { name: "Mercado Pago", category: "Pagamentos", soon: true },
      { name: "Stripe", category: "Pagamentos" },
    ];
    const names = (query: string) => rankStore(shelf, query, (d) => d).map((hit) => hit.item.name);
    expect(names("pag")).toEqual(["Stripe", "Mercado Pago"]);
    expect(names("mercado pago")).toEqual(["Mercado Pago"]);
  });

  test("a name run together is found by either part, and 3 letters inside a word are not", () => {
    const shelf = [{ name: "AbacatePay" }, { name: "DigitalOcean" }, { name: "MotherDuck" }, { name: "Supabase" }];
    const names = (query: string) => rankStore(shelf, query, (d) => d).map((hit) => hit.item.name);
    expect(names("pay")).toEqual(["AbacatePay"]);
    expect(names("duck")).toEqual(["MotherDuck"]);
    expect(names("ocean")).toEqual(["DigitalOcean"]);
    expect(names("git")).toEqual([]);
    // From 4 letters, inside a word too.
    expect(names("base")).toEqual(["Supabase"]);
    const [pay] = rankStore(shelf, "pay", (d) => d);
    expect(markedParts("AbacatePay", pay?.marks ?? [])).toEqual([
      { text: "Abacate", mark: false },
      { text: "Pay", mark: true },
    ]);
  });

  test("one letter finds only names that start with it", () => {
    expect(find("n")).toEqual(["notion"]);
    expect(find("x")[0]).toBe("plugin:x-api");
  });

  test("marks: where the name holds what was typed", () => {
    const [sheets] = rankStore(STORE, "goo she", (d) => d);
    expect(sheets?.item.key).toBe("google-sheets");
    expect(markedParts(sheets?.item.name ?? "", sheets?.marks ?? [])).toEqual([
      { text: "Goo", mark: true },
      { text: "gle ", mark: false },
      { text: "She", mark: true },
      { text: "ets", mark: false },
    ]);
    // Accents in the name keep their place.
    const [mark] = rankStore([{ name: "Automação Ágil" }], "agil", (d) => d);
    expect(markedParts("Automação Ágil", mark?.marks ?? [])).toEqual([
      { text: "Automação ", mark: false },
      { text: "Ágil", mark: true },
    ]);
    // A slip finds the name but marks nothing.
    expect(rankStore(STORE, "notoin", (d) => d)[0]?.marks).toEqual([]);
  });

  test("words written without spaces between them are found inside a run", () => {
    const docs = [{ name: "Google スプレッドシート", description: "スプレッドシート、行、セル。" }];
    expect(rankStore(docs, "セル", (d) => d)).toHaveLength(1);
    expect(rankStore(docs, "シート", (d) => d)[0]?.marks).toEqual([[12, 15]]);
  });
});

describe("its pieces", () => {
  test("edit distance counts a swap as one and stops past the limit", () => {
    expect(editDistance("notion", "notoin", 2)).toBe(1);
    expect(editDistance("slak", "slack", 1)).toBe(1);
    expect(editDistance("abc", "xyz", 1)).toBe(2);
    expect(editDistance("short", "much longer", 2)).toBe(3);
  });

  test("a catalog service's own words: its label, description, scopes and its tools' nouns", () => {
    const def = {
      id: "github",
      label: "GitHub",
      description: "Repositories and pull requests.",
      scopes: [{ id: "pr.read", label: "Read pull requests", description: "", sensitive: false }],
      tools: [
        { name: "create_pull_request", scope: "pr.write", sensitive: false },
        { name: "listWorkflowRuns", scope: "actions.read", sensitive: false },
      ],
    } satisfies Pick<ConnectorDef, "id" | "label" | "description" | "scopes" | "tools">;
    expect(connectorWords(def)).toEqual([
      "GitHub",
      "Repositories and pull requests.",
      "Read pull requests",
      "pull request",
      "Workflow Runs",
    ]);
  });
});
