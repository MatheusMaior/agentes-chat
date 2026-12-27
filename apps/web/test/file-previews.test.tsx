import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { MAX_FILE_PARTS } from "@agenteschat/client/lib/files";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { objectUrls } from "@/lib/object-urls";
import type { DrawablePicture } from "@/lib/picture-file";
import { drawsTooMuch } from "@/lib/svg-size";
import { createFakeApi, fakeLiveOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const real = { ...objectUrls };
let urls = 0;
const picture = (width = 600, height = 800) => ({ blob: new Blob(["a"]), width, height });
let pictures: () => Promise<DrawablePicture[]> = async () => [];
let left = 0;
mock.module("@/lib/picture-file", () => ({
  drawablePictures: async (_file: Blob, _name: string, signal: AbortSignal) => {
    closed = signal;
    return { pictures: await pictures(), left };
  },
}));
let closed: AbortSignal | undefined;
beforeAll(() => {
  objectUrls.create = () => `blob:made-${++urls}`;
  objectUrls.revoke = () => {};
});
afterAll(() => {
  Object.assign(objectUrls, real);
});
afterEach(cleanup);

/** The start of a plot of 640 × 480. */
const PLOT = btoa("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x02\x80\0\0\x01\xe0\x08\x06\0\0\0");

/** The file in the viewer, sent as a browser that knows no type for it. */
async function opened(name: string, body: BlobPart, type = "", prepare?: (id: string, api: Api) => void) {
  const api = createFakeApi(seedState());
  const file = await api.artifacts.upload(ORG_ID, new File([body], name, { type }));
  prepare?.(file.id, api);
  await renderApp(`/org/${ORG_ID}/drive?artifact=${file.id}`, { api });
  await settle(12);
  return screen().getByRole("dialog", { name });
}
type Api = ReturnType<typeof createFakeApi>;

test("an archive shows what the server read of it, with nothing offered to edit", async () => {
  const dialog = await opened("site.zip", "PK", "application/zip", (id, api) =>
    fakeLiveOf.get(api)?.previews.set(id, { kind: "document", html: "<ul><li>index.html</li></ul>" }),
  );
  expect(dialog.querySelector("iframe.lf-office__doc")).not.toBeNull();
  expect(dialog.querySelector(".lf-office__bar")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: /Editar como/ })).toBeNull();
});

test("a text of any name and size up to the limit is read; past it the card says it is too large", async () => {
  const long = `${"linha\n".repeat(50_000)}fim`;
  let dialog = await opened("servidor.log", long, "text/plain");
  expect(dialog.querySelector(".file-view__text")?.textContent?.endsWith("fim")).toBe(true);
  cleanup();
  dialog = await opened("Makefile", "all:\n\techo oi");
  expect(dialog.querySelector(".file-view__text")?.textContent).toBe("all:\n\techo oi");
  cleanup();
  const tooLarge = "Arquivo grande demais para a prévia. Baixe para abrir.";
  dialog = await opened("tudo.log", "x".repeat(2 * 1024 * 1024 + 1), "text/plain");
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(tooLarge);
  cleanup();
  // A document past what the server reads is too large too, not a type with no preview.
  dialog = await opened("livro.epub", new Uint8Array(25 * 1024 * 1024 + 1));
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(tooLarge);
});

test("a notebook draws its cells, what they printed and its plots", async () => {
  const book = {
    cells: [
      { cell_type: "markdown", source: "Vendas **do mês**" },
      {
        cell_type: "code",
        source: "print(1)",
        outputs: [{ text: "1\n" }, { data: { "image/png": PLOT } }],
      },
    ],
  };
  const dialog = await opened("vendas.ipynb", JSON.stringify(book));
  expect(dialog.querySelector(".file-view__cells strong")?.textContent).toBe("do mês");
  expect(dialog.querySelector(".code-card__code")?.textContent).toBe("print(1)");
  expect(dialog.querySelector(".file-view__text")?.textContent).toBe("1");
  expect(dialog.querySelector(".file-view__cells > img")?.getAttribute("src")).toBe(`data:image/png;base64,${PLOT}`);
});

test("a notebook with too much code to color is plain text, its plots still drawn", async () => {
  const book = {
    cells: [{ cell_type: "code", source: "x = 1\n".repeat(40_000), outputs: [{ data: { "image/png": PLOT } }] }],
  };
  const dialog = await opened("vendas.ipynb", JSON.stringify(book));
  expect(dialog.querySelector(".code-card")).toBeNull();
  expect(dialog.querySelector(".file-view__cells > .file-view__text")?.textContent?.length).toBe(240_000);
  expect(dialog.querySelector(".file-view__cells > img")).not.toBeNull();
});

test("a notebook with nothing to draw shows its text, never an empty page", async () => {
  const code = (outputs: unknown[]) => ({ cell_type: "code", source: "", metadata: {}, outputs });
  for (const cells of [[], [code([])], [code([{ output_type: "display_data", data: { "text/html": "<b>12</b>" } }])]]) {
    const text = JSON.stringify({ cells, metadata: {}, nbformat: 4, nbformat_minor: 5 });
    const dialog = await opened("novo.ipynb", text);
    expect(dialog.querySelector(".file-view__cells")).toBeNull();
    expect(dialog.querySelector(".file-view__text")?.textContent).toBe(text);
    cleanup();
  }
});

test("a file with more cells or people than a page holds shows the first ones and how many are left", async () => {
  const cells = Array.from({ length: MAX_FILE_PARTS + 7 }, () => ({ cell_type: "raw", source: "a" }));
  let dialog = await opened("longo.ipynb", JSON.stringify({ cells }));
  expect(dialog.querySelectorAll(".file-view__cells > .file-view__text")).toHaveLength(MAX_FILE_PARTS);
  expect(dialog.querySelector(".file-view__cells > p")?.textContent).toStartWith("+7 · ");
  cleanup();
  dialog = await opened("todos.vcf", "BEGIN:VCARD\nFN:Bia\nEND:VCARD\n".repeat(MAX_FILE_PARTS + 1), "text/vcard");
  expect(dialog.querySelectorAll(".file-view__card")).toHaveLength(MAX_FILE_PARTS);
  expect(dialog.querySelector(".file-view__cells > p")?.textContent).toStartWith("+1 · ");
}, 30_000);

test("a notebook's damaged plot says so in words", async () => {
  const book = { cells: [{ cell_type: "code", source: "", outputs: [{ data: { "image/png": PLOT } }] }] };
  const dialog = await opened("vendas.ipynb", JSON.stringify(book));
  const plot = dialog.querySelector(".file-view__cells > img") as HTMLImageElement;
  expect(plot.alt).toBe("Imagem: vendas.ipynb");
  fireEvent.error(plot);
  expect(dialog.querySelector(".file-view__cells > img")).toBeNull();
  expect(dialog.querySelector(".file-view__cells")?.textContent).toBe("A imagem não carregou");
});

test("an empty text file says it is empty", async () => {
  for (const [name, body] of [
    ["vazio.txt", " \n"],
    ["vazio.md", "\n\n"],
    ["vazio.ipynb", ""],
  ] as const) {
    const dialog = await opened(name, body, "text/plain");
    expect(dialog.querySelector(".file-view")?.textContent).toBe("Ainda vazio.");
    cleanup();
  }
});

test("a text with more marks, lines or pieces than a page can lay out is the plain text it is", async () => {
  const marks = "a\n\n".repeat(20_000);
  let dialog = await opened("notas.md", marks);
  expect(dialog.querySelector(".md")).toBeNull();
  expect(dialog.querySelector(".file-view__text")?.textContent).toBe(marks);
  cleanup();
  // A list of numbers, one a line once formatted, and a script kept on one line.
  dialog = await opened("numeros.json", `[${"1,".repeat(20_000)}1]`);
  expect(dialog.querySelectorAll(".code-line")).toHaveLength(1);
  expect(dialog.querySelector(".code-card__code")?.textContent).toStartWith("[\n  1,\n  1,");
  cleanup();
  dialog = await opened("app.min.js", "a(1);".repeat(2_000));
  expect(dialog.querySelectorAll(".code-tok")).toHaveLength(0);
  expect(dialog.querySelector(".code-card__code")?.textContent).toBe("a(1);".repeat(2_000));
});

test("a drawing of parts used by parts is never drawn past what a page can; an ordinary one is", async () => {
  const drawing = (levels: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg"><g id="a0"><rect width="9" height="9"/></g>${Array.from(
      { length: levels },
      (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(10)}</g>`,
    ).join("")}</svg>`;
  let dialog = await opened("logo.svg", drawing(2), "image/svg+xml");
  expect(dialog.querySelector(".file-view--image img")?.getAttribute("src")).toStartWith("data:image/svg+xml");
  cleanup();
  dialog = await opened("logo.svg", drawing(9), "image/svg+xml");
  expect(dialog.querySelector(".file-view--image img")).toBeNull();
  expect(dialog.querySelector(".file-view--image")?.textContent).toBe(
    "Não deu para mostrar a prévia. Baixe o arquivo para abrir.",
  );
  cleanup();
  // However its parts are named: an id written twice, whose first element is drawn; escapes; characters that end an
  // address elsewhere; each level leading back to the one above; an animation's address; a pattern filled with another.
  const parts = (id: string, more = "") => drawing(9).replaceAll('"#a', `"#${id}`).replace("</svg>", `${more}</svg>`);
  const again = Array.from({ length: 10 }, (_, i) => `<g id="a${i}"/>`).join("");
  const loops = drawing(9).replace(/<g id="a(\d)">/g, (g, n) => `${g}<use href="#a${Number(n) + 1}"/>`);
  const patterns = drawing(9)
    .replace(/<g id="(a\d)">/g, '<pattern id="$1">')
    .replaceAll("</g>", "</pattern>")
    .replace(/<use href="(#a\d)"\/>/g, "<rect style=\"fill:url('$1')\"/>");
  for (const crafted of [
    parts("a", again),
    parts("%61"),
    drawing(9).replaceAll('id="a', 'id="a%z').replaceAll('"#a', '"#%61%z'),
    drawing(9).replaceAll('"#a', '"#a&#10;'),
    ...[")", " ", "&apos;", "("].map((c) => drawing(9).replaceAll('"a', `"l${c}`).replaceAll('"#a', `"#l${c}`)),
    loops,
    drawing(9).replace(/<use href="(#a\d)"\/>/g, '<use><set attributeName="href" to="$1"/></use>'),
    patterns,
    patterns.replaceAll("url('#a", "\\75rl('#\\61 "),
    patterns.replaceAll("url(", "u&#114;l("),
    patterns.replaceAll("'#a", "'#\\&#10;a"),
    patterns.replaceAll('id="a', 'id="\ufffda').replaceAll("'#a", "'#\\0 a"),
  ]) {
    dialog = await opened("logo.svg", crafted, "image/svg+xml");
    expect(dialog.querySelector(".file-view--image img")).toBeNull();
    cleanup();
  }
  // A space that isn't CSS's stays in the name; escapes that aren't UTF-8, in the standard and in Chrome; a backslash that
  // ends the value, inside quotes and outside.
  for (const crafted of [
    patterns.replaceAll('id="a', 'id="l\u00a0').replaceAll("'#a", "'#\\6c\u00a0"),
    drawing(9).replaceAll('id="a', 'id="\ufffda').replaceAll('"#a', '"#%FFa'),
    drawing(9).replaceAll('id="a', 'id="\u00c3\u00a9\u00ff').replaceAll('"#a', '"#é%FF'),
    patterns.replaceAll("')\"/>", '\\"/>'),
    patterns.replace(/id="(a\d)"/g, 'id="$1\ufffd"').replace(/'(#a\d)'\)"/g, '$1\\"'),
  ])
    expect(drawsTooMuch(crafted)).toBe(true);
  // As diagram programs write one: the drawing's own id begins the id of every part it uses.
  const diagram = `<svg id="d" xmlns="http://www.w3.org/2000/svg"><marker id="d_end"><path/></marker>${'<path marker-end="url(#d_end)" style="marker-start:url(\'#d_end\');fill:#d"/>'.repeat(300)}</svg>`;
  dialog = await opened("flow.svg", diagram, "image/svg+xml");
  expect(dialog.querySelector(".file-view--image img")).not.toBeNull();
  cleanup();
  // A map holds more than that by itself, and colors name no part.
  const map = `<svg xmlns="http://www.w3.org/2000/svg"><g id="pin"/><use href="#pin"/>${'<g fill="#pin"/>'.repeat(100_001)}</svg>`;
  dialog = await opened("map.svg", map, "image/svg+xml");
  expect(dialog.querySelector(".file-view--image img")).not.toBeNull();
  cleanup();
  // One that leads back to itself draws, as the browser leaves that use out.
  dialog = await opened("logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><use href="#a"/></g></svg>');
  expect(dialog.querySelector(".file-view--image img")).not.toBeNull();
});

test("a drawing made to be slow to read holds nobody", () => {
  const svg = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inside}</svg>`;
  const started = performance.now();
  // Spaces after an address opens, and no name behind them.
  expect(drawsTooMuch(svg(`<g id="a"/><path fill="#fff" style="fill:url(${" ".repeat(200_000)}x;color:#fff"/>`))).toBe(
    false,
  );
  // Escapes that aren't UTF-8, each by itself.
  expect(drawsTooMuch(svg(`<g id="a"/><use href="#${"%FFx".repeat(1_000_000)}"/>`))).toBe(false);
  // Long names, each of which may end at any of many places.
  const names = Array.from({ length: 100 }, (_, i) => `<g id="${"#".repeat(4_000 + i)}"/>`).join("");
  expect(drawsTooMuch(svg(`${names}<use href="#x"><set to="${"#".repeat(500)}${")".repeat(5_000)}"/></use>`))).toBe(
    true,
  );
  expect(performance.now() - started).toBeLessThan(5_000);
});

test("a contact file reads as its people", async () => {
  const dialog = await opened("bia.vcf", "BEGIN:VCARD\nFN:Bia\nEMAIL:bia@example.com\nEND:VCARD", "text/vcard");
  expect(dialog.querySelector(".file-view__card")?.textContent).toBe("Biabia@example.com");
});

test("a picture the browser may not draw is converted: one on the stage, a scan's pages in a column", async () => {
  pictures = async () => [picture()];
  let dialog = await opened("IMG_1.HEIC", "heic");
  expect(dialog.querySelector(".file-view--image img")?.getAttribute("src")).toStartWith("blob:made-");
  cleanup();
  pictures = async () => [picture(), picture()];
  dialog = await opened("contrato.tiff", "tiff", "image/tiff");
  const pages = [...dialog.querySelectorAll(".file-view__pages > img")];
  expect(pages.map((p) => [p.getAttribute("width"), p.getAttribute("height")])).toEqual([
    ["600", "800"],
    ["600", "800"],
  ]);
  expect(dialog.querySelector(".file-view__pages > p")).toBeNull();
  expect(closed?.aborted).toBe(false);
  cleanup();
  expect(closed?.aborted).toBe(true);
  left = 3;
  dialog = await opened("contrato.tiff", "tiff", "image/tiff");
  expect(dialog.querySelector(".file-view__pages > p")?.textContent).toStartWith("+3 · ");
  expect(dialog.querySelector(".file-view__pages > img")?.getAttribute("alt")).toEndWith("(1/5)");
  left = 0;
  cleanup();
  pictures = async () => {
    throw new Error("broken");
  };
  dialog = await opened("foto.psd", "psd");
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(
    "Não deu para mostrar a prévia. Baixe o arquivo para abrir.",
  );
});

test("an Illustrator file opens as the PDF it is; one kept without it shows its card", async () => {
  let dialog = await opened("logo.ai", "%PDF-1.6", "application/postscript");
  expect(dialog.querySelector("iframe.file-view__pdf")).not.toBeNull();
  cleanup();
  dialog = await opened("logo.ai", "%!PS-Adobe-3.0", "application/postscript");
  expect(dialog.querySelector("iframe")).toBeNull();
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(
    "Não deu para mostrar a prévia. Baixe o arquivo para abrir.",
  );
});
