import { afterEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  artifactFile,
  brandFonts,
  createArtifact,
  markdownToPdf,
  parseMarkdown,
  parseTrueType,
  pdfDraws,
  type TrueTypeFont,
} from "../src";
import { pdfImage, pdfPicture } from "../src/office/pdf-images";
import { type Fixture, setup } from "./fixtures";
import { DOC_PICTURE } from "./office-fixtures";

let f: Fixture;
afterEach(async () => {
  // Some tests don't set up a database: close each one once.
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

/** Every xref entry must point at its `N 0 obj`. */
function checkXref(pdf: string) {
  const start = Number(/startxref\n(\d+)/.exec(pdf)?.[1]);
  const table = pdf.slice(start).split("\n");
  const count = Number(table[1]?.split(" ")[1]);
  for (let n = 1; n < count; n++) {
    const offset = Number(table[2 + n]?.slice(0, 10));
    expect(pdf.slice(offset, offset + `${n} 0 obj`.length)).toBe(`${n} 0 obj`);
  }
  return count - 1;
}

test("markdown blocks: headings, lists, code, tables, quotes, rules", () => {
  const blocks = parseMarkdown(
    "# Título\n\nUm parágrafo\ncontinua aqui.\n\n- um\n- dois\n\n1. primeiro\n2. segundo\n\n```\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 \\| 3 |\n\n> citação\n\n---",
  );
  expect(blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "list", "list", "code", "table", "quote", "rule"]);
  expect(blocks[1]).toEqual({ type: "paragraph", text: "Um parágrafo continua aqui." });
  expect(blocks[3]).toEqual({ type: "list", ordered: true, items: ["primeiro", "segundo"] });
  expect(blocks[5]).toEqual({
    type: "table",
    rows: [
      ["a", "b"],
      ["1", "2 | 3"],
    ],
  });
});

test("a valid PDF with Portuguese text, standard fonts (the fallback), and pages as needed", () => {
  const pdf = latin1(
    markdownToPdf("# Relatório de março\n\nVendas **subiram** 20% — ação `deploy`.", {
      title: "Março",
      fonts: "standard",
    }),
  );
  expect(pdf.startsWith("%PDF-1.4")).toBe(true);
  expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
  expect(pdf).toContain("(Relatório de março)");
  expect(pdf).toContain("/BaseFont /Helvetica-Bold");
  expect(pdf).toContain("/BaseFont /Courier");
  expect(pdf).toContain("(20% \u0097 ação )"); // em dash and accents in WinAnsi
  expect(pdf).toContain("/Count 1");
  checkXref(pdf);

  const long = Array.from({ length: 120 }, (_, i) => `Parágrafo ${i} com algum texto para ocupar espaço.`).join("\n\n");
  const many = latin1(markdownToPdf(long, { fonts: "standard" }));
  const pages = Number(/\/Count (\d+)/.exec(many)?.[1]);
  expect(pages).toBeGreaterThan(2);
  checkXref(many);
});

test("a link and code inside bold or italic read as they do outside; underscores inside words stay", () => {
  const pdf = latin1(
    markdownToPdf(
      "**See [plan](https://example.com/a) run `bun` my_file_name até_já_é** then *open [notes](https://example.com/b)*",
      { fonts: "standard" },
    ),
  );
  const drawn = [...pdf.matchAll(/\/(F\d) \S+ Tf .*? Td \((.*?)\) Tj/g)].map((m) => [m[1], m[2]?.replaceAll("\\", "")]);
  const said = (font: string) =>
    drawn
      .filter(([f]) => f === font)
      .map(([, words]) => words)
      .join("");
  expect(said("F2")).toBe("See plan (https://example.com/a) run my_file_name até_já_é ");
  expect(said("F3")).toBe("bun ");
  expect(said("F4")).toBe("open notes (https://example.com/b)");
});

test("pictures on their own line are drawn as images; one not given shows its alt text", () => {
  const image = pdfImage(DOC_PICTURE);
  if (!image) throw new Error("fixture picture not decoded");
  const asset = "0193a7c2-1111-7000-8000-000000000001";
  const missing = "0193a7c2-1111-7000-8000-000000000002";
  const pdf = latin1(
    markdownToPdf(
      `Antes\n\n![Gráfico](asset:${asset})\n\n![Logo da \\[marca\\]](asset:${missing})\n\nTexto ![ícone](asset:${asset}) no meio`,
      {
        fonts: "standard",
        images: new Map([[asset, { image, width: 0.5 }]]),
      },
    ),
  );
  expect(pdf.match(/\/Subtype \/Image/g)?.length).toBe(1);
  expect(pdf).toContain("/XObject << /Im1 ");
  expect(pdf).toContain("/Im1 Do");
  expect(pdf).toContain("(Logo da [marca])");
  expect(pdf).toContain("(ícone ");
  expect(pdf).not.toContain("asset:");
  checkXref(pdf);
});

test("the letters a PDF draws: Latin and Cyrillic; no other script, and no emoji", () => {
  for (const text of ["Ação, ß, ğ, ő, ế\n\t“€ 5” – ok?", "Привет, ґїє", ""]) expect(pdfDraws(text)).toBe(true);
  for (const text of ["Γειά", "مرحبا", "שלום", "สวัสดี", "नमस्ते", "日本", "한국", "Done ✅"])
    expect(pdfDraws(text)).toBe(false);
});

test("a WebP picture is drawn too (through a PNG)", async () => {
  const webp = await new Bun.Image(DOC_PICTURE).webp({ lossless: true }).bytes();
  expect(pdfImage(webp)).toBeNull();
  expect(await pdfPicture(webp)).toMatchObject({ width: 4, height: 4 });
});

test("a table wider than the page goes on in tables below it: 61 and 100 columns, every cell drawn", () => {
  // In a child process with a deadline: a test's own timeout can't stop a loop that never yields.
  const source = fileURLToPath(new URL("../src/pdf.ts", import.meta.url));
  const script = `
    const { markdownToPdf } = await import(${JSON.stringify(source)});
    const row = (n, at) => "| " + Array.from({ length: n }, (_, i) => at + i).join(" | ") + " |";
    const table = (n) => [row(n, "h"), "|" + " --- |".repeat(n), row(n, "v")].join("\\n");
    const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");
    console.log(JSON.stringify([61, 100].map((n) => latin1(markdownToPdf(table(n), { fonts: "standard" })))));
  `;
  const run = Bun.spawnSync([process.execPath, "-e", script], { timeout: 10_000 });
  expect(run.stderr.toString()).toBe("");
  expect(run.exitedDueToTimeout ?? false).toBe(false);
  expect(run.exitCode).toBe(0);
  const pdfs = JSON.parse(run.stdout.toString()) as string[];
  [61, 100].forEach((n, k) => {
    const pdf = pdfs[k] ?? "";
    for (let i = 0; i < n; i++) {
      expect(pdf).toContain(`(h${i})`);
      expect(pdf).toContain(`(v${i})`);
    }
    checkXref(pdf);
  });
}, 20_000);

test("a word longer than a line goes on over the next ones, none of it lost, in the time its letters take", () => {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789".repeat(10);
  const pdf = latin1(markdownToPdf(`Key: ${letters} end`, { fonts: "standard" }));
  const drawn = [...pdf.matchAll(/\(([^()]*)\) Tj/g)].map((m) => m[1]);
  expect(drawn.join("")).toContain(letters);
  expect(drawn.filter((text) => text && letters.includes(text)).length).toBeGreaterThan(2);

  const started = performance.now();
  markdownToPdf(`${"a".repeat(20_000)}\n\n| a |\n| --- |\n| ${"b".repeat(20_000)} |`);
  expect(performance.now() - started).toBeLessThan(5000);
});

test("a document artifact downloads as PDF; tables too; other kinds can't", async () => {
  f = await setup();
  const person = { type: "person" as const, userId: f.owner.id };
  const doc = await createArtifact(f.artifactDeps, person, f.org.id, {
    title: "Plano",
    content: { kind: "document", markdown: "# Plano\n\n- item" },
  });
  const file = await artifactFile(f.artifactDeps, f.owner.id, f.org.id, doc.id, { format: "pdf" });
  expect(file.contentType).toBe("application/pdf");
  expect(file.filename).toBe("Plano-v1.pdf");
  expect(latin1(file.body).startsWith("%PDF-")).toBe(true);
  const table = await createArtifact(f.artifactDeps, person, f.org.id, {
    title: "Metas",
    content: { kind: "table", columns: ["mês"], rows: [["jan"]] },
  });
  expect(
    latin1((await artifactFile(f.artifactDeps, f.owner.id, f.org.id, table.id, { format: "pdf" })).body),
  ).toContain("/FontFile2");
  const diagram = await createArtifact(f.artifactDeps, person, f.org.id, {
    title: "Fluxo",
    content: { kind: "diagram", mermaid: "graph TD; A-->B" },
  });
  await expect(artifactFile(f.artifactDeps, f.owner.id, f.org.id, diagram.id, { format: "pdf" })).rejects.toThrow(
    "PDF",
  );
});

test("brand fonts: Onest and Martian Mono embedded as subsets, with ToUnicode; text by glyph id", () => {
  const fonts = brandFonts();
  expect(fonts).not.toBeNull();
  const onest = fonts?.F1 as TrueTypeFont;
  const a = onest.glyphOf("A".codePointAt(0) ?? 0);
  expect(a).toBeGreaterThan(0);
  expect(onest.glyphOf("ç".codePointAt(0) ?? 0)).toBeGreaterThan(0);
  // The subset keeps A's outline and drops the tables a PDF reader doesn't need.
  const subset = onest.subset([a]);
  const again = parseTrueType(subset, "check");
  expect(again.advance(a)).toBe(onest.advance(a));
  expect(subset.length).toBeLessThan(90_000 / 2);

  const pdf = latin1(markdownToPdf("# Relatório\n\nTexto *itálico* e `código`.", { title: "Marca" }));
  expect(pdf).toContain("/BaseFont /Onest-Regular");
  expect(pdf).toContain("/BaseFont /Onest-Bold");
  expect(pdf).toContain("/BaseFont /MartianMono-Regular");
  expect(pdf).toContain("/Encoding /Identity-H");
  expect(pdf).toContain("/FontFile2");
  expect(pdf).toContain("/ToUnicode");
  expect(pdf).toMatch(/<[0-9a-f]{4}> <0052>/); // "R" can be copied back out
  expect(pdf).toContain("1 0 0.21 1"); // italic: the regular face, slanted
  expect(pdf).not.toContain("/Helvetica");
  checkXref(pdf);
});

test("a picture embedded in the document shows its words, never its data", () => {
  const logo = `![Logo](data:image/png;base64,${"iVBORw0KGgo".repeat(2_000)}==)`;
  const pdf = latin1(markdownToPdf(`${logo} of the orchard\n\n${logo}`, { fonts: "standard" }));
  expect(pdf).toContain("Logo");
  expect(pdf).toContain("orchard");
  expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(1);
});

test("a long run of brackets nothing closes holds nobody: the time stays in line with the text", () => {
  // Read to the end from each "[", this takes many seconds.
  const start = performance.now();
  for (const run of ["[".repeat(200_000), "![".repeat(100_000), "[a](".repeat(50_000)])
    markdownToPdf(run, { fonts: "standard" });
  expect(performance.now() - start).toBeLessThan(5_000);
  expect(latin1(markdownToPdf("See [the plan](https://example.com/plan).", { fonts: "standard" }))).toContain("plan");
});
