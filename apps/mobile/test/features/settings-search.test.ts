import { describe, expect, test } from "bun:test";
import type { OrgSummary } from "@agenteschat/client";
import { resources } from "@agenteschat/i18n";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { findSettings, prepareSettings, settingsIndex } from "../../src/features/settings/settings-search";
import { withMobileKeys } from "../../src/i18n/merge";

const ALL = ["read", "invite_people", "view_audit", "view_usage", "manage_agents", "configure", "create_agents"];
const org = (
  permissions: string[],
  more: Partial<Pick<OrgSummary, "mode" | "start" | "showActivity" | "chatPrefs" | "agentStyle">> = {},
) => ({ id: "o", name: "Acme", role: "owner" as const, permissions, ...more }) as unknown as OrgSummary;
const merged = withMobileKeys(resources, { "pt-BR": featureKeysPtBR, en: featureKeysEn });
/** The phone's words for a key, in a language, as `t` reads them (nested objects by its dots). */
const words = (lng: "pt-BR" | "en") => (key: string) => {
  const found = key
    .split(".")
    .reduce<unknown>(
      (at, k) => (at && typeof at === "object" ? (at as Record<string, unknown>)[k] : undefined),
      merged[lng]?.translation,
    );
  return typeof found === "string" ? found : key;
};
const t = words("pt-BR");

describe("settings found by name (Você's magnifier, the Buscar tab)", () => {
  test("IA e uso opens on the accounts; the AI charts on how much was used, also in a personal workspace", () => {
    for (const mode of ["team", "personal"] as const) {
      const entries = settingsIndex({ org: org(["read"], { mode }), others: 0 });
      for (const [locale, q] of [
        ["pt-BR", "graficos de uso de IA"],
        ["en", "AI usage charts"],
      ] as const) {
        expect(findSettings(q, prepareSettings(entries, words(locale)))[0]?.entry.href).toBe("/usage");
      }
      const found = (q: string) => findSettings(q, prepareSettings(entries, t))[0];
      expect([found("IA e uso")?.name, found("IA e uso")?.entry.href]).toEqual(["IA e uso", "/ai-accounts"]);
      expect(found("contas de IA")?.entry.href).toBe("/ai-accounts");
      expect(found("consumo")).toMatchObject({ name: "Consumo", entry: { href: "/usage" } });
    }
  });

  test("every name, place and word it reads exists in both languages", () => {
    const everything = (["team", "personal"] as const).flatMap((mode) =>
      settingsIndex({
        org: org([...ALL, "manage_roles"], {
          mode,
          start: "home",
          showActivity: true,
          chatPrefs: {},
          agentStyle: "simple",
          agentMail: { domain: "agents.example.com", suffix: null, newAgents: true, ownDomain: false },
        } as never),
        appIcon: true,
        about: true,
      }),
    );
    expect(everything.filter((e) => e.id === "email")).toHaveLength(2);
    for (const lng of ["pt-BR", "en"] as const) {
      const say = words(lng);
      const keys = everything.flatMap((e) => [e.label, ...e.path, ...(e.words ? [e.words] : [])]);
      expect(keys.filter((k) => say(k) === k)).toEqual([]);
    }
  });

  test("only what this person has here: the workspace's as its settings list them, Você's rows as Você shows them", () => {
    const ids = (permissions: string[], more = {}) => settingsIndex({ org: org(permissions, more) }).map((e) => e.id);
    // A member who may not configure: no Geral, no Cargos, no audit; what everyone opens is there.
    const member = ids(["read"]);
    expect(member).not.toContain("general");
    expect(member).not.toContain("roles");
    expect(member).not.toContain("audit");
    expect(member).toEqual(
      expect.arrayContaining(["usage", "connectors", "vault", "aiAccounts", "aiUsage", "language", "account"]),
    );
    // Rows this phone or server doesn't offer.
    expect(member).toContain("start");
    expect(member).not.toContain("appIcon");
    expect(member).not.toContain("about");
    // An admin's include the workspace itself.
    expect(ids([...ALL, "manage_roles"])).toEqual(expect.arrayContaining(["general", "roles", "audit", "members"]));
  });

  test("each says where it lives: Você's under Você, a team's under Configurações and its group", () => {
    const index = settingsIndex({ org: org([...ALL, "manage_roles"]) });
    const where = (id: string) =>
      index
        .find((e) => e.id === id)
        ?.path.map(t)
        .join(" › ");
    expect(where("notifications")).toBe("Você › Preferências");
    expect(where("deleteAccount")).toBe("Você › Conta");
    expect(where("vault")).toBe("Configurações");
    expect(where("roles")).toBe("Configurações › Pessoas");
    expect(where("aiAccounts")).toBe("Configurações › IA e uso");
    // Who approves for me: Advanced's first row, as the web's list, no longer a preference of Você.
    expect(where("approvals")).toBe("Configurações › Avançado");
    // A personal workspace (ADR 0159 §3): its short list under Configurações, the rest under Avançado.
    const personal = settingsIndex({ org: org([...ALL, "manage_roles"], { mode: "personal" }), others: 0 });
    expect(personal.find((e) => e.id === "usage")?.path.map(t)).toEqual(["Configurações"]);
    expect(personal.find((e) => e.id === "audit")?.path.map(t)).toEqual(["Configurações", "Avançado"]);
    expect(personal.find((e) => e.id === "approvals")?.path.map(t)).toEqual(["Configurações", "Avançado"]);
  });

  test("a name that starts with the words comes first, then a word inside it, then the other words, then the place", () => {
    const index = prepareSettings(settingsIndex({ org: org([...ALL, "manage_roles"]) }), t);
    const names = (q: string) => findSettings(q, index).map((f) => f.name);
    // "conta": Conta and Contas de IA by their names before anything that only says it elsewhere.
    expect(names("conta").slice(0, 2)).toEqual(["Conta", "Contas de IA"]);
    expect(names("conta")).toContain("Apagar conta");
    // Accents and case aside, and every word must be somewhere.
    expect(names("NOTIFICACOES")).toEqual(["Notificações"]);
    // The theme is a row of Aparência now: found by its own name.
    expect(names("tema escuro")).toEqual(["Tema"]);
    for (const q of ["senhas", "senha", "login", "chave", "cofre", "vault", "password"])
      expect(names(q)).toContain("Cofre");
    expect(names("senhas")[0]).toBe("Cofre");
    expect(names("")).toEqual([]);
    expect(names("zzz")).toEqual([]);
    // Sons and the theme change in their menu: no screen to push.
    const look = findSettings("tema", index)[0]?.entry;
    expect(look?.pick).toBe("appearance");
    expect(look?.href).toBeUndefined();
  });

  test("typing reuses translations, but a new language or a loss of access replaces the index", () => {
    const admin = settingsIndex({ org: org([...ALL, "manage_roles"]) });
    const keys: string[] = [];
    const portuguese = prepareSettings(admin, (key) => {
      keys.push(key);
      return t(key);
    });
    const lookups = new Set(keys).size;
    for (const word of ["n", "no", "notificacoes", "   "]) findSettings(word, portuguese);
    expect(keys).toHaveLength(lookups);
    expect(findSettings("notificacoes", portuguese)[0]?.name).toBe("Notificações");
    const label = admin.find((entry) => entry.id === "roles")?.label;
    const english = (key: string) => (key === label ? "Roles" : "");
    expect(findSettings("roles", prepareSettings(admin, english))[0]?.entry.id).toBe("roles");
    expect(findSettings("roles", prepareSettings(settingsIndex({ org: org(["read"]) }), english))).toEqual([]);
  });
});
