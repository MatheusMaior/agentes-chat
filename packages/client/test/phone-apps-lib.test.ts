import { expect, test } from "bun:test";
import { helpDocument } from "@agenteschat/i18n/help";
import { LOCALE_CODES } from "@agenteschat/i18n/locale";
import { phoneStores } from "../src/lib/phone-apps";

test("Google Play is offered on every server", () => {
  expect(phoneStores(false).map((s) => s.id)).toEqual(["googlePlay"]);
});

test("the iPhone beta is offered only on agentes.chat's own servers, first", () => {
  const stores = phoneStores(true);
  expect(stores.map((s) => s.id)).toEqual(["testFlight", "googlePlay"]);
  expect(stores[0]?.href).toStartWith("https://testflight.apple.com/join/");
});

test("the help says where to get them, in every language, with the same links", () => {
  for (const locale of LOCALE_CODES) {
    const page = JSON.stringify(helpDocument("overview", locale));
    for (const { href } of phoneStores(true))
      expect({ locale, has: page.includes(`](${href})`) }).toEqual({ locale, has: true });
  }
});
