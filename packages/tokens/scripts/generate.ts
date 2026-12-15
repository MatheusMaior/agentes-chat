/**
 * Writes `src/generated.ts` from the design system's one source, `packages/ui/src/styles/tokens.css`. Run
 * `bun run tokens` in `packages/tokens` after changing it; a test fails while the file is stale.
 */

const SOURCE = new URL("../../ui/src/styles/tokens.css", import.meta.url).pathname;
const OUT = new URL("../src/generated.ts", import.meta.url).pathname;

type Vars = Map<string, string>;

/** The custom properties of each rule, in order. */
function blocks(css: string): { selector: string; vars: Vars }[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({
    selector: (m[1] ?? "").trim(),
    vars: new Map(
      [...(m[2] ?? "").matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((d): [string, string] => [
        d[1] ?? "",
        (d[2] ?? "").trim(),
      ]),
    ),
  }));
}

const SHADOWS = ["e1", "e2", "e3", "top"];
/** Composite state values with no equivalent outside CSS (the chosen state, the sidebar's plates, a key's lift). */
const CSS_ONLY = [
  "chosen-bg",
  "chosen-press",
  "chosen-shadow",
  "chosen-lift",
  "side-hover",
  "side-chosen",
  "msg-key-lift",
];
/** CSS names whose TypeScript name differs: the drawer's curve is the phone's sheet curve. */
const RENAMED: Record<string, string> = { drawer: "ios" };

const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const str = (value: string) => JSON.stringify(value);
const num = (value: string) => {
  const n = Number.parseFloat(value);
  if (Number.isNaN(n)) throw new Error(`tokens.css: not a number "${value}"`);
  return n;
};

/** `var(--x)` replaced by x's value from the first scope that declares it, until none is left (or none resolves). */
function resolve(value: string, ...scopes: Vars[]): string {
  let out = value;
  for (let i = 0; i < 8 && out.includes("var(--"); i++)
    out = out.replace(/var\(--([\w-]+)\)/g, (whole, n: string) => scopes.find((s) => s.has(n))?.get(n) ?? whole);
  return out;
}

/** A theme's colors: its own variables, plus the shared aliases (`--surface: var(--bg)`) resolved in it. */
function colors(theme: Vars, shared: Vars): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, value] of theme)
    if (!SHADOWS.includes(name) && !CSS_ONLY.includes(name))
      out.push([camel(name), str(resolve(value, theme, shared))]);
  for (const [name, value] of shared) {
    const ref = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
    if (ref && theme.has(ref) && !SHADOWS.includes(ref) && !CSS_ONLY.includes(name))
      out.push([camel(name), str(resolve(theme.get(ref) ?? "", theme, shared))]);
  }
  return out;
}

/** `0 1px 2px -1px rgba(…), inset 0 1px 0 #fff` → one object literal per layer. */
function shadow(value: string, theme: Vars, shared: Vars): string[] {
  const resolved = resolve(value, theme, shared);
  const layers: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of resolved) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      layers.push(current.trim());
      current = "";
    } else current += ch;
  }
  layers.push(current.trim());
  return layers.map((layer) => {
    const inset = layer.startsWith("inset ");
    const m = /^(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+(?:(-?[\d.]+)(?:px)?\s+)?(.+)$/.exec(
      inset ? layer.slice(6) : layer,
    );
    if (!m) throw new Error(`tokens.css: unreadable shadow layer "${layer}"`);
    const [x, y, blur, spread = "0", color = ""] = m.slice(1);
    return `{ x: ${num(x ?? "")}, y: ${num(y ?? "")}, blur: ${num(blur ?? "")}, spread: ${num(spread)}, color: ${str(color)}${inset ? ", inset: true" : ""} }`;
  });
}

/** The shared variables named `<prefix>-<key>`, keyed by `<key>`, with `var()` resolved. */
const group = (shared: Vars, prefix: string) =>
  [...shared]
    .filter(([name]) => name.startsWith(`${prefix}-`))
    .map(([name, value]) => [name.slice(prefix.length + 1), resolve(value, shared)] as const);

const key = (k: string) => (/^[a-z_$][\w$]*$/i.test(k) || /^\d+$/.test(k) ? k : str(k));
const object = (entries: (readonly [string, string])[], indent = "  ") =>
  `{\n${entries.map(([k, v]) => `${indent}${key(k)}: ${v},`).join("\n")}\n${indent.slice(2)}}`;

/**
 * Only the numbered steps: the phone takes this object as its whole spacing scale (`apps/mobile/src/ui/rhythm.ts`), so
 * web-only in-between steps (`--space-half`, `--space-1h`) would otherwise become phone spacings unasked.
 */
const phoneSpace = (shared: Vars) => group(shared, "space").filter(([k]) => /^\d+$/.test(k));

export function generate(css: string): string {
  const all = blocks(css);
  const find = (match: (selector: string) => boolean) => {
    const found = all.find((b) => match(b.selector));
    if (!found) throw new Error("tokens.css: block not found");
    return found.vars;
  };
  const themes = {
    light: find((s) => s.includes('[data-theme="light"]')),
    dark: find((s) => s.includes('[data-theme="dark"]')),
  };
  const shared = find((s) => s.includes("[data-theme]") && !s.includes("="));

  const shadows = Object.entries(themes).map(([name, vars]) => {
    const layers = SHADOWS.map((s) => {
      const list = shadow(vars.get(s) ?? "", vars, shared);
      return list.length === 1
        ? `    ${s}: [${list[0]}],`
        : `    ${s}: [\n${list.map((l) => `      ${l},`).join("\n")}\n    ],`;
    });
    return `  ${name}: {\n${layers.join("\n")}\n  },`;
  });

  const agent = (shared.get("radius-agent") ?? "").split(/\s+/).map((p) => num(p) / 100);
  const radius = group(shared, "radius").filter(([k]) => k !== "agent");
  const curves = [...shared].flatMap(([name, value]) => {
    const m = /^cubic-bezier\(([^)]*)\)$/.exec(value);
    return m
      ? [
          [
            RENAMED[name] ?? name,
            `[${(m[1] ?? "")
              .split(",")
              .map((n) => num(n))
              .join(", ")}]`,
          ] as const,
        ]
      : [];
  });
  const firstFamily = (stack: string) => (stack.split(",")[0] ?? "").trim().replace(/^"|"$/g, "");

  return `// Generated by scripts/generate.ts from packages/ui/src/styles/tokens.css. Do not edit by hand: run \`bun run tokens\`.
import type { ShadowLayer, ShadowName, ThemeColors, ThemeName } from "./index";

export const light: ThemeColors = ${object(colors(themes.light, shared))};

export const dark: ThemeColors = ${object(colors(themes.dark, shared))};

export const shadows: Record<ThemeName, Record<ShadowName, ShadowLayer[]>> = {
${shadows.join("\n")}
};

export const radius = ${object(radius.map(([k, v]) => [k, String(num(v))]))} as const;

export const agentRadius = [${agent.join(", ")}] as const;

export const space = ${object(phoneSpace(shared).map(([k, v]) => [k, String(num(v))]))} as const;

export const text = ${object(group(shared, "text").map(([k, v]) => [k, String(num(v))]))} as const;

export const tracking = ${object(group(shared, "track").map(([k, v]) => [k, String(num(v))]))} as const;

export const fonts = ${object(group(shared, "font").map(([k, v]) => [k, str(firstFamily(v))]))} as const;

export const motion = ${object(curves)} as const satisfies Record<string, readonly [number, number, number, number]>;

export const durations = ${object(group(shared, "dur").map(([k, v]) => [k, String(num(v))]))} as const;
`;
}

if (import.meta.main) await Bun.write(OUT, generate(await Bun.file(SOURCE).text()));
