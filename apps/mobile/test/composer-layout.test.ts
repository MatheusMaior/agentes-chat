import { expect, test } from "bun:test";
import { composerLayout, hintFits, hintWords, noteHint, recordingHintInset } from "../src/ui/composer-layout";

test("soft wraps move the controls below the text without changing the measured width", () => {
  for (const [inset, button] of [
    [8, 36],
    [6, 40],
  ] as const) {
    const inline = composerLayout("message", false, true, inset, button, 8);
    expect(inline).toEqual({ stacked: false, left: inset + button + 8, right: inset + button + 8 });
    expect(composerLayout("message", true, true, inset, button, 8)).toEqual({ ...inline, stacked: true });
  }
});

test("a hard break expands immediately and clearing restores the compact field", () => {
  expect(composerLayout("one\n", false, false, 8, 36, 8)).toEqual({ stacked: true, left: 16, right: 52 });
  for (const empty of ["", " \n"]) expect(composerLayout(empty, true, true, 8, 36, 8).stacked).toBe(false);
});

test("the hint says who the message goes to, unless that would be cut or the type is very large", () => {
  const whole = "Mensagem para Luma";
  expect(hintWords(whole, "Mensagem", { large: false, fits: true })).toBe(whole);
  expect(hintWords(whole, "Mensagem", { large: true, fits: true })).toBe("Mensagem");
  expect(hintWords(whole, "Mensagem", { large: false, fits: false })).toBe("Mensagem");
  expect(hintWords(whole, null, { large: true, fits: false })).toBe(whole);
});

test("before anyone knows whether it fits it says the short one: a long name is never shown cut, then taken away", () => {
  const whole = "Mensagem para Maria Fernanda";
  expect(hintFits(whole)).toBeUndefined();
  expect(hintWords(whole, "Mensagem", { large: false, fits: hintFits(whole) })).toBe("Mensagem");
  // Nothing shorter to say: the whole one, as it is.
  expect(hintWords(whole, null, { large: false, fits: undefined })).toBe(whole);
});

test("whether a hint fits is remembered: one line does, a second one is a cut", () => {
  expect(noteHint("Mensagem em ideias", 1)).toBe(true);
  expect(hintFits("Mensagem em ideias")).toBe(true);
  expect(noteHint("Mensagem em fornecedores-de-embalagem", 2)).toBe(false);
  expect(hintFits("Mensagem em fornecedores-de-embalagem")).toBe(false);
});

test("only a held recording on glass can put the hints over the field's last line, clear of the waveform", () => {
  const held = { glass: true, holding: true, tray: true };
  expect(recordingHintInset(52, held)).toEqual({ bottom: 52 });
  expect(recordingHintInset(52, { ...held, tray: false })).toBeNull();
  expect(recordingHintInset(52, { ...held, holding: false })).toBeNull();
  expect(recordingHintInset(52, { ...held, glass: false })).toBeNull();
});
