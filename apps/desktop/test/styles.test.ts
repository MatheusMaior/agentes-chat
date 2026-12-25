import { describe, expect, test } from "bun:test";
import { LOGO_PLATES } from "@agenteschat/ui/org-logo";

/** The first run's own CSS (ADR 0265: `layer/first-run/`), and the app's shared one. */
const firstRunCss = () => Bun.file(new URL("../src/layer/first-run/first-run.css", import.meta.url).pathname).text();
const ruleIn = (css: string) => (selector: string) => css.split(`\n${selector} {`)[1]?.split("}")[0];

describe("The first run's frame (ADR 0265 §3)", () => {
  test("a step taller than the window scrolls from its top, so its buttons are always within reach", async () => {
    const rule = ruleIn(await firstRunCss());
    const stage = rule(".dk-first__stage") ?? "";
    expect(stage).toMatch(/overflow(-y)?: (auto|scroll);/);
    // Centred by its own margins: a stage that centres its content cuts a tall card's top off, where no scroll reaches.
    expect(stage).not.toMatch(/(justify|align|place)-content: center;/);
    expect(rule(".dk-first__card")).toMatch(/margin(-block)?: auto/);
  });
});

test("an organization's logo shows whole, on the web's plate: only where the surface would hide its ink", async () => {
  const css = await Bun.file(new URL("../src/styles.css", import.meta.url).pathname).text();
  const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split("}")[0] ?? "";
  expect(rule(".dk-org--logo")).toContain("object-fit: contain;");
  expect(rule(".dk-org--logo")).toContain("background: none;");
  expect(rule('.dk-org--logo[data-ink="light"]')).toContain(`background: ${LOGO_PLATES.lightInk};`);
  expect(rule('[data-theme="dark"] .dk-org--logo')).toContain(`background: ${LOGO_PLATES.darkInk};`);
  expect(rule('[data-theme="dark"] .dk-org--logo[data-ink="light"]')).toContain("background: none;");
});

test("a command in a line wraps: it is never cut, nor past its row's edge", async () => {
  const css = await Bun.file(new URL("../src/styles.css", import.meta.url).pathname).text();
  expect(css.match(/\.dk-code-inline \{[^}]*overflow-wrap: anywhere;/)).toBeTruthy();
  for (const [rule] of css.matchAll(/\.dk-code-inline \{[^}]*\}/g)) expect(rule).not.toMatch(/nowrap|ellipsis/);
});

describe("This Mac is the kit's dialog (DK-02, DK-09)", () => {
  const src = (path: string) => Bun.file(new URL(`../src/${path}`, import.meta.url).pathname).text();
  const thisMac = [
    "Access",
    "Accounts",
    "Activity",
    "Advanced",
    "AlwaysOn",
    "AppSettings",
    "fixes",
    "Folders",
    "Overview",
    "Server",
    "Servers",
    "Settings",
    "SettingsSearch",
    "ThisMac",
    "Tools",
    "Updates",
  ];

  test("its sections use the kit's Section and SettingRow, never the desktop's own rows, cards or captions", async () => {
    for (const name of thisMac) {
      const tsx = await src(`layer/settings/${name}.tsx`);
      expect({ name, own: tsx.match(/\b(PrefRow|CardTitle|PrefHead)\b|dk-crow|dk-card\b/g) ?? [] }).toEqual({
        name,
        own: [],
      });
    }
  });

  test("its sheet sets no spacing in raw px: every gap, padding and margin is a token", async () => {
    const css = (await src("layer/settings/settings.css")).replace(/\/\*[\s\S]*?\*\//g, "");
    const raw = [...css.matchAll(/(?:padding|margin|gap)[a-z-]*\s*:\s*[^;]*\d+px/g)].map((m) => m[0]);
    expect(raw).toEqual([]);
  });
});
