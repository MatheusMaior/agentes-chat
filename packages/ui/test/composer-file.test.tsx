import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ComposerFile, ComposerFiles } from "../src/components/ComposerFile";
import {
  addressParts,
  cutRoom,
  cutShape,
  factsLine,
  fileType,
  headParts,
  nameShape,
  splitName,
} from "../src/file-name";

afterEach(() => cleanup());

/** The words a card shows, its no-break spaces read as spaces. */
const shown = (el: Element | null) => (el?.textContent ?? "").replace(/\u00a0/g, " ");

describe("a file's name", () => {
  test("its extension is the short tail after its last dot, never a hidden file's dot nor words", () => {
    expect(splitName("Proposta comercial 2027.pdf")).toEqual({ base: "Proposta comercial 2027", ext: ".pdf" });
    expect(splitName("backup.tar.gz")).toEqual({ base: "backup.tar", ext: ".gz" });
    expect(splitName(".env")).toEqual({ base: ".env", ext: "" });
    expect(splitName("notas")).toEqual({ base: "notas", ext: "" });
    expect(splitName("v1.final draft")).toEqual({ base: "v1.final draft", ext: "" });
    expect(splitName("relatorio.extensaolonga")).toEqual({ base: "relatorio.extensaolonga", ext: "" });
  });

  test("its type is the extension in capitals, nothing for a long one or none", () => {
    expect(fileType("orcamento-q1.xlsx")).toBe("XLSX");
    expect(fileType("foto.jpeg")).toBe("JPEG");
    expect(fileType("README")).toBe("");
    expect(fileType("dados.parquet")).toBe("");
  });

  test("whole, its last word keeps the extension in the piece that never parts", () => {
    expect(nameShape("A era dos agentes de IA começou_1080p_leve.mp4")).toEqual({
      head: "A era dos agentes de IA começou_1080p_",
      tail: "leve.mp4",
      cut: false,
    });
    expect(nameShape("orcamento-q1.xlsx")).toEqual({ head: "orcamento-", tail: "q1.xlsx", cut: false });
    expect(nameShape("IMG20241216.jpg")).toEqual({ head: "", tail: "IMG20241216.jpg", cut: false });
  });

  test("cut, it keeps about three fifths from its start, the rest from its end, and the extension whole", () => {
    const name = "acme-quarterly-planning-review-final-v12.pdf";
    expect(cutShape(name, 24)).toEqual({ head: "acme-quarterly", tail: "…final-v12.pdf", cut: true });
    // No separator is left hanging by the cut.
    expect(cutShape("Relatório trimestral do time.docx", 10).head).toBe("Relatór");
    expect(cutShape("Relatório trimestral do time.docx", 13)).toEqual({
      head: "Relatório",
      tail: "…time.docx",
      cut: true,
    });
    // Nothing kept but the extension.
    expect(cutShape(name, 0)).toEqual({ head: "", tail: "….pdf", cut: true });
    // Never more than one letter fewer than the name has.
    expect(cutRoom(name)).toBe("acme-quarterly-planning-review-final-v12".length - 1);
    const most = cutShape(name, 999);
    expect(`${most.head}${most.tail}`.replace("…", "").length).toBeLessThan(name.length);
  });

  test("a cut never splits a letter in two (an emoji in a name stays whole)", () => {
    const shape = cutShape("🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬.mov", 5);
    expect(`${shape.head}${shape.tail}`).toBe("🎬🎬🎬🎬…🎬.mov");
  });

  test("its head may break after a _ and a ., and before the tail", () => {
    expect(headParts("A era começou_1080p_")).toEqual(["A era começou_", null, "1080p_", null]);
    expect(headParts("Proposta comer")).toEqual(["Proposta comer", null]);
    expect(headParts("v1.2 final ")).toEqual(["v1.", null, "2 final ", null]);
    expect(headParts("")).toEqual([]);
  });

  test("what it is reads as one line of the facts it has, each in one piece, parting only before a ·", () => {
    expect(factsLine(["MP4", "11 MB", "1:24"])).toBe("MP4 ·\u00a011\u00a0MB ·\u00a01:24");
    expect(factsLine(["", null, "48 kB", undefined])).toBe("48\u00a0kB");
    expect(factsLine([])).toBe("");
  });
});

describe("ComposerFile", () => {
  test("a document shows its paper, its name and what it is: the type and the size", () => {
    render(
      <ComposerFile
        name="Proposta comercial 2027.pdf"
        detail="184 kB"
        status="done"
        removeLabel="Remover Proposta comercial 2027.pdf"
        onRemove={() => {}}
      />,
    );
    const card = document.querySelector(".ac-composer__file");
    expect(card?.querySelector(".ac-filepaper__type")?.textContent).toBe("PDF");
    expect(shown(card?.querySelector(".ac-composer__file-name") ?? null)).toBe("Proposta comercial 2027.pdf");
    expect(shown(card?.querySelector(".ac-composer__file-meta") ?? null)).toBe("PDF · 184 kB");
  });

  test("the × removes it, named with the file", () => {
    let removed = 0;
    render(<ComposerFile name="notas.txt" status="done" removeLabel="Remover notas.txt" onRemove={() => removed++} />);
    fireEvent.click(screen.getByRole("button", { name: "Remover notas.txt" }));
    expect(removed).toBe(1);
  });

  test("a picture shows a local thumbnail only, any other address its paper", () => {
    const { rerender } = render(
      <ComposerFile name="foto.png" preview="blob:local-1" status="done" removeLabel="Remover" onRemove={() => {}} />,
    );
    expect(document.querySelector(".ac-composer__file-pic img")?.getAttribute("src")).toBe("blob:local-1");
    rerender(
      <ComposerFile
        name="foto.png"
        preview="https://example.com/x.png"
        status="done"
        removeLabel="Remover"
        onRemove={() => {}}
      />,
    );
    expect(document.querySelector(".ac-composer__file-pic img")).toBeNull();
    expect(document.querySelector(".ac-filepaper__type")?.textContent).toBe("PNG");
  });

  test("a video takes its still from the local file, a moment in, and says the length it is given", () => {
    render(
      <ComposerFile
        name="demo.mp4"
        video="blob:local-2"
        length="1:24"
        detail="11 MB"
        status="done"
        removeLabel="Remover"
        onRemove={() => {}}
      />,
    );
    const still = document.querySelector(".ac-composer__file-pic video");
    expect(still?.getAttribute("src")).toBe("blob:local-2#t=0.001");
    expect(shown(document.querySelector(".ac-composer__file-meta"))).toBe("MP4 · 11 MB · 1:24");
  });

  test("a document's first page the app draws lies on its paper", () => {
    render(
      <ComposerFile
        name="contrato.pdf"
        page={<canvas data-testid="page" />}
        status="done"
        removeLabel="Remover"
        onRemove={() => {}}
      />,
    );
    expect(document.querySelector(".ac-filepaper__page [data-testid='page']")).not.toBeNull();
  });

  test("while it goes, words until the share sent is known, then a bar and the share", () => {
    const { rerender } = render(
      <ComposerFile
        name="video.mov"
        status="uploading"
        statusLabel="Enviando…"
        removeLabel="Remover"
        onRemove={() => {}}
      />,
    );
    expect(shown(document.querySelector(".ac-composer__file-meta"))).toBe("Enviando…");
    expect(document.querySelector(".ac-composer__file")?.getAttribute("aria-busy")).toBe("true");
    rerender(
      <ComposerFile
        name="video.mov"
        status="uploading"
        statusLabel="Enviando…"
        progress={0.08}
        removeLabel="Remover"
        onRemove={() => {}}
      />,
    );
    expect(screen.getByRole("progressbar", { name: "Enviando…" }).getAttribute("aria-valuenow")).toBe("8");
    expect(shown(document.querySelector(".ac-composer__file-meta"))).toBe("8%");
  });

  test("not sent, it says so and sends it again from its link, which names the file", () => {
    let again = 0;
    render(
      <ComposerFile
        name="orcamento.xlsx"
        status="failed"
        statusLabel="Não enviado"
        retryLabel="Tentar de novo"
        onRetry={() => again++}
        removeLabel="Remover orcamento.xlsx"
        onRemove={() => {}}
      />,
    );
    const meta = document.querySelector(".ac-composer__file-meta");
    expect(meta?.classList.contains("ac-composer__file-meta--failed")).toBe(true);
    expect(shown(meta)).toBe("Não enviadoTentar de novo");
    const retry = screen.getByRole("button", { name: "Tentar de novo" });
    const described = document.getElementById(retry.getAttribute("aria-describedby") ?? "");
    expect(shown(described)).toBe("orcamento.xlsx");
    fireEvent.click(retry);
    expect(again).toBe(1);
  });

  test("not sent and nothing to try again with: only the words", () => {
    render(
      <ComposerFile
        name="orcamento.xlsx"
        status="failed"
        statusLabel="Não enviado"
        removeLabel="Remover"
        onRemove={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(shown(document.querySelector(".ac-composer__file-meta"))).toBe("Não enviado");
  });
});

test("ComposerFiles holds the cards in a row that scrolls past three rows", () => {
  render(
    <ComposerFiles>
      <ComposerFile name="a.txt" status="done" removeLabel="Remover a.txt" onRemove={() => {}} />
      <ComposerFile name="b.txt" status="done" removeLabel="Remover b.txt" onRemove={() => {}} />
    </ComposerFiles>,
  );
  const box = document.querySelector(".ac-composer__files");
  expect(box?.hasAttribute("data-scrollfade")).toBe(true);
  expect(box?.querySelectorAll(":scope > .ac-composer__files-row > .ac-composer__file").length).toBe(2);
});

test("ComposerFiles slides to its end when files are added to it, never for its first ones nor one taken out", () => {
  const scrolled: { top?: number; left?: number }[] = [];
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
  HTMLElement.prototype.scrollTo = function scrollTo(to?: ScrollToOptions | number) {
    if (typeof to === "object") scrolled.push({ top: to.top, left: to.left });
  } as HTMLElement["scrollTo"];
  try {
    const card = (name: string) => (
      <ComposerFile key={name} name={name} status="done" removeLabel={`Remover ${name}`} onRemove={() => {}} />
    );
    const { rerender } = render(<ComposerFiles>{[card("a.txt")]}</ComposerFiles>);
    expect(scrolled).toEqual([]);
    rerender(<ComposerFiles>{[card("a.txt"), card("b.txt"), card("c.txt")]}</ComposerFiles>);
    // The box (its rows) and the row (its cards, sideways on a narrow touch screen), each to its end.
    expect(scrolled.length).toBe(2);
    expect(scrolled[0]?.top).toBeDefined();
    expect(scrolled[1]?.left).toBeDefined();
    rerender(<ComposerFiles>{[card("a.txt"), card("c.txt")]}</ComposerFiles>);
    expect(scrolled.length).toBe(2);
  } finally {
    if (own) Object.defineProperty(HTMLElement.prototype, "scrollTo", own);
    else delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  }
});

test("an address gives way in its middle: a host keeps its last two labels, an email its domain, words end-cut", () => {
  expect(addressParts("build-box.tail0abc.ts.net")).toEqual({ head: "build-box.tail0abc.", tail: "ts.net" });
  expect(addressParts("ana.souza@example.com")).toEqual({ head: "ana.souza", tail: "@example.com" });
  expect(addressParts("agents.some-very-long-company-name.example")).toEqual({
    head: "agents.some-very-long-company-name",
    tail: ".example",
  });
  expect(addressParts("Este computador")).toEqual({ head: "Este computador", tail: "" });
  expect(addressParts("box")).toEqual({ head: "box", tail: "" });
});
