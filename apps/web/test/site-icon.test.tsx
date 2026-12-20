import { afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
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
