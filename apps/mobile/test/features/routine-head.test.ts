import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { leadingMention, reminderOf, reminderWords } from "@agenteschat/client/lib/routines";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

// What a routine left and a reminder say themselves on the name's line, quiet as a done reply's work there (ADR 0273,
// addendum of 2026-12-14, the second round): no head of their own over the words any more.
describe("a routine's message says itself on its name's line", () => {
  test('its mark and name open the routine, and "Ver relatório" after them unfolds the report', () => {
    const row = src("features/chat/MessageRow.tsx");
    expect(row).not.toContain("RoutineHead");
    expect(row).toContain('<Tag icon="clock" label={name} onPress={onOpen} hint={t("channel.routineTagTip")} />');
    expect(row).toContain('t(report.open ? "channel.routineReportHide" : "channel.routineReport")');
    expect(row).toContain("accessibilityState={{ expanded: report.open }}");
    expect(row).toContain("report={report ? { open: reportOpen, onToggle: toggleReport } : null}");
  });

  test("in every look: a DM's bubbles, which name nobody, show the name's line for it", () => {
    const row = src("features/chat/MessageRow.tsx");
    expect(row).toMatch(/const tagged = Boolean\([^;]*\breminder \|\| routine\b/);
    expect(row).toContain("const nameLine = !grouped && !(bubbled && !look.names && !tagged);");
    // Every note on that line is quiet: faint, regular words and no plate, the words on the name's baseline and the
    // icon on their line's middle.
    expect(row).toContain('<Text variant="footnote" tone="faint" numberOfLines={1} style={styles.tagWords}>');
    expect(row).toContain('tag: { flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 1 },');
    expect(row).toContain('tagWords: { flexShrink: 1, alignSelf: "baseline" },');
    expect(row).toContain('notes: { flexDirection: "row", alignItems: "baseline", gap: SPACE[1], flexShrink: 1 },');
    expect(row).toContain('tagPress: { flexShrink: 1, maxWidth: "100%" },');
  });
});

describe("a reminder says itself on the same line", () => {
  test('"Lembrete", opening its routine when it has one, then whom it is for', () => {
    const row = src("features/chat/MessageRow.tsx");
    expect(row).toContain("onOpen={reminderRoutine ? () => router.push(routineHref(reminderRoutine)) : null}");
    expect(row).toContain(
      'forName={remindsMe ? null : reminds || leadingMention(rowBody) || t("channel.unknownPerson")}',
    );
    expect(row).toContain('forName ? t("channel.reminderFor", { name: forName }) : t("channel.reminderForYou")');
  });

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
