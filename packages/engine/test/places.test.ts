import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALE_CODES } from "@agenteschat/i18n/locale";
import { fileLink, localizePlaces, place, placeName, placesNote, setPlacesUrl } from "../src";

/**
 * The app's places in what agents read (`places.ts`): named as the person's app shows them, with a link that opens
 * them. No engine text spells one by hand: a name written in a sentence is English in every app and outlives the screen.
 */

const to = { orgId: "org-1", agentId: "agent-1" };
afterEach(() => setPlacesUrl(""));

test("a place reads in the person's language, with its full link", () => {
  setPlacesUrl("https://chat.example.com/");
  expect(localizePlaces(`Share it in ${place("vault")}.`, "pt-BR", to)).toBe(
    "Share it in [Configurações › Cofre](https://chat.example.com/org/org-1/settings/vault).",
  );
  expect(localizePlaces(`On your page, in ${place("agent_access")}.`, "pt-BR", to)).toBe(
    "On your page, in [Aplicativos](https://chat.example.com/org/org-1/agents/agent-1?tab=access).",
  );
  const other = "[Settings › Vault](/settings/other) and [docs](/settings/vault)";
  expect(localizePlaces(other, "pt-BR", to)).toBe(other);
});

test("departments are managed on Team's own view, which the link opens", () => {
  expect(localizePlaces(place("sectors"), "pt-BR", to)).toBe("[Equipe › Setores](/org/org-1/team?view=sectors)");
});

test("a place with no line of its own is named through the page that holds it", () => {
  expect(placeName("billing", "pt-BR")).toBe("Configurações › IA e uso › Plano e cobrança");
  expect(placeName("voice", "pt-BR")).toBe("Configurações › Workspace › Voz");
  // A personal workspace's page for it is About you, and its Devices has a line of its own anywhere.
  const personal = { ...to, personal: true };
  expect(localizePlaces(place("voice"), "pt-BR", personal)).toBe(
    "[Configurações › Sobre você › Voz](/org/org-1/settings/voice)",
  );
  expect(localizePlaces(place("devices"), "pt-BR", personal)).toBe(
    "[Configurações › Dispositivos](/org/org-1/settings/devices)",
  );
});

test("every language names the Vault's place from its own app", () => {
  for (const code of LOCALE_CODES) expect(placeName("vault", code)).toMatch(/^\S[^.]* › \S[^.]*$/);
  expect(placeName("vault", "pt-BR")).toBe("Configurações › Cofre");
});

test("a prompt's places come as one note, the Vault by its own name; a prompt with none gets nothing", () => {
  const note = placesNote(`The Vault holds logins. A server is connected under ${placeName("devices")}.`, "pt-BR", to);
  expect(note).toContain("- Settings › Vault: [Configurações › Cofre](/org/org-1/settings/vault)");
  // A self-hosted server lists Devices under Advanced, Cloud as a line of its own.
  expect(note).toContain(
    "- Settings › Devices: [Configurações › Avançado › Dispositivos](/org/org-1/settings/devices)",
  );
  setPlacesUrl("", true);
  expect(placesNote(`Under ${placeName("devices")}.`, "pt-BR", to)).toContain(
    "- Settings › Devices: [Configurações › Dispositivos](/org/org-1/settings/devices)",
  );
  expect(placesNote(`Under ${placeName("devices")}.`, "en", to)).toContain(
    "- [Settings › Devices](/org/org-1/settings/devices)",
  );
  expect(note).not.toContain("Connectors");
  expect(placesNote("Answer in one line.", "pt-BR", to)).toBeNull();
});

describe("no engine text spells a place by hand", () => {
  const SRC = join(import.meta.dir, "..", "src");
  /** `Settings › X`, `Settings, X`, `Settings > X`, in English or Portuguese, and the agent page's tab. */
  const BY_HAND =
    /(?<![\w.])(?:(?:Settings|Configurações)(?: ?[›>→] ?|, (?:under )?)(?=[A-ZÀ-Ý])|(?:Tools and access|Ferramentas e acesso))/g;
  /** Other products' settings: the iPhone's, Chrome's, Xcode's, OpenCode's. */
  const OTHERS = /^(?:General|Privacy|Developer|About Chrome|Apple Accounts)/;
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
    // An email is written whole in each language.
    (f) => f.endsWith(".ts") && !f.replaceAll("\\", "/").startsWith("email/words/"),
  );

  const spelled = (code: string) =>
    code
      .split("\n")
      .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
      .flatMap((line) =>
        [...line.replace(/\s\/\/ .*$/, "").matchAll(BY_HAND)].flatMap((m) =>
          OTHERS.test(line.slice(m.index + m[0].length)) ? [] : [line.slice(m.index, m.index + 60)],
        ),
      );

  test("the check sees one", () => {
    expect(spelled('  "Ask them to save it in Settings, Vault.",')).toHaveLength(1);
    expect(spelled("  `Connect one (Settings › Devices).`")).toHaveLength(1);
    expect(spelled('  "On the iPhone: Settings → General → Software Update."')).toHaveLength(0);
  });

  test("in the engine's sources", () => {
    const found = files.flatMap((f) => spelled(readFileSync(join(SRC, f), "utf8")).map((text) => `${f}: ${text}`));
    expect(found).toEqual([]);
  });
});

describe("a link given to a person opens a page the web app has", () => {
  const SRC = join(import.meta.dir, "..", "src");
  const tree = readFileSync(join(import.meta.dir, "../../../apps/web/src/routeTree.gen.ts"), "utf8");
  const routes = [...(/interface FileRoutesByTo \{([^}]*)\}/.exec(tree)?.[1] ?? "").matchAll(/'([^']+)'/g)].map(
    (m) => new RegExp(`^${(m[1] ?? "").replace(/\$\w+/g, "[^/]+")}$`),
  );
  const opens = (path: string) => routes.some((r) => r.test(path.replace(/[?#].*$/, "")));

  /** The app paths a source builds: after the workspace's address (`${base}`), the server's, or in `appPageLink`. */
  const pathsIn = (code: string) => [
    ...[...code.matchAll(/(?:\$\{base\}|appPageLink\([^,`"]+, ["`])(\/(?:\$\{[^{}`]*\}|[^`"$?])*)/g)].map(
      (m) => `/org/x${m[1]}`,
    ),
    ...[...code.matchAll(/(?:\$\{issuer\}|\.issuer\})(\/(?:\$\{[^{}`]*\}|[^`"$?])*)/g)].map((m) => m[1] ?? ""),
  ];
  const filled = (path: string) => path.replace(/\$\{[^{}]*\}/g, "x");

  test("the check sees one that doesn't", () => {
    expect(routes.length).toBeGreaterThan(40);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a source line the check reads, not a template literal
    expect(pathsIn("url: `${base}/tasks/${made.number}`").map(filled)).toEqual(["/org/x/tasks/x"]);
    expect(opens("/org/x/tasks/x")).toBe(false);
    expect(opens("/org/x/issues/x")).toBe(true);
  });

  test("in the tools outside assistants call, and wherever a page is linked", () => {
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => f.endsWith(".ts") && f !== "apps/urls.ts");
    const found = files.flatMap((f) => {
      const code = readFileSync(join(SRC, f), "utf8");
      const links = f.startsWith("apps/") ? code : (code.match(/appPageLink\([^)]*\)/g)?.join("\n") ?? "");
      return pathsIn(links).map((path) => ({ f, path: filled(path) }));
    });
    expect(found.length).toBeGreaterThan(15);
    expect(found.filter((l) => !opens(l.path))).toEqual([]);
    expect(opens(new URL(fileLink("x", "y")).pathname)).toBe(true);
  });
});
