import { expect, test } from "bun:test";
import { ownLook } from "../src/web-looks";

test("a page a brain opens itself is told by its site alone, never its path, its query string or a sign-in in it", () => {
  const page = { name: "WebFetch", input: { url: "https://user:pw@guia.example.com/convite/abc?token=abc" } };
  expect(ownLook(page, false)).toEqual({ site: "guia.example.com", state: "open" });
  expect(ownLook({ ...page, result: { isError: true } }, true)).toEqual({ site: "guia.example.com", state: "failed" });
  expect(ownLook({ name: "Bash", input: { command: "curl https://guia.example.com" } }, true)).toBeNull();
});
