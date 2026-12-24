import { describe, expect, test } from "bun:test";
import "../app-state";
import { profileFormats } from "../../src/features/agents/logic";

describe("an agent's profile", () => {
  test("its money and month formatters are built once per language, not per render", () => {
    const pt = profileFormats("pt-BR");
    const en = profileFormats("en");
    expect(profileFormats("pt-BR").money).toBe(pt.money);
    expect(profileFormats("pt-BR").month).toBe(pt.month);
    expect(pt.money).not.toBe(en.money);
    expect(pt.month.format(Date.UTC(2026, 9, 1))).toBe("outubro");
    expect(en.month.format(Date.UTC(2026, 9, 1))).toBe("October");
  });
});
