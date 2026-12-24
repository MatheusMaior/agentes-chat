import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(import.meta.dir, "..", "..", "src", path), "utf8");

describe("a long text field never cuts what is pasted or dictated", () => {
  test.each([
    "features/blocks/ChoicesCard.tsx",
    "features/chat/cards.tsx",
    "features/browser/useFinishHandoff.tsx",
    "features/browser/HandoffCard.tsx",
    "features/settings/GeneralScreen.tsx",
    "features/right-hand/Approvals.tsx",
    "features/agents/AgentProfileScreen.tsx",
    "features/agents/AgentEditScreen.tsx",
    "features/agents/NewAgentScreen.tsx",
    "features/issues/NewIssueForm.tsx",
    // Recado no e-mail, pushed over Convidar pessoas.
    "features/members/InvitePickers.tsx",
    "features/members/SuggestPerson.tsx",
    "features/members/JoinRequestsScreen.tsx",
    "features/routines/RoutineForm.tsx",
  ])("%s gives its multi-line field a limit, never a native cut", (file) => {
    const source = read(file);
    expect(source).toMatch(/limit=\{/);
    for (const field of source.matchAll(/<(?:TextArea|PromptForm)\b[\s\S]*?\/>/g))
      if (/limit=\{/.test(field[0])) expect(field[0]).not.toContain("maxLength");
    expect(source).not.toMatch(/\.slice\(0, NOTE_MAX\)/);
  });
});
