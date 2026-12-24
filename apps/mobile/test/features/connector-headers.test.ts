import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { heldWhole } from "@agenteschat/client/lib/format";
import { MAX_REQUEST_HEADERS } from "@agenteschat/client/lib/request-headers";
import { headerNamesText, needsKeyText } from "../../src/features/connectors/logic";
import { translator } from "./fixtures";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src/features/connectors", file), "utf8");
const refusal = (code: string, params?: Record<string, unknown>) => new ApiError(400, code, "refused", params);

/** A header's name as the lines show it: whole, never broken at a hyphen. */
const key = heldWhole("X-API-Key");
const tenant = heldWhole("X-Tenant");

describe("request headers of a server by address", () => {
  test("the lines that name them say the names as a list, in each language", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(headerNamesText(pt, "connectors.sendsToo", ["X-API-Key"])).toBe(
      `Envia também: ${key}. Para mudar, use Reconectar.`,
    );
    expect(headerNamesText(en, "connectors.sendsToo", ["X-API-Key", "X-Tenant"])).toBe(
      `Also sends: ${key} and ${tenant}. To change that, use Reconnect.`,
    );
    // Reconectar: one saved name and several read right, kept or about to go.
    expect(headerNamesText(pt, "connectFlow.headers.saved", ["X-API-Key"])).toBe(
      `Salvo: ${key}. Continua, a menos que você digite novos.`,
    );
    expect(headerNamesText(pt, "connectFlow.headers.saved", ["X-API-Key", "X-Tenant"])).toBe(
      `Salvos: ${key} e ${tenant}. Continuam, a menos que você digite novos.`,
    );
    expect(headerNamesText(pt, "connectFlow.headers.dropping", ["X-API-Key"])).toBe(`${key} sai ao reconectar.`);
    expect(headerNamesText(pt, "connectFlow.headers.dropping", ["X-API-Key", "X-Tenant"])).toBe(
      `${key} e ${tenant} saem ao reconectar.`,
    );
    expect(headerNamesText(en, "connectFlow.headers.saved", ["X-API-Key"])).toBe(
      `Saved: ${key}. It stays unless you type new ones.`,
    );
    expect(headerNamesText(en, "connectFlow.headers.dropping", ["X-API-Key", "X-Tenant"])).toBe(
      `${key} and ${tenant} will be removed when you reconnect.`,
    );
    // `$` and `'` may be in a name: they are said as typed.
    expect(headerNamesText(pt, "connectors.sendsToo", ["X-$'-Key", "X-$&"])).toBe(
      `Envia também: ${heldWhole("X-$'-Key")} e ${heldWhole("X-$&")}. Para mudar, use Reconectar.`,
    );
  });

  test("the most a server takes, each name as long as a name gets: every one is said, and no slot is left", async () => {
    const names = Array.from({ length: MAX_REQUEST_HEADERS }, (_, i) => `X-${String(i).padEnd(62, "a")}`);
    for (const lng of ["pt-BR", "en"] as const) {
      const line = headerNamesText(await translator(lng), "connectors.sendsToo", names);
      expect(line).not.toContain("<names/>");
      for (const name of names) expect(line).toContain(heldWhole(name));
    }
  });

  test("headers sent alone and refused: the sheet says so, never 'this server asks for a key'", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(needsKeyText(pt, { status: "needs_key" }, "Acme", true)).toBe(
      "O servidor não aceitou esses cabeçalhos. Confira os valores, ou conecte com uma chave de API.",
    );
    expect(needsKeyText(en, { status: "needs_key" }, "Acme", true)).toBe(
      "The server didn't accept these headers. Check their values, or connect with an API key.",
    );
    expect(needsKeyText(pt, { status: "needs_key" }, "Acme")).toBe("Esse servidor pede uma chave.");
    // A server that only lets approved apps sign in says that, with or without headers.
    expect(needsKeyText(en, { status: "needs_key", reason: "not_approved" }, "Acme", true)).toBe(
      needsKeyText(en, { status: "needs_key", reason: "not_approved" }, "Acme"),
    );
  });

  test("a refused row reads in plain words with the way out, naming the header", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(errorText(pt, refusal("connector.header_twice", { header: "X-API-Key", index: 1 }), "pt-BR")).toBe(
      "X-API-Key está na lista duas vezes. Remova um deles.",
    );
    expect(errorText(en, refusal("connector.header_reserved", { header: "Host", index: 0 }), "en")).toBe(
      "Host is already sent with every request and can't be changed. Remove this header.",
    );
    expect(errorText(pt, refusal("connector.headers_too_many", { max: MAX_REQUEST_HEADERS }), "pt-BR")).toBe(
      "Um servidor aceita no máximo 10 cabeçalhos. Remova um para adicionar outro.",
    );
    expect(errorText(pt, refusal("connector.headers_with_sign_in"), "pt-BR")).toBe(
      "Este servidor pede login, e o login ainda não leva cabeçalhos. Remova os cabeçalhos para entrar, ou conecte com uma chave de API.",
    );
  });
});

describe("the screen that connects a server by address", () => {
  const sheet = src("ConnectForm.tsx");
  const form = src("RequestHeaders.tsx");

  test("closed until asked for, a value typed as a secret, and at the most rows no more are added, with why", () => {
    expect(form).toContain("accessibilityState={{ expanded: open }}");
    expect(sheet).toContain("useState(savedHeaders.length > 0 || problem !== null);");
    const value = form.slice(form.indexOf("value={row.value}"), form.indexOf("<IconButton"));
    expect(value).toContain("secureTextEntry");
    expect(value).toContain('autoComplete="off"');
    // A name longer than the server takes can't be typed: its refusal would name no way out.
    expect(form.slice(form.indexOf("value={row.name}"), form.indexOf("value={row.value}"))).toContain(
      "maxLength={MAX_HEADER_NAME}",
    );
    expect(form).toContain("const full = rows.length >= MAX_REQUEST_HEADERS;");
    expect(form).toContain("disabled={full}");
    expect(form).toMatch(/\{full \? \(\s*<Text variant="footnote" tone="muted">\s*\{tooMany\}/);
  });
});
