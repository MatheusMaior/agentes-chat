#!/usr/bin/env bun
/**
 * Adds the providers' new models to the catalog (`packages/providers/src/catalog.ts`) from OpenRouter's public model
 * list (`GET /api/v1/models`: no key, no paid call), which carries each maker's models with prices and windows. A
 * model is new when no catalog row of its provider has its id and OpenRouter listed it after the newest one that does
 * (60 days back for a provider with none listed). Each new row is put after its provider's last one, with the prices
 * and window the list gives and nothing else (no tier, no `recommended`): a person checks it on the provider's own
 * page before merging. Prints a summary; with nothing new it leaves the file as it is. The `model-catalog` workflow runs
 * it weekly and puts the summary in one issue; a person runs it locally to add the rows.
 *
 *   bun scripts/model-catalog.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MODEL_CATALOG, type ModelInfo, type ProviderId } from "../packages/providers/src/catalog";
import { OPENROUTER_API, parseOpenRouterModels } from "../packages/providers/src/openrouter";

const FILE = path.join(import.meta.dir, "../packages/providers/src/catalog.ts");

/** OpenRouter's maker prefix → the catalog's provider. xAI has no API provider here: Grok goes through OpenRouter. */
const MAKERS: Record<string, ProviderId> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
  deepseek: "deepseek",
  moonshotai: "moonshot",
  "z-ai": "zai",
  minimax: "minimax",
};

/** OpenRouter ids a person chose not to carry: listed here, they are never proposed again. */
export const IGNORED: readonly string[] = [];

const FALLBACK_DAYS = 60;

export interface NewModel {
  id: string;
  /** OpenRouter's id it came from. */
  source: string;
  /** When OpenRouter listed it (UTC day). */
  listed: string;
  info: ModelInfo;
}

const same = (id: string) => id.toLowerCase().replaceAll(".", "-");

/**
 * The provider's API id: Anthropic writes versions with dashes (`claude-opus-5-5`), MiniMax capitalizes each word
 * (`minimax-m3.1-flash` → `MiniMax-M3.1-Flash`), the rest as OpenRouter does.
 */
const apiId = (provider: ProviderId, name: string) =>
  provider === "anthropic"
    ? name.replaceAll(".", "-")
    : provider === "minimax"
      ? name
          .split("-")
          .map((w) => (w === "minimax" ? "MiniMax" : w.charAt(0).toUpperCase() + w.slice(1)))
          .join("-")
      : name;

export function newModels(
  body: unknown,
  catalog: Record<string, ModelInfo> = MODEL_CATALOG,
  ignored: readonly string[] = IGNORED,
  now = Date.now(),
): NewModel[] {
  const raw = (body as { data?: { id?: unknown; created?: unknown }[] } | null)?.data ?? [];
  const created = new Map(
    raw.flatMap((m) => (typeof m.id === "string" && typeof m.created === "number" ? [[m.id, m.created]] : [])),
  );
  const known = new Set(Object.entries(catalog).map(([id, m]) => `${m.provider} ${same(id)}`));
  const candidates: (NewModel & { at: number })[] = [];
  const newest = new Map<ProviderId, number>();
  for (const [source, info] of Object.entries(parseOpenRouterModels(body))) {
    const [maker, name] = source.split("/") as [string, string];
    const provider = MAKERS[maker];
    // Variants (`:free`), aliases (`~…-latest`) and dated snapshots (`-0731`, `-20261017`) of a line are no new model.
    if (!provider || name.includes(":") || source.startsWith("~") || /-(\d{4}|\d{8})$/.test(name)) continue;
    const at = created.get(source) ?? 0;
    if (known.has(`${provider} ${same(name)}`)) {
      newest.set(provider, Math.max(newest.get(provider) ?? 0, at));
      continue;
    }
    if (ignored.includes(source)) continue;
    const { label, prices, longContext, contextWindow, maxOutputTokens, reasoning } = info;
    candidates.push({
      id: apiId(provider, name),
      source,
      listed: new Date(at * 1000).toISOString().slice(0, 10),
      at,
      info: {
        provider,
        label: label.replace(/^[^:]+: /, ""),
        prices,
        ...(longContext ? { longContext } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        serverSideFallback: false,
        // Only OpenAI's rows take a reasoning effort.
        ...(provider === "openai" && reasoning ? { reasoning } : {}),
      },
    });
  }
  const fallback = now / 1000 - FALLBACK_DAYS * 86_400;
  return candidates
    .filter((m) => m.at > (newest.get(m.info.provider) ?? fallback))
    .sort((a, b) => a.at - b.at)
    .map(({ at: _, ...m }) => m);
}

const num = (n: number) => (n >= 10_000 ? n.toLocaleString("en-US").replaceAll(",", "_") : String(n));
const prices = (p: ModelInfo["prices"]) =>
  `{ input: ${num(p.input)}, output: ${num(p.output)}, cacheRead: ${num(p.cacheRead)}, cacheWrite: ${num(p.cacheWrite)} }`;

/** A catalog row as source text, its comment saying where it came from and what is left to a person. */
export function renderRow({ id, source, listed, info }: NewModel): string {
  const lines = [
    "  // New on OpenRouter's public list, added for review: check the id, prices and window on the provider's own page,",
    `  // then set tier, recommended, efforts and the rest by hand. Listed as \`${source}\` on ${listed}.`,
    `  ${JSON.stringify(id)}: {`,
    `    provider: ${JSON.stringify(info.provider)},`,
    `    label: ${JSON.stringify(info.label)},`,
    `    prices: ${prices(info.prices)},`,
  ];
  if (info.longContext) {
    lines.push(
      "    longContext: {",
      `      aboveInputTokens: ${num(info.longContext.aboveInputTokens)},`,
      `      prices: ${prices(info.longContext.prices)},`,
      "    },",
    );
  }
  if (info.contextWindow) lines.push(`    contextWindow: ${num(info.contextWindow)},`);
  if (info.maxOutputTokens) lines.push(`    maxOutputTokens: ${num(info.maxOutputTokens)},`);
  lines.push("    serverSideFallback: false,");
  if (info.reasoning) lines.push("    reasoning: true,");
  lines.push("  },");
  return `${lines.join("\n")}\n`;
}

/** The catalog's source with each row after its provider's last one (at the table's end for a provider with none). */
export function insertRows(source: string, models: readonly NewModel[]): string {
  let out = source;
  for (const m of models) {
    const start = out.indexOf("export const MODEL_CATALOG");
    const end = out.indexOf("\n};\n", start);
    if (start < 0 || end < 0) throw new Error("MODEL_CATALOG not found in the catalog's source");
    const last = out.lastIndexOf(`provider: ${JSON.stringify(m.info.provider)},`, end);
    const rowEnd = last > start ? out.indexOf("\n  },\n", last) : -1;
    const at = rowEnd > 0 && rowEnd < end ? rowEnd + "\n  },\n".length : end + 1;
    out = out.slice(0, at) + renderRow(m) + out.slice(at);
  }
  return out;
}

const usd = (nano: number) => `$${+(nano / 1000).toFixed(4)}`;

/** The issue's summary: one line a model. */
export function summary(models: readonly NewModel[]): string {
  return [
    "New models on OpenRouter's public list that the catalog lacks (`bun scripts/model-catalog.ts`). A workspace's own",
    "key already lists them live, priced by estimate. To carry one: run the script locally, check each row against the",
    "provider's own model and pricing pages, set `tier`, `recommended`, `efforts` and the rest by hand, and open a pull",
    "request. A model not to carry goes in `IGNORED` in the script. This issue closes itself once nothing is new.",
    "",
    "| Provider | Id | Name | Input / output per MTok | Window | OpenRouter id |",
    "| --- | --- | --- | --- | --- | --- |",
    ...models.map(
      ({ id, source, info }) =>
        `| ${info.provider} | \`${id}\` | ${info.label} | ${usd(info.prices.input)} / ${usd(info.prices.output)} | ${info.contextWindow ? num(info.contextWindow) : "?"} | \`${source}\` |`,
    ),
  ].join("\n");
}

if (import.meta.main) {
  const res = await fetch(`${OPENROUTER_API}/models`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`);
  const body = await res.json();
  if (Object.keys(parseOpenRouterModels(body)).length === 0) throw new Error("OpenRouter listed no model we can use");
  const models = newModels(body);
  if (models.length === 0) console.log("Nothing new.");
  else {
    writeFileSync(FILE, insertRows(readFileSync(FILE, "utf8"), models));
    console.log(summary(models));
  }
}
