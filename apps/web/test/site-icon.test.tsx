import { afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { readFileSync } from "node:fs";
// @ts-expect-error @babel/core ships no types
import { transformSync } from "@babel/core";
import { act, cleanup, render } from "@testing-library/react";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import { plugin } from "bun";
import { SiteIcon } from "@/components/browser/SiteIcon";

// The public suffix list, which the tile loads apart from the first screen.
beforeAll(async () => {
  await import("@agenteschat/adapters/site-domain");
  await Bun.sleep(1);
});
// happy-dom loads no picture, so each one reads as done with no size, as a failed one does: here they are on their way.
let complete: PropertyDescriptor | undefined;
const loading = (done: boolean) =>
  Object.defineProperty(window.HTMLImageElement.prototype, "complete", { configurable: true, get: () => done });
beforeEach(() => {
  complete = Object.getOwnPropertyDescriptor(window.HTMLImageElement.prototype, "complete");
  loading(false);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  if (complete) Object.defineProperty(window.HTMLImageElement.prototype, "complete", complete);
});

const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
const fail = (img: Element) => act(() => void img.dispatchEvent(new Event("error")));

test("an icon the server is still fetching: the fallback, never a broken picture, then the icon once it is there", async () => {
  jest.useFakeTimers();
  const { container } = render(<SiteIcon host="www.example.net" fallback={<i className="globe" />} />);
  const img = () => container.querySelector("img");
  expect(img()?.getAttribute("src")).toBe("/api/site-icons/example.net.webp");

  await fail(img() as Element);
  expect(img()).toBeNull();
  expect(container.querySelector(".globe")).not.toBeNull();

  // Asked again a little later: the server has it now.
  await wait(1_900);
  expect(img()).toBeNull();
  await wait(200);
  expect(img()?.getAttribute("src")).toBe("/api/site-icons/example.net.webp");
  await act(() => void (img() as Element).dispatchEvent(new Event("load")));
  expect(img()).not.toBeNull();
  expect(container.querySelector(".globe")).toBeNull();
});

test("a site with no icon: two more asks, then its letter for good", async () => {
  jest.useFakeTimers();
  const { container } = render(<SiteIcon host="shop.example.org" />);
  const img = () => container.querySelector("img");
  const letter = () => container.querySelector(".brw-site-icon--letter")?.textContent;

  await fail(img() as Element);
  expect(letter()).toBe("s");
  await wait(2_000);
  await fail(img() as Element);
  expect(letter()).toBe("s");
  await wait(6_000);
  await fail(img() as Element);
  await wait(60_000);
  expect(img()).toBeNull();
  expect(letter()).toBe("s");
});

test("an icon that failed before React put it on the page: the fallback all the same, never a broken picture", () => {
  // Done with no size: its error came while the conversation was drawn in the background, and React dropped it.
  loading(true);
  const { container } = render(<SiteIcon host="news.example.co.uk" fallback={<i className="globe" />} />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector(".globe")).not.toBeNull();
});

test("as built: a site whose icon isn't there yet stops asking, then asks again", async () => {
  jest.useFakeTimers();
  // The React Compiler (vite.config.ts) once kept the first answer for good: an empty tile, never a letter nor an icon.
  const path = new URL("../../../packages/client/src/lib/site-icons.ts", import.meta.url).pathname;
  const compiled: string = transformSync(readFileSync(path, "utf8"), {
    filename: path,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript"] },
    presets: [reactCompilerPreset().preset],
  }).code;
  const contents = compiled.replace(/from "(react[^"]*)"/g, (_, from) => `from "${require.resolve(from)}"`);
  plugin({ name: "as built", setup: (b) => void b.module("site-icons-as-built", () => ({ contents, loader: "ts" })) });
  const name = "site-icons-as-built";
  const { useSiteIconRetry }: typeof import("@agenteschat/client/lib/site-icons") = await import(name);
  function Tile() {
    const { waiting, missed } = useSiteIconRetry("example.edu");
    return waiting ? <i>letter</i> : <button type="button" onClick={missed} />;
  }
  const { container } = render(<Tile />);
  await act(() => void container.querySelector("button")?.click());
  expect(container.textContent).toBe("letter");
  await wait(2_000);
  expect(container.querySelector("button")).not.toBeNull();
});
