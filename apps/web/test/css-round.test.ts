import { expect, test } from "bun:test";
import { files, read } from "./ratchet";

/** `css` without its comments and without what applies only where the browser knows `round()`. */
function whereRoundIsUnknown(css: string) {
  let text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let at = text.search(/@supports[^{]*\bround\(/); at >= 0; at = text.search(/@supports[^{]*\bround\(/)) {
    let end = text.indexOf("{", at);
    for (let depth = 0; end < text.length; end++) {
      if (text[end] === "{") depth++;
      else if (text[end] === "}" && --depth === 0) break;
    }
    text = text.slice(0, at) + text.slice(end + 1);
  }
  return text;
}

test("round() is used only inside an @supports that asks for it", () => {
  // With a var() beside it, a browser that doesn't know round() drops the whole property, the value declared before it
  // too: a bar measured with it fills its column.
  const using = ["apps/web", "apps/desktop", "packages/ui"]
    .flatMap((dir) => files(`${dir}/src/**/*.css`))
    .filter((path) => /\bround\(/.test(read(path)));
  expect(using.length).toBeGreaterThan(0);
  expect(using.filter((path) => /\bround\(/.test(whereRoundIsUnknown(read(path))))).toEqual([]);
});
