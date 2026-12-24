import { expect, test } from "bun:test";
import { applyStyles, setupDom, styleOf } from "@agenteschat/ui/testing";

setupDom();

import { appCss } from "./app-css";

/** The boxes that hold what a person or an agent wrote, by the class their component gives them. */
const WRITTEN = {
  "a version's note": "ac-navcard",
  "a wiki version's note": "wiki-history__item",
  "how a request ended": "rq__result-line",
  "a toast": "ac-toast__text",
};

test("a word longer than its line breaks instead of running past its card", async () => {
  const unstyle = applyStyles(await appCss("pages/wiki.css", "components/request-card.css"));
  const breaks = (className = "") => {
    const box = document.createElement("div");
    box.className = className;
    document.body.replaceChildren(box);
    return /^(anywhere|break-word)$/.test(styleOf(box, "overflow-wrap"));
  };
  for (const [what, box] of Object.entries(WRITTEN)) expect([what, breaks(box)]).toEqual([what, true]);
  // Not the whole app: a word in an already squeezed box would break letter by letter.
  expect(breaks() || /^(anywhere|break-word)$/.test(styleOf(document.body, "overflow-wrap"))).toBe(false);
  document.body.replaceChildren();
  unstyle();
});
