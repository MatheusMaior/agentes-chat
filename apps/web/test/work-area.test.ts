import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { watchSheets } from "@/lib/work-area";

setupDom();

test("the work sheet follows direct surfaces, including Activity visibility and the last frame of an exit", async () => {
  const pages = document.createElement("div");
  const column = document.createElement("aside");
  column.className = "members-side";
  pages.append(column);
  const stop = watchSheets(pages);
  expect(pages.hasAttribute("data-side-column")).toBe(true);

  const copy = column.cloneNode() as HTMLElement;
  copy.dataset.leaving = "";
  pages.append(copy);
  column.style.setProperty("display", "none", "important");
  await Promise.resolve();
  expect(pages.hasAttribute("data-side-column")).toBe(true);
  copy.remove();
  await Promise.resolve();
  expect(pages.hasAttribute("data-side-column")).toBe(false);

  const code = document.createElement("main");
  code.className = "code-page";
  code.append(column.cloneNode());
  pages.append(code);
  await Promise.resolve();
  expect(pages.hasAttribute("data-code-page")).toBe(true);
  expect(pages.hasAttribute("data-side-column")).toBe(false);

  code.remove();
  column.style.removeProperty("display");
  await Promise.resolve();
  expect(pages.hasAttribute("data-code-page")).toBe(false);
  expect(pages.hasAttribute("data-side-column")).toBe(true);
  stop?.();
});
