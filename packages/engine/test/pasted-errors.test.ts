import { expect, test } from "bun:test";
import { pastedSentence } from "../src/pasted-errors";

const ERROR =
  "Failed: File not found from here: 42. Nobody is behind this run (a routine or a scheduled run), so you open only this conversation's files.";

test("a message that repeats a tool's error word for word is caught, whatever its spacing or case", () => {
  expect(pastedSentence(`Resultado: ${ERROR.toUpperCase()}`, [ERROR])).toBe(
    "Nobody is behind this run (a routine or a scheduled run), so you open only this conversation's files.",
  );
  expect(
    pastedSentence(
      "Nobody is behind   this run (a routine or a scheduled run),\nso you open only this conversation's files.",
      [ERROR],
    ),
  ).not.toBeNull();
});

test("its own words, or short phrases anyone writes, pass", () => {
  expect(pastedSentence("Não consegui abrir a planilha: ela é privada. Compartilhe-a comigo.", [ERROR])).toBeNull();
  expect(pastedSentence("Not allowed. Unknown tool x.", ["Not allowed.", "Unknown tool x."])).toBeNull();
});
