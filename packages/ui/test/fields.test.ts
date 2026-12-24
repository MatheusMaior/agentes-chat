import { describe, expect, test } from "bun:test";

const read = (path: string) => Bun.file(new URL(path, import.meta.url).pathname).text();

/** CSS rules as [selector, body], comments removed. */
const rules = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    (m) => [(m[1] ?? "").trim(), m[2] ?? ""] as const,
  );

const FIELD =
  /ac-input|ac-select__trigger|ac-chipfield|ac-search|ac-option|ac-pill|ac-composer|textarea|input|\.field|segmented|\.pill\b/;
const INK_BORDER = /border(-[a-z]+)?(-color)?\s*:[^;]*var\(--ink\)/;

describe("fields are v2 (no black borders)", () => {
  for (const [name, path] of [
    ["packages/ui components.css", "../src/styles/components.css"],
    ["apps/web layout.css", "../../../apps/web/src/layout.css"],
  ] as const) {
    test(`${name}: inputs, selects, search, radio cards and pills never use an ink border`, async () => {
      const offending = rules(await read(path))
        .filter(([selector, body]) => FIELD.test(selector) && INK_BORDER.test(body))
        .map(([selector]) => selector);
      expect(offending).toEqual([]);
    });
  }
});
