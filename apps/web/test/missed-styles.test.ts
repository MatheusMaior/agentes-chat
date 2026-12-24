import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { askStylesAgain } from "../src/lib/missed-styles";

const online = (value: boolean) => Object.defineProperty(navigator, "onLine", { configurable: true, value });
// The test DOM fetches no stylesheet: it answers each as loaded, and the errors are the test's.
let settings: { handleDisabledFileLoadingAsSuccess: boolean };
beforeAll(() => {
  settings = (window as unknown as { happyDOM: { settings: typeof settings } }).happyDOM.settings;
  settings.handleDisabledFileLoadingAsSuccess = true;
});
afterAll(() => {
  settings.handleDisabledFileLoadingAsSuccess = false;
});
let stop = () => {};
afterEach(() => {
  stop();
  Reflect.deleteProperty(navigator, "onLine");
  document.head.innerHTML = "";
});

const sheet = (href: string) => {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.setAttribute("href", href);
  return link;
};

test("a stylesheet the connection cut is asked again, in its place, once the connection is back", () => {
  stop = askStylesAgain();
  const [before, cut, after] = [sheet("/assets/a.css"), sheet("/assets/b.css"), sheet("/assets/c.css")];
  document.head.append(before, cut, after);
  online(false);
  cut.dispatchEvent(new Event("error"));
  window.dispatchEvent(new Event("online"));
  // Still offline: nothing is asked.
  expect(cut.isConnected).toBe(true);

  online(true);
  window.dispatchEvent(new Event("online"));
  const now = [...document.head.querySelectorAll("link")];
  expect(now.map((link) => link.getAttribute("href"))).toEqual(["/assets/a.css", "/assets/b.css", "/assets/c.css"]);
  expect(now[0]).toBe(before);
  expect(now[1]).not.toBe(cut);
  expect(now[2]).toBe(after);
});

test("one the server no longer has is given up", () => {
  stop = askStylesAgain();
  online(true);
  document.head.append(sheet("/assets/gone.css"));
  const link = () => document.head.querySelector("link") as HTMLLinkElement;
  for (let i = 0; i < 4; i++) {
    const tried = link();
    tried.dispatchEvent(new Event("error"));
    window.dispatchEvent(new Event("online"));
    expect(link()).not.toBe(tried);
  }
  const last = link();
  last.dispatchEvent(new Event("error"));
  window.dispatchEvent(new Event("online"));
  expect(link()).toBe(last);
});
