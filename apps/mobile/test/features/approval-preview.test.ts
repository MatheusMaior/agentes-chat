import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import {
  APPROVAL_STATES,
  messageOf,
  PREVIEW_AGENT_LONG,
  PREVIEW_AGENT_LONG_ROW,
  PREVIEW_AGENT_ROW,
  PREVIEW_APPROVALS,
  statesIn,
} from "../../src/features/preview/approval-states";
import { previewRows } from "../../src/features/preview/message-rows";
import {
  PREVIEW_THREAD_ANSWER,
  PREVIEW_THREAD_BACKGROUND,
  PREVIEW_THREAD_QUESTION,
} from "../../src/features/preview/thread-stand-in";
import { translator } from "./fixtures";

const app = (path: string) => readFileSync(join(import.meta.dir, "../../app", path), "utf8");

describe("the approval card's preview (preview/kit/approval)", () => {
  test("nine states in the order asked: three waiting, approved, refused, canceled, a long one, another's, several", () => {
    expect(APPROVAL_STATES.map((s) => [s.name, s.approval.status])).toEqual([
      ["1-waiting-own-tool", "pending"],
      ["2-waiting-connector", "pending"],
      ["3-waiting-bare-title", "pending"],
      ["4-approved", "approved"],
      ["5-refused", "refused"],
      ["6-cancelled", "canceled"],
      ["7-long", "pending"],
      ["8-waiting-someone-else", "pending"],
      ["9-several", "pending"],
    ]);
    // Each its own message, with no words: the card is the whole message, as an agent's request comes.
    for (const { approval, also } of APPROVAL_STATES) {
      const m = messageOf(approval);
      expect({ id: approval.id, body: m.body, meta: m.meta, author: m.author.type }).toEqual({
        id: approval.id,
        body: "",
        meta: { approvalId: approval.id },
        author: "agent",
      });
      expect(approval.messageId).toBe(m.id);
      // The requests asked later join its card: the same message, asked after it.
      for (const later of also ?? []) {
        expect([later.id, later.messageId]).toEqual([later.id, m.id]);
        expect(later.createdAt > approval.createdAt).toBe(true);
      }
    }
    expect(PREVIEW_APPROVALS).toHaveLength(11);
    // Another agent's, decided by someone else: the reader can't decide it, and it says who does.
    const other = APPROVAL_STATES.find((s) => s.name === "8-waiting-someone-else")?.approval;
    expect([other?.agentId, other?.canDecide]).toEqual([PREVIEW_AGENT_LONG, false]);
    expect(other?.approvers?.label).toBe("Rui, João e Marina");
    expect(PREVIEW_AGENT_LONG_ROW.name.length).toBeGreaterThan(PREVIEW_AGENT_ROW.name.length * 5);
    // The decided ones were decided an hour after they were asked, as the screenshot's card.
    for (const { approval } of APPROVAL_STATES.filter((s) => s.approval.status !== "pending"))
      expect(new Date(approval.decidedAt ?? "").getTime() - new Date(approval.createdAt).getTime()).toBe(3600_000);
  });

  test("the requests are the real kinds: the app's own tool, a connector's change, the agent's own request", async () => {
    const pt = await translator("pt-BR");
    const [own, connector, asked] = APPROVAL_STATES.map((s) => s.approval);
    expect(own?.connector ?? null).toBeNull();
    expect(approvalTitle(pt, own ?? ({} as never))).toBe("Executar um comando");
    expect(connector?.connector).toBe("github");
    expect(approvalTitle(pt, connector ?? ({} as never))).toBe("Atualizar a descrição do PR #128");
    // `request_approval` (ADR 0126): the agent's summary is the server's title, its details what it will do.
    expect(asked?.tool).toBe("request_approval");
    expect(asked?.params).toEqual({ summary: asked?.title, details: asked?.detail });
  });

  test("?s= draws a range of them, numbered from 1; anything else draws all", () => {
    const names = (s?: string) => statesIn(s).map((x) => x.name.split("-")[0]);
    expect(names("1-3")).toEqual(["1", "2", "3"]);
    expect(names("4-7")).toEqual(["4", "5", "6", "7"]);
    expect(names("8-9")).toEqual(["8", "9"]);
    expect(names("6")).toEqual(["6"]);
    expect(names("5-12")).toEqual(["5", "6", "7", "8", "9"]);
    for (const all of [undefined, "", "x", "12", "3-1"]) expect(names(all)).toHaveLength(9);
  });

  test("drawn by the conversation's own rows, on a cache of its own, walking a step per card", () => {
    const screen = app("preview/kit/approval.tsx");
    const rows = previewRows(
      statesIn("4-6").map((s) => messageOf(s.approval)),
      "bubbles",
    );
    expect(rows.map((row) => row.run)).toEqual(["start", "mid", "end"]);
    const answers = previewRows([PREVIEW_THREAD_QUESTION, PREVIEW_THREAD_BACKGROUND, PREVIEW_THREAD_ANSWER], "bubbles");
    expect(answers.map((row) => row.run)).toEqual(["solo", "start", "end"]);
    expect(answers.at(-1)?.above?.id).toBe(PREVIEW_THREAD_BACKGROUND.id);
    expect(screen).toContain("const look = useConversationLook(false, undefined, PREVIEW_CHANNEL);");
    // Every request in its cache, those joining a card too, and both agents and the people they wait on.
    expect(screen).toContain("const approvals = PREVIEW_APPROVALS;");
    expect(screen).toContain("cache.setQueryData(keys.agents(orgId), [PREVIEW_AGENT_ROW, PREVIEW_AGENT_LONG_ROW]);");
    expect(screen).toContain("cache.setQueryData(keys.members(orgId), [PREVIEW_MEMBER, PREVIEW_OTHER_MEMBER]);");
    for (const piece of [
      "<QueryClientProvider client={cache}>",
      "<ApiProvider client={api}>",
      "<WorkspaceRowData>",
      "<ConversationRowData channelId={PREVIEW_CHANNEL}>",
      "<AskStoreProvider store={asks}>",
      "<RowLookContext.Provider value={look}>",
    ])
      expect({ piece, there: screen.includes(piece) }).toEqual({ piece, there: true });
    // The bar's room on top as the conversation's list keeps it, each card scrolled to where the first stands.
    expect(screen).toContain("paddingTop: headerHeight + 8");
    expect(screen).toContain('{ name: "done", ms: 0 }');
    expect(screen).toContain("scroll.current?.scrollTo({ y: Math.max(0, at - start), animated: false });");
    // Only in measuring builds: the kit's stack leaves for the app's start in any other.
    const kit = app("preview/kit/_layout.tsx");
    expect(kit).toContain('<Stack.Screen name="approval" options={page} />');
    expect(kit).toContain('return PERF_BENCH ? <KitStack /> : <LandOn href="/" />;');
  });
});
