#!/usr/bin/env bun
/**
 * Whether a second embeddings server (`EMBEDDINGS_FALLBACK_URL`) may answer for the first: the same made-up texts go
 * to both, through the server's own adapter, and their vectors are compared. A second server gets only queries, whose
 * vectors are matched against documents the first one embedded, so that is what decides: every query's vectors agree
 * (cosine of `SAME` or more) and find the same document first. The rest is printed to explain a failure: documents
 * that agree while queries don't mean the second server adds an instruction of its own. Exits 1 when they don't match.
 *
 *   bun --env-file=<file with EMBEDDINGS_* and EMBEDDINGS_FALLBACK_*> scripts/embeddings-compare.ts
 */
import { percentile } from "../packages/engine/src/format";
import {
  createOpenAIEmbeddings,
  DEFAULT_OPENAI_EMBEDDING_MODEL,
  type EmbeddingProvider,
  embeddingFallbackRefusal,
} from "../packages/providers/src/embeddings";

const SAME = 0.99;

/** A memory and the query that should find it, mostly in another language. */
const PAIRS: [memory: string, query: string][] = [
  ["Invoices close on the 5th of each month.", "quando fecham as faturas?"],
  ["O deploy de produção só sai depois das 22h.", "when can we ship to production?"],
  ["Las devoluciones se aceptan hasta 30 días después de la compra.", "how long do customers have to return an item?"],
  ["Le mot de passe du Wi-Fi des invités change chaque lundi.", "guest wifi password rotation"],
  ["Der Lagerbestand wird jeden Freitag gezählt.", "when is stock counted?"],
  ["Il fornitore di carta consegna solo la mattina.", "a que horas o papel é entregue?"],
  ["De vergaderzaal op de derde verdieping heeft geen scherm.", "which meeting room has no display?"],
  ["Raport sprzedaży trafia do zarządu w każdy wtorek.", "who receives the sales report?"],
  ["Müşteri destek hattı hafta sonları kapalıdır.", "is customer support open on Saturday?"],
  ["Договор с типографией истекает в марте.", "printing contract end date"],
  ["経費は月末までに申請してください。", "expense claim deadline"],
  ["신입 사원 교육은 매달 첫째 주에 열립니다.", "onboarding schedule for new employees"],
  ["服务器备份每天凌晨三点运行。", "what time do the backups run?"],
  ["اجتماع الفريق الأسبوعي يوم الأربعاء.", "weekly team meeting day"],
  ["ग्राहक को जवाब दो घंटे के भीतर देना है।", "how fast must we answer a customer?"],
  [
    "Run `bun run db:generate <name>` after editing the schema; never edit a committed migration.",
    "как создать миграцию?",
  ],
  ["export const retry = (n: number) => Math.min(2 ** n * 250, 30_000);", "exponential backoff helper"],
  ["🎉 Launch party on the rooftop, bring your badge 🪩", "festa de lançamento 🎉"],
  ["The brand colour is #0F62FE, never on a dark background.", "cor da marca"],
  ["Ana likes short summaries with the numbers first.", "como a Ana prefere os resumos?"],
];
const LONG = "The quarterly review covers revenue, hiring, support load and open risks, in that order. ";
const documents = [...PAIRS.map(([memory]) => memory), LONG.repeat(100).slice(0, 8000)];
/** The last is as long as the text an agent's run searches its memory with. */
const queries = [...PAIRS.map(([, query]) => query), LONG.repeat(6).slice(0, 500)];

const env = process.env;
const model = env.EMBEDDING_MODEL || DEFAULT_OPENAI_EMBEDDING_MODEL;
const servedAs = env.EMBEDDINGS_FALLBACK_MODEL || model;
if (!env.EMBEDDINGS_URL || !env.EMBEDDINGS_FALLBACK_URL)
  throw new Error("Set EMBEDDINGS_URL and EMBEDDINGS_FALLBACK_URL, with their keys");
const refusal = embeddingFallbackRefusal(model, servedAs);
if (refusal) throw new Error(refusal);

type Server = { provider: EmbeddingProvider; apiKey: string };
const first: Server = {
  provider: createOpenAIEmbeddings({ url: env.EMBEDDINGS_URL, model }),
  apiKey: env.EMBEDDINGS_API_KEY ?? "",
};
const second: Server = {
  provider: createOpenAIEmbeddings({ url: env.EMBEDDINGS_FALLBACK_URL, model, servedAs }),
  apiKey: env.EMBEDDINGS_FALLBACK_API_KEY ?? "",
};

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);
const cosine = (a: number[], b: number[]) => dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));

/** One query a request, as a search sends them. */
async function askQueries({ provider, apiKey }: Server) {
  const vectors: number[][] = [];
  const times: number[] = [];
  let tokens = 0;
  for (const query of queries) {
    const started = performance.now();
    const result = await provider.embed([query], { apiKey, inputType: "query" });
    times.push(performance.now() - started);
    vectors.push(...result.vectors);
    tokens += result.tokens;
  }
  return { vectors, times, tokens };
}
const askDocuments = async ({ provider, apiKey }: Server) =>
  (await provider.embed(documents, { apiKey, inputType: "document" })).vectors;

const index = await askDocuments(first);
const a = await askQueries(first);
const again = await askQueries(first);
const b = await askQueries(second);
const otherIndex = await askDocuments(second);

const compare = (label: string, xs: number[][], ys: number[][]) => {
  const all = xs.map((x, i) => cosine(x, ys[i] as number[]));
  const mean = all.reduce((sum, c) => sum + c, 0) / all.length;
  console.log(`${label}: cosine min ${Math.min(...all).toFixed(5)}, mean ${mean.toFixed(5)}`);
  return all;
};
const describe = (label: string, { vectors, times, tokens }: typeof a) =>
  console.log(
    `${label}: length ${Math.sqrt(dot(vectors[0] as number[], vectors[0] as number[])).toFixed(3)}, ` +
      `${tokens || "no"} tokens reported, median ${percentile(times, 0.5).toFixed(0)} ms, 95% ${percentile(times, 0.95).toFixed(0)} ms`,
  );
const ranked = (query: number[]) =>
  index.map((doc, i) => ({ i, score: cosine(query, doc) })).sort((x, y) => y.score - x.score);

describe("first server ", a);
describe("second server", b);
compare("first against itself    ", a.vectors, again.vectors);
compare("documents, first/second ", index, otherIndex);
const agree = compare("queries, first/second   ", a.vectors, b.vectors);

let passed = true;
for (const [i, query] of queries.entries()) {
  const [byFirst, bySecond] = [ranked(a.vectors[i] as number[]), ranked(b.vectors[i] as number[])];
  const sameTop = byFirst[0]?.i === bySecond[0]?.i;
  if (sameTop && (agree[i] as number) >= SAME) continue;
  passed = false;
  console.log(
    `differs: "${query.slice(0, 60)}" cosine ${agree[i]?.toFixed(5)}, finds #${byFirst[0]?.i} with the first and #${bySecond[0]?.i} with the second`,
  );
}
console.log(passed ? "MATCH: the second server may answer queries" : "NO MATCH: leave EMBEDDINGS_FALLBACK_URL unset");
process.exit(passed ? 0 : 1);
