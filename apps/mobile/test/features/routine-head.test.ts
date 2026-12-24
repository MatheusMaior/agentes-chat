import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { leadingMention, reminderOf, reminderWords } from "@agenteschat/client/lib/routines";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

describe("a reminder says itself on the same line", () => {
  test("its words lose the mentions they open with, in every look", () => {
    expect(reminderWords("@ana Sexta: vence o boleto do aluguel")).toBe("Sexta: vence o boleto do aluguel");
    expect(reminderWords("@ana @bruno.lima Revisar a página de preços")).toBe("Revisar a página de preços");
    // A mention inside the words stays; words that are only a mention stay whole.
    expect(reminderWords("Pedir para @ana revisar")).toBe("Pedir para @ana revisar");
    expect(reminderWords("@ana")).toBe("@ana");
    const row = src("features/chat/MessageRow.tsx");
    expect(row).toContain("const body = reminding && rowBody ? reminderWords(rowBody) : rowBody;");
  });

  test("the routine it comes from and whom it reminds, from the message", () => {
    const meta = {
      reminder: true,
      reminderFor: "u-1",
      routineId: "r-1",
      routine: { id: "r-1", name: "Sexta: vence o boleto", runId: "rr-1" },
    };
    expect(reminderOf(meta)).toEqual({ routineId: "r-1", forUserId: "u-1" });
    expect(reminderOf({ reminder: true, routineId: "r-2" })).toEqual({ routineId: "r-2", forUserId: null });
    expect(reminderOf({ reminder: true })).toEqual({ routineId: null, forUserId: null });
    // Someone the workspace no longer lists is named by the handle the words opened with.
    expect(leadingMention("@bruno.lima Revisar")).toBe("@bruno.lima");
    expect(leadingMention("Revisar")).toBeNull();
  });
});
