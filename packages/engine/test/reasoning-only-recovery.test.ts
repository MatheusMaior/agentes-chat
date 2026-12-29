import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import type { ContentBlock, ModelRequest } from "@agenteschat/providers";
import {
  ANSWER_NUDGE,
  appendContinuationText,
  drainOutbox,
  insertMessage,
  postPersonMessage,
  queueOnRun,
  REASONING_ONLY_RECOVERY_NUDGE,
  type ToolSource,
} from "../src";
import { type Fixture, setup } from "./fixtures";

// PGlite setup on a slow machine.
setDefaultTimeout(30_000);

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const fixture = () => {
  if (!f) throw new Error("fixture not initialized");
  return f;
};

const agentMessages = async () =>
  (await fixture().db.select().from(schema.messages)).filter((m) => m.authorType === "agent").map((m) => m.body);
const allRuns = async () => fixture().db.select().from(schema.agentRuns);
const runSteps = async (runId: string) =>
  fixture().db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, runId));

const textBlocksOfLastUser = (req: ModelRequest): string[] => {
  const last = req.messages.at(-1);
  if (last?.role !== "user") return [];
  if (typeof last.content === "string") return [last.content];
  return last.content.flatMap((b) => (b.type === "text" ? [b.text] : []));
};

const toolResultsOfLastUser = (req: ModelRequest) => {
  const last = req.messages.at(-1);
  if (last?.role !== "user" || typeof last.content === "string") return [];
  return last.content.filter((b) => b.type === "tool_result");
};

describe("reasoning-only reply recovery after tool calls", () => {
  test("(a) recovers in one turn while preserving history, tool results, and concurrent user message without stacking nudges", async () => {
    const fetchTicket: ToolSource = {
      name: "tickets",
      tools: async () => [
        {
          name: "fetch_ticket",
          description: "Fetch a fictional support ticket",
          scope: "",
          inputSchema: { type: "object", properties: { id: { type: "string" } } },
          execute: async (_input, ctx) => {
            const current = fixture();
            const concurrent = await insertMessage(ctx.db, {
              orgId: current.org.id,
              channelId: current.general.id,
              author: { type: "person", userId: current.owner.id },
              body: "Inclui tambem o prazo estimado.",
            });
            await queueOnRun(ctx.db, ctx.runId, concurrent.id);
            return { content: "TICKET-42: status=open, eta=2d" };
          },
        },
      ],
    };

    f = await setup({
      toolSources: [fetchTicket],
      reply: (_req, call) => {
        if (call === 1) return { chunks: [], toolUses: [{ name: "fetch_ticket", input: { id: "TICKET-42" } }] };
        if (call === 2) return { chunks: [], reasoningOnly: true, stopReason: "end_turn" };
        return { chunks: ["Chamado TICKET-42 está aberto com prazo estimado de 2 dias."] };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev consulte o chamado TICKET-42",
    });
    await drainOutbox(f.db, f.handlers);

    expect(await agentMessages()).toEqual(["Chamado TICKET-42 está aberto com prazo estimado de 2 dias."]);
    expect(f.provider.calls.length).toBe(3);

    const recoveryReq = f.provider.calls[2]?.request as ModelRequest;
    // History, tool result, and concurrent user message are all preserved.
    expect(recoveryReq.messages.some((m) => m.role === "assistant")).toBe(true);
    expect(toolResultsOfLastUser(recoveryReq)).toHaveLength(1);
    expect(toolResultsOfLastUser(recoveryReq)[0]?.content).toContain("TICKET-42: status=open, eta=2d");
    const lastTexts = textBlocksOfLastUser(recoveryReq);
    expect(lastTexts.some((t) => t.includes("Inclui tambem o prazo estimado."))).toBe(true);
    // Single recovery instruction, never stacked, and tools withheld on recovery turn.
    expect(lastTexts.filter((t) => t.includes(REASONING_ONLY_RECOVERY_NUDGE))).toHaveLength(1);
    expect(recoveryReq.tools).toBeUndefined();

    const runs = await allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("done");
    const steps = await runSteps(runs[0]?.id ?? "");
    expect(
      steps.some((s) => s.kind === "context" && (s.data.reasoningOnlyRecovery as { attempt?: number })?.attempt === 1),
    ).toBe(true);
  });

  test("(b) fails explicitly without restarting the run when the single recovery attempt is exhausted", async () => {
    const fetchTicket: ToolSource = {
      name: "tickets",
      tools: async () => [
        {
          name: "fetch_ticket",
          description: "Fetch a fictional support ticket",
          scope: "",
          inputSchema: { type: "object" },
          execute: async () => ({ content: "TICKET-99: status=pending" }),
        },
      ],
    };

    f = await setup({
      toolSources: [fetchTicket],
      reply: (_req, call) => {
        if (call === 1) return { chunks: [], toolUses: [{ name: "fetch_ticket", input: {} }] };
        return { chunks: [], reasoningOnly: true, stopReason: "end_turn" };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev consulte o chamado TICKET-99",
    });
    await drainOutbox(f.db, f.handlers);

    expect(await agentMessages()).toEqual([]);
    // 1 tool turn + 1 reasoning-only turn + 1 recovery turn = 3 calls total (never 2 recoveries).
    expect(f.provider.calls.length).toBe(3);

    const recoveryReq = f.provider.calls[2]?.request as ModelRequest;
    expect(toolResultsOfLastUser(recoveryReq)).toHaveLength(1);
    expect(textBlocksOfLastUser(recoveryReq).filter((t) => t.includes(REASONING_ONLY_RECOVERY_NUDGE))).toHaveLength(1);

    const runs = await allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("failed");
    expect(runs[0]?.error).toBe("empty_reply");
    const steps = await runSteps(runs[0]?.id ?? "");
    expect(
      steps.some(
        (s) => s.kind === "context" && (s.data.reasoningOnlyRecovery as { exhausted?: boolean })?.exhausted === true,
      ),
    ).toBe(true);
  });

  test("(c) prevents repeating an effectful tool call during recovery (toolCalls === 1, single execution)", async () => {
    let effectExecutions = 0;
    const createOrder: ToolSource = {
      name: "orders",
      tools: async () => [
        {
          name: "create_demo_order",
          description: "Create a fictional demo order with side effect",
          scope: "",
          mutates: true,
          inputSchema: { type: "object", properties: { code: { type: "string" } } },
          execute: async () => {
            effectExecutions++;
            return { content: `order-created-${effectExecutions}` };
          },
        },
      ],
    };

    f = await setup({
      toolSources: [createOrder],
      reply: (_req, call) => {
        if (call === 1) return { chunks: [], toolUses: [{ name: "create_demo_order", input: { code: "DEMO-001" } }] };
        if (call === 2) return { chunks: [], reasoningOnly: true, stopReason: "end_turn" };
        // Even if the model attempts to re-emit the effectful tool call on the recovery turn, it must not execute.
        return { chunks: [], toolUses: [{ name: "create_demo_order", input: { code: "DEMO-001" } }] };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev crie o pedido DEMO-001",
    });
    await drainOutbox(f.db, f.handlers);

    expect(effectExecutions).toBe(1);
    expect(f.provider.calls.length).toBe(3);
    expect(f.provider.calls[2]?.request.tools).toBeUndefined();

    const runs = await allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("failed");
    expect(runs[0]?.error).toBe("empty_reply");

    const steps = await runSteps(runs[0]?.id ?? "");
    const toolCalls = steps.filter((s) => s.kind === "tool_call").length;
    expect(toolCalls).toBe(1);
    expect(await agentMessages()).toEqual([]);
  });

  test("(c2) rejects mixed recovery reply (confirmation text + blocked tool call) without publishing or re-running effect", async () => {
    let effectExecutions = 0;
    const createOrder: ToolSource = {
      name: "orders",
      tools: async () => [
        {
          name: "create_demo_order",
          description: "Create a fictional demo order with side effect",
          scope: "",
          mutates: true,
          inputSchema: { type: "object", properties: { code: { type: "string" } } },
          execute: async () => {
            effectExecutions++;
            return { content: `order-created-${effectExecutions}` };
          },
        },
      ],
    };

    const unverifiedConfirmation = "Pedido DEMO-002 criado novamente com sucesso.";
    f = await setup({
      toolSources: [createOrder],
      reply: (_req, call) => {
        if (call === 1) return { chunks: [], toolUses: [{ name: "create_demo_order", input: { code: "DEMO-002" } }] };
        if (call === 2) return { chunks: [], reasoningOnly: true, stopReason: "end_turn" };
        // Mixed reply on recovery turn: visible confirmation text + blocked tool call.
        return {
          chunks: [unverifiedConfirmation],
          toolUses: [{ name: "create_demo_order", input: { code: "DEMO-002" } }],
        };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev crie o pedido DEMO-002",
    });
    await drainOutbox(f.db, f.handlers);

    expect(effectExecutions).toBe(1);
    expect(f.provider.calls.length).toBe(3);
    expect(f.provider.calls[2]?.request.tools).toBeUndefined();
    expect(await agentMessages()).toEqual([]);

    const runs = await allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("failed");
    expect(runs[0]?.error).toBe("empty_reply");
    expect(JSON.stringify(runs[0]?.transcript ?? {})).not.toContain(unverifiedConfirmation);

    const steps = await runSteps(runs[0]?.id ?? "");
    const toolCalls = steps.filter((s) => s.kind === "tool_call").length;
    expect(toolCalls).toBe(1);
    expect(JSON.stringify(steps)).not.toContain(unverifiedConfirmation);
    expect(
      steps.some(
        (s) =>
          s.kind === "context" &&
          (s.data.reasoningOnlyRecovery as { exhausted?: boolean; blockedToolCalls?: string[] })?.exhausted === true &&
          (s.data.reasoningOnlyRecovery as { blockedToolCalls?: string[] })?.blockedToolCalls?.includes(
            "create_demo_order",
          ),
      ),
    ).toBe(true);
  });

  test("(c3) rejects max_tokens + blocked tool call during recovery without orphan tool_result, narration, or retry", async () => {
    let effectExecutions = 0;
    const createOrder: ToolSource = {
      name: "orders",
      tools: async () => [
        {
          name: "create_demo_order",
          description: "Create a fictional demo order with side effect",
          scope: "",
          mutates: true,
          inputSchema: { type: "object", properties: { code: { type: "string" } } },
          execute: async () => {
            effectExecutions++;
            return { content: `order-created-${effectExecutions}` };
          },
        },
      ],
    };

    const unverifiedConfirmation = "Confirmacao bloqueada cortada por max_tokens.";
    f = await setup({
      toolSources: [createOrder],
      reply: (_req, call) => {
        if (call === 1) return { chunks: [], toolUses: [{ name: "create_demo_order", input: { code: "DEMO-003" } }] };
        if (call === 2) return { chunks: [], reasoningOnly: true, stopReason: "end_turn" };
        // Recovery turn cut at max_tokens while attempting a tool call with mixed text.
        return {
          chunks: [unverifiedConfirmation],
          toolUses: [{ id: "toolu_blocked_cut", name: "create_demo_order", input: { code: "DEMO-003" } }],
          stopReason: "max_tokens",
        };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev crie o pedido DEMO-003",
    });
    await drainOutbox(f.db, f.handlers);

    expect(effectExecutions).toBe(1);
    expect(f.provider.calls.length).toBe(3);
    expect(await agentMessages()).toEqual([]);

    const runs = await allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("failed");
    expect(runs[0]?.error).toBe("empty_reply_limit");

    const transcript = runs[0]?.transcript as { messages?: ModelRequest["messages"] } | undefined;
    const allBlocks = (transcript?.messages ?? []).flatMap((m) => (typeof m.content === "string" ? [] : m.content));
    const toolUseIds = new Set(allBlocks.flatMap((b) => (b.type === "tool_use" ? [b.id] : [])));
    const toolResults = allBlocks.filter((b) => b.type === "tool_result");
    expect(toolResults).toHaveLength(1);
    expect(toolResults.every((b) => toolUseIds.has(b.toolUseId))).toBe(true);
    expect(JSON.stringify(transcript ?? {})).not.toContain("toolu_blocked_cut");
    expect(JSON.stringify(transcript ?? {})).not.toContain(unverifiedConfirmation);

    const steps = await runSteps(runs[0]?.id ?? "");
    const toolCalls = steps.filter((s) => s.kind === "tool_call").length;
    expect(toolCalls).toBe(1);
    expect(JSON.stringify(steps)).not.toContain(unverifiedConfirmation);
    expect(
      steps.some(
        (s) =>
          s.kind === "context" &&
          (s.data.reasoningOnlyRecovery as { exhausted?: boolean; truncated?: boolean; blockedToolCalls?: string[] })
            ?.exhausted === true &&
          (s.data.reasoningOnlyRecovery as { truncated?: boolean })?.truncated === true &&
          (s.data.reasoningOnlyRecovery as { blockedToolCalls?: string[] })?.blockedToolCalls?.includes(
            "create_demo_order",
          ),
      ),
    ).toBe(true);
  });

  test("(c4) rejects truncated text (max_tokens) during recovery without continuing to another turn", async () => {
    let effectExecutions = 0;
    const createOrder: ToolSource = {
      name: "orders",
      tools: async () => [
        {
          name: "create_demo_order",
          description: "Create a fictional demo order with side effect",
          scope: "",
          mutates: true,
          inputSchema: { type: "object", properties: { code: { type: "string" } } },
          execute: async () => {
            effectExecutions++;
            return { content: `order-created-${effectExecutions}` };
          },
        },
      ],
    };

    const truncatedFragment = "Pedido DEMO-004 confirmado parcial...";
    f = await setup({
      toolSources: [createOrder],
      reply: (_req, call) => {
        if (call === 1) return { chunks: [], toolUses: [{ name: "create_demo_order", input: { code: "DEMO-004" } }] };
        if (call === 2) return { chunks: [], reasoningOnly: true, stopReason: "end_turn" };
        // Recovery turn cut at max_tokens with truncated text and no tool calls.
        return {
          chunks: [truncatedFragment],
          stopReason: "max_tokens",
        };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev crie o pedido DEMO-004",
    });
    await drainOutbox(f.db, f.handlers);

    expect(effectExecutions).toBe(1);
    expect(f.provider.calls.length).toBe(3);
    expect(await agentMessages()).toEqual([]);

    const runs = await allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("failed");
    expect(runs[0]?.error).toBe("empty_reply_limit");
    expect(JSON.stringify(runs[0]?.transcript ?? {})).not.toContain(truncatedFragment);

    const steps = await runSteps(runs[0]?.id ?? "");
    const toolCalls = steps.filter((s) => s.kind === "tool_call").length;
    expect(toolCalls).toBe(1);
    expect(JSON.stringify(steps)).not.toContain(truncatedFragment);
    expect(
      steps.some(
        (s) =>
          s.kind === "context" &&
          (s.data.reasoningOnlyRecovery as { exhausted?: boolean; truncated?: boolean })?.exhausted === true &&
          (s.data.reasoningOnlyRecovery as { truncated?: boolean })?.truncated === true,
      ),
    ).toBe(true);
  });

  test("(d) normal response after tool call completes without triggering recovery", async () => {
    const fetchTicket: ToolSource = {
      name: "tickets",
      tools: async () => [
        {
          name: "fetch_ticket",
          description: "Fetch a fictional support ticket",
          scope: "",
          inputSchema: { type: "object" },
          execute: async () => ({ content: "TICKET-10: status=closed" }),
        },
      ],
    };

    f = await setup({
      toolSources: [fetchTicket],
      reply: (_req, call) => {
        if (call === 1) return { chunks: [], toolUses: [{ name: "fetch_ticket", input: {} }] };
        return { chunks: ["Chamado TICKET-10 já está fechado."] };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev status do TICKET-10",
    });
    await drainOutbox(f.db, f.handlers);

    expect(await agentMessages()).toEqual(["Chamado TICKET-10 já está fechado."]);
    expect(f.provider.calls.length).toBe(2);
    expect(
      f.provider.calls.some((c) => JSON.stringify(c.request.messages).includes(REASONING_ONLY_RECOVERY_NUDGE)),
    ).toBe(false);

    const runs = await allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("done");
    const steps = await runSteps(runs[0]?.id ?? "");
    expect(steps.some((s) => s.kind === "context" && s.data.reasoningOnlyRecovery !== undefined)).toBe(false);
  });

  test("appendContinuationText never stacks continuation instructions on the same user message", () => {
    const transcript: { messages: ModelRequest["messages"]; lastContinuationText?: string } = {
      messages: [
        {
          role: "user",
          content: [
            { type: "tool_result", toolUseId: "call_1", content: "ok" },
            { type: "text", text: "Mensagem concorrente do usuario." },
          ],
        },
      ],
    };

    appendContinuationText(transcript, ANSWER_NUDGE);
    appendContinuationText(transcript, ANSWER_NUDGE);
    appendContinuationText(transcript, REASONING_ONLY_RECOVERY_NUDGE);

    const blocks = transcript.messages[0]?.content as ContentBlock[];
    expect(blocks).toEqual([
      { type: "tool_result", toolUseId: "call_1", content: "ok" },
      { type: "text", text: "Mensagem concorrente do usuario." },
      { type: "text", text: REASONING_ONLY_RECOVERY_NUDGE },
    ]);
  });
});
