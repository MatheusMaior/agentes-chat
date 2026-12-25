import { describe, expect, test } from "bun:test";
import { accountDisplayName } from "../src/ai-accounts/name";

const account = {
  kind: "claude_code",
  label: "Claude 3",
  named: false,
  provider: null,
  plan: "team",
  email: "ana@example.com",
  ownerId: "u-ana",
};

describe("accountDisplayName", () => {
  test("an automatic name never shows: its owner reads its email with the plan", () => {
    expect(accountDisplayName(account, "u-ana")).toBe("ana@example.com · Team");
  });

  test("anyone else, or text anyone may read, gets its maker with the plan, never the email", () => {
    expect(accountDisplayName(account, "u-caio")).toBe("Claude · Team");
    expect(accountDisplayName(account)).toBe("Claude · Team");
    expect(accountDisplayName({ ...account, kind: "codex", label: "ChatGPT 2", plan: "plus" })).toBe("ChatGPT · Plus");
    expect(accountDisplayName({ ...account, label: "GLM Coding 2", provider: "zai", plan: null })).toBe("GLM Coding");
  });

  test("a name its owner gave it is kept, for everyone", () => {
    expect(accountDisplayName({ ...account, label: "Trabalho" }, "u-ana")).toBe("Trabalho · Team");
    expect(accountDisplayName({ ...account, label: "Trabalho" })).toBe("Trabalho · Team");
    expect(accountDisplayName({ ...account, label: "Claude 2", named: true })).toBe("Claude 2 · Team");
  });

  test("the plan once, and no email to fall back on", () => {
    // An older automatic name said the plan already.
    expect(accountDisplayName({ ...account, label: "Claude Max 2", plan: "max", email: null }, "u-ana")).toBe(
      "Claude · Max",
    );
    expect(accountDisplayName({ ...account, email: null, plan: null }, "u-ana")).toBe("Claude");
  });
});
