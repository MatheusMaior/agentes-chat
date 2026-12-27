import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Tasks, requests, reminders, routines, missions and dashboards: what the second pass over their screens fixed. */
const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");

describe("forms clear the keyboard on both systems and ask before changes go", () => {
  test("leaving with changes asks first; a save that took leaves without asking", () => {
    for (const file of [
      "issues/NewIssueForm.tsx",
      "dashboards/NewBoardScreen.tsx",
      "dashboards/BoardEditScreen.tsx",
      "dashboards/WidgetEditScreen.tsx",
      "dashboards/NewWidgetScreen.tsx",
      "dashboards/ShareScreen.tsx",
      "dashboards/OrganizeScreen.tsx",
      "routines/RoutineForm.tsx",
    ]) {
      const code = src(file);
      expect({ file, guard: code.includes("useUnsavedGuard("), leaves: code.includes("leave();") }).toEqual({
        file,
        guard: true,
        leaves: true,
      });
      expect({ file, own: code.includes("usePreventRemove") }).toEqual({ file, own: false });
    }
    // A routine's defaults filled in as its lists load are not the person's changes.
    const routine = src("routines/RoutineForm.tsx");
    expect(routine).toContain("const leave = useUnsavedGuard(touched);");
    expect(routine).toContain("if (!d.agentId && first) setD((x) => ({ ...x, agentId: first.id }));");
  });
});

describe("real steps, never content swapped in place", () => {
  test("a request's sheet refuses as the cards do: the system's alert on iOS, Cancelar never a drawn Voltar", () => {
    const sheet = src("approvals/ApprovalSheet.tsx");
    expect(sheet).toContain(
      'if (Platform.OS === "ios") promptRefusal(t, a, name, (why) => done("refuse", false, why));',
    );
    expect(sheet).not.toContain('t("mobile.common.back")');
    expect(sheet).toContain("onPress={startRefusing ? onClose : () => onRefusing(false)}");
    expect(src("approvals/parts.tsx")).toContain("promptRefusal(t, a, name, send);");
  });
});
