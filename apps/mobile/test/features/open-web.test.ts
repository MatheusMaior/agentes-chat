import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

/** What hands an address to the browser, whole up to the bracket that closes it. */
const OPENERS =
  /\b(?:openPage|openLink|openBrowserAsync|openOwnPage|openURL)(\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))/g;
/** The names a file gives to something made of this server's address, a function with a body or anything else. */
const FUNCTION =
  /^([ \t]*)(?:export |default |async )*(?:function (\w+)|const (\w+)(?=.*=> \{$))(?=(.*\}$|[\s\S]*?^\1\}))/gm;
const VALUE = /\bconst (\w+) =[^;]*?\bserverUrl\(\)[^;]*;/g;
const oursIn = (source: string) => [
  ...[...source.matchAll(VALUE)].map((m) => m[1]),
  ...[...source.matchAll(FUNCTION)].filter((m) => /\bserverUrl\(\)/.test(m[4] ?? "")).map((m) => m[2] ?? m[3]),
];
/**
 * Whether a file hands a page of this server straight to the browser: its address written there, or built before, in
 * this file or by one of `elsewhere` that it takes from another.
 */
function handsOver(source: string, elsewhere: (string | undefined)[] = []) {
  const taken = [...source.matchAll(/^import \{([^}]*)\}/gm)].flatMap((m) => m[1]?.match(/\w+/g) ?? []);
  const ours = [...oursIn(source), ...elsewhere.filter((name) => name && taken.includes(name))];
  const ownAddress = new RegExp(`\\bserverUrl\\(\\)${ours.map((name) => `|(?<![.\\w])${name}\\b`).join("")}`);
  return [...source.matchAll(OPENERS)].some((m) => ownAddress.test(m[1] ?? ""));
}

/** The pages the browser does get, each for what the app's own screen doesn't do. */
const ON_THE_WEB: Record<string, string> = {
  "src/features/links/open-web.ts": "the way itself: what has no screen here",
  "app/(app)/(main,sheet)/link.tsx": "a link the app was opened with and has no screen for",
  "src/features/me/AccountPage.tsx": "changing the email without the code sent to the old one",
  "src/features/settings/AppsScreen.tsx": "the steps to connect an app and the token shown once",
  "src/features/settings/IntegrationsScreen.tsx": "adding an app and editing it: the screen here lists them",
  "src/features/vault/VaultScreen.tsx": "importing the keys a computer holds, done from that computer",
};

test("a page of this workspace opens through what knows the app's screens (`openWebPath`), never straight in the browser", () => {
  const files = ["app", "src"].flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => join(dir, name)),
  );
  expect(files.length).toBeGreaterThan(500);
  const sources = files.map((file) => ({ file, source: readFileSync(join(ROOT, file), "utf8") }));
  const elsewhere = sources.flatMap(({ source }) => oursIn(source));
  const straight = sources.filter(({ source }) => handsOver(source, elsewhere)).map(({ file }) => file);
  expect(straight.sort()).toEqual(Object.keys(ON_THE_WEB).sort());
});

test.each([
  ["written there", `openPage(\`\${serverUrl()}/org/1/settings\`)`, true],
  ["built by a helper", 'onPress={() => openPage(settingsUrl(serverUrl(), orgId, "vault"))}', true],
  ["built before", "const at = settingsUrl(serverUrl(), orgId);\nvoid WebBrowser.openBrowserAsync(at);", true],
  ["built from a kept address", `const server = serverUrl();\nLinking.openURL(\`\${server}/plans\`);`, true],
  [
    "built by a function of the file",
    `function ours(path: string) {\n  return \`\${serverUrl()}\${path}\`;\n}\nopenPage(ours("/plans"));`,
    true,
  ],
  [
    "built by one inside a component",
    `function Page() {\n  const ours = () => {\n    const at = '/a';\n    return \`\${serverUrl()}\${at}\`;\n  };\n  openPage(ours());\n}`,
    true,
  ],
  ["built by another file", "import { oursAt } from '@/lib/ours';\nopenPage(oursAt('/plans'));", true],
  [
    "of another site, beside a function of ours",
    "function ours() {\n  return serverUrl();\n}\nfunction help() {\n  return HELP;\n}\nopenPage(help());",
    false,
  ],
  ["of another site", "const server = serverUrl();\nopenPage(page.server); openPage(helpUrl(i18n.language));", false],
])("an address %s is told apart", (_, source, ours) => {
  expect(handsOver(source, ["oursAt"])).toBe(ours);
});
