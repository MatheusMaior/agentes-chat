import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { copyPillAddresses, withPillAddresses } from "@/chat/link-pill-copy";
import { MessageBody } from "@/chat/MessageBody";
import { createI18n } from "@/i18n";
import { createFakeApi } from "./fake-api";
import { renderPage } from "./render";

beforeAll(() => createI18n("pt-BR"));
afterEach(() => cleanup());

const PR = "https://github.com/agentes-chat/agentes.chat/pull/148";
const body = (text: string) => render(<MessageBody body={text} />).container;
const anchor = (el: Element) => el.querySelector("a") as HTMLAnchorElement;

describe("a bare address of a known service", () => {
  test("is a pill: the logo and a short label, still an ordinary link to the full address", () => {
    const a = anchor(body(`Abri o ${PR} para revisão.`));
    expect(a.className).toContain("channel-ref");
    expect(a.textContent).toBe("agentes.chat #148");
    expect(a.getAttribute("href")).toBe(PR);
    expect(a.getAttribute("title")).toBe(PR);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.tagName).toBe("A");
    expect((a.querySelector(".link-pill__mark") as HTMLElement).style.getPropertyValue("--connector-icon")).toContain(
      "/connectors/github.svg",
    );
  });

  test("a pull request and an issue tell which they are by icon, and to a screen reader by name", () => {
    const pull = anchor(body(PR));
    const issue = anchor(body("https://github.com/agentes-chat/agentes.chat/issues/148"));
    expect(pull.querySelector("svg")?.innerHTML).not.toBe(issue.querySelector("svg")?.innerHTML);
    expect(pull.getAttribute("aria-label")).toBe("GitHub Pull request agentes.chat #148");
    expect(issue.getAttribute("aria-label")).toBe("GitHub Issue agentes.chat #148");
  });

  test("with no title in the address, a word in the reader's language", () => {
    expect(anchor(body("https://docs.google.com/document/d/1AbC/edit")).textContent).toBe("Documento");
  });

  test("inside bold, a list and a table too", () => {
    const el = body(`**${PR}**\n\n- ${PR}\n\n| a |\n| --- |\n| ${PR} |`);
    expect(el.querySelectorAll("strong a.link-pill, li a.link-pill, td a.link-pill")).toHaveLength(3);
  });

  test("a link with its own words stays as written", () => {
    const own = anchor(body(`[o PR de ontem](${PR})`));
    expect(own.textContent).toBe("o PR de ontem");
    expect(own.className).toBe("ac-link");
  });

  test("any other site's address is its pill: its icon from this server, a few words, a link to the full address", async () => {
    // The public suffix list, which the tile loads apart from the first screen.
    await Bun.sleep(5);
    // happy-dom loads no picture, so each one reads as done with no size, as a failed one does: this one is on its way.
    const images = window.HTMLImageElement.prototype;
    const complete = Object.getOwnPropertyDescriptor(images, "complete");
    Object.defineProperty(images, "complete", { configurable: true, get: () => false });
    const href = "https://shop.example.com/a/pull/1";
    const site = anchor(body(href));
    if (complete) Object.defineProperty(images, "complete", complete);
    expect(site.textContent).toBe("shop.example.com/a/…");
    expect(site.className).toBe("channel-ref link-pill link-pill--site");
    expect(site.getAttribute("href")).toBe(href);
    expect(site.getAttribute("title")).toBe(href);
    expect(site.getAttribute("target")).toBe("_blank");
    // By its registrable domain alone, never from the site itself.
    const img = site.querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/api/site-icons/example.com.webp");
    // None there: the globe, in the same place.
    await act(async () => {
      img.dispatchEvent(new Event("error"));
    });
    expect(site.querySelector("img")).toBeNull();
    expect(site.querySelector(".link-pill__globe svg")).not.toBeNull();
    // A name under no public suffix has no site: the globe at once.
    expect(anchor(body("https://intranet.corp/a")).querySelector(".link-pill__globe svg")).not.toBeNull();
  });

  test("a link whose words are another address stays as written, with no pill inside it", () => {
    const el = body(`[${PR}](https://github.com/agentes-chat/agentes.chat/pull/9)`);
    expect(el.querySelector(".link-pill")).toBeNull();
    expect(el.textContent).toContain(PR);
  });

  test("written as its own link's words, it is still a bare address", () => {
    expect(anchor(body(`[${PR}](${PR})`)).textContent).toBe("agentes.chat #148");
  });

  test("inside code it stays code", () => {
    expect(body(`\`${PR}\``).querySelector("a")).toBeNull();
  });
});

describe("copying a selection with a pill", () => {
  const one = (text: string, href: string, skip = 0) => ({ text, href, skip });

  test("each pill's words become its address, in order", () => {
    const pills = [
      one("agentes.chat #1", "https://github.com/a/agentes.chat/pull/1"),
      one("agentes.chat #2", "https://github.com/a/agentes.chat/pull/2"),
    ];
    expect(withPillAddresses("ver agentes.chat #1 e agentes.chat #2.", pills)).toBe(
      "ver https://github.com/a/agentes.chat/pull/1 e https://github.com/a/agentes.chat/pull/2.",
    );
  });

  test("the same words written before a pill stay", () => {
    const doc = "https://docs.google.com/document/d/1/edit";
    expect(withPillAddresses("Documento: Documento", [one("Documento", doc, 1)])).toBe(`Documento: ${doc}`);
  });

  const copied = (selected: Node, target?: Element) => {
    const set: string[] = [];
    const prevented: boolean[] = [];
    const selection = document.getSelection() as Selection;
    selection.selectAllChildren(selected);
    copyPillAddresses({
      clipboardData: { setData: (_kind: string, text: string) => set.push(text) },
      preventDefault: () => prevented.push(true),
      target: target ?? document.body,
    } as unknown as ClipboardEvent);
    selection.removeAllRanges();
    return { set, prevented };
  };

  test("the copy event takes the address; with no pill selected the browser copies as usual", () => {
    const el = body(`Abri o ${PR} hoje.`);
    expect(copied(el).set.join("")).toContain(PR);
    const other = render(<p>Só texto</p>).container;
    expect(copied(other).prevented).toHaveLength(0);
  });

  test("a field's own text is left to the browser", () => {
    const el = body(PR);
    const field = document.createElement("textarea");
    expect(copied(el, field).prevented).toHaveLength(0);
  });

  test("copied in the app, the clipboard has the address", async () => {
    await renderPage(<MessageBody body={`Abri o ${PR} hoje.`} />, { api: createFakeApi() });
    const words = anchor(document.body).parentElement as HTMLElement;
    const clipboard = new Map<string, string>();
    const selection = document.getSelection() as Selection;
    selection.selectAllChildren(words);
    fireEvent.copy(words, { clipboardData: { setData: (kind: string, text: string) => clipboard.set(kind, text) } });
    selection.removeAllRanges();
    expect(clipboard.get("text/plain")).toBe(`Abri o ${PR} hoje.`);
  });
});
