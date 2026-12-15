import { describe, expect, test } from "bun:test";
import { readNumber, simpleKpi, verifiedField } from "../src/dashboards/recipe-field";

const url = "https://loja.example.com/pro";
const web = { tool: "web_fetch", line: "Mensalidade Pro: R$ {value}", decimal: "," as const };
const page = (body: string) => ({ content: `Page: ${url}\n${body}`, data: { status: 200, url } });
const price = { kind: "text" as const, line: web.line, decimal: web.decimal };

describe("one repeatable field of a widget read", () => {
  test("only a plain KPI can be reproduced by one number", () => {
    expect(simpleKpi({ kind: "kpi", value: 1, suffix: "%" })).toBe(true);
    expect(simpleKpi({ kind: "kpi", value: 1, note: "Yesterday" })).toBe(false);
    expect(simpleKpi({ kind: "kpi", value: 1, spark: [0, 1] })).toBe(false);
    expect(simpleKpi({ kind: "kpi", value: 1, delta: { text: "+1", up: true } })).toBe(false);
    expect(simpleKpi({ kind: "text", items: ["Sales"] })).toBe(false);
  });

  test("the reported KPI must be that exact SQL cell, including a real zero", () => {
    const data = { rows: 1, cut: false, scalar: "0", column: "paid" };
    const prove = (changes = {}, value = 0) =>
      verifiedField("postgres", {}, { content: "", data: { ...data, ...changes } }, { tool: "pg_shop_query" }, value);
    expect(prove()).toEqual({ kind: "column", name: "paid" });
    expect(prove({}, 1)).toBeNull();
    for (const scalar of [null, "", true, false, "  ", "1.0 USD", "9007199254740992", Infinity])
      expect(prove({ scalar })).toBeNull();
    expect(prove({ rows: 2 })).toBeNull();
    expect(prove({ cut: true })).toBeNull();
    expect(
      readNumber(
        "postgres",
        {},
        { content: "", data: { ...data, column: "refunded" } },
        { kind: "column", name: "paid" },
      ),
    ).toBeNull();
  });

  test("MCP and web JSON follow named keys only, through complete valid results", () => {
    const field = { kind: "json" as const, path: ["sales", "paid"] };
    const content = '{"sales":{"paid":12.5,"other":10}}';
    const request = { tool: "shop_sales", path: field.path };
    expect(verifiedField("mcp", {}, { content }, request, 12.5)).toEqual(field);
    expect(verifiedField("mcp", {}, { content }, request, 10)).toBeNull();
    expect(readNumber("web", { url }, page(content), field)).toBe(12.5);
    expect(readNumber("mcp", {}, { content, isError: true }, field)).toBeNull();
    expect(readNumber("mcp", {}, { content, confidential: true }, field)).toBeNull();
    for (const bad of ["{}", "[]", content.slice(0, -1), '{"sales":{"paid":null}}', '{"sales":{"paid":"12%"}}']) {
      expect(readNumber("mcp", {}, { content: bad }, field)).toBeNull();
    }
    expect(readNumber("mcp", {}, { content: "[17]" }, { kind: "json", path: ["0"] })).toBeNull();
  });

  test("a page must still show the same currency and billing period exactly once", () => {
    const body = "New price\nMensalidade Pro: R$ 1.234,50\nDetails";
    expect(verifiedField("web", { url }, page(body), web, 1234.5)).toEqual(price);
    expect(verifiedField("web", { url }, page(body), web, 234.5)).toBeNull();
    expect(readNumber("web", { url }, page("Mensalidade Pro: R$ 0,00"), price)).toBe(0);
    for (const bad of [
      "Sign in",
      `${body}\nMensalidade Pro: R$ 65`,
      body.replace("Mensalidade", "Anuidade"),
      body.replace("R$", "US$"),
      body.replace("1.234,50", "1,234.50"),
      body.replace(",50", ",50/ano"),
      body.replace("1.234,50", ""),
    ]) {
      expect(readNumber("web", { url }, page(bad), price)).toBeNull();
    }
    for (const change of [{ status: 401 }, { url: `${url}/login` }, { partial: true }]) {
      expect(readNumber("web", { url }, { ...page(body), data: { ...page(body).data, ...change } }, price)).toBeNull();
    }
    expect(readNumber("web", { url, find: "Pro" }, page(body), price)).toBeNull();
    for (const [line, amount, partial] of [
      ["R$ 1{value}", "123", 23],
      ["R$ {value},50", "123,50", 123],
      ["R$ -{value}", "-30", 30],
    ] as const) {
      expect(verifiedField("web", { url }, page(`R$ ${amount}`), { ...web, line }, partial)).toBeNull();
    }
    expect(
      readNumber("web", { url }, page("Pro (monthly): USD 1,250.99 per month"), {
        kind: "text",
        decimal: ".",
        line: "Pro (monthly): USD {value} per month",
      }),
    ).toBe(1250.99);
  });
});
