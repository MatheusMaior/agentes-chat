import { createHash } from "node:crypto";
import {
  agentOutputTokens,
  type ModelMessage,
  type ModelRequest,
  modelInfo,
  modelProvider,
  ProviderError,
  rememberToolCap,
  type SystemBlock,
  type ToolSpec,
  toolCapKey,
  toolCountRefusal,
  toolLimitOf,
} from "@agenteschat/providers";
import type { Agent } from "../agents";
import { orderModelSystem, turnNotes } from "../context";
import { sentToolSteps } from "../context-budget";
import type { GatewayResult, ModelGateway } from "../gateway";
import { capTools } from "../tools/directory";
import type { Brain, BrainEvent, BrainIO, BrainTurn } from "./types";

/**
 * The full conversation of the run as the model sees it (`Transcript.system`
 * and `.messages`): system blocks with cache breakpoints, and messages with
 * every block (tool calls, tool results, opaque provider blocks such as
 * thinking). `BrainTurn` carries a flattened text view of it for computer
 * brains; the model brain needs the exact blocks so resumes and prompt caches
 * stay valid, so it reads them here.
 */
export interface ModelConversation {
  system: SystemBlock[];
  messages: ModelMessage[];
  /** The trigger's message: the per-turn notes follow its text there (`turnNotes`); absent: in the system. */
  notesAt?: number;
}

export interface ModelBrainOptions {
  gateway: ModelGateway;
  /** The agent row (saves the gateway a lookup). */
  agent: Agent;
  /** The server's cap (`AGENT_MAX_OUTPUT_TOKENS`); absent: the model's own room for the effort (`agentOutputTokens`). */
  maxOutputTokens?: number;
  /** The same catalog override as the executor's context fit (tests). */
  windowTokens?: number;
  /** Read at the start of every turn (the engine appends to the same transcript between turns). */
  conversation(): ModelConversation;
  /** The agent's conversation, the same on each of its calls (`StreamOptions.session`). */
  session?: string;
  /**
   * The run's tools within `max`, for this turn and its next ones, when the provider refused a request for listing
   * more (the last groups behind `find_tools`). Absent: the turn's own list, cut.
   */
  fewerTools?(max: number): BrainTurn["tools"];
}

/**
 * Today's model step behind the `Brain` interface (ADR 0032): one call to the
 * Model Gateway per turn — budget reserved before the call, usage and cost
 * recorded by the gateway with `org_id`, `agent_id` and `run_id`, deltas
 * streamed — turned into neutral events.
 *
 * One `run()` is one model call. Tool calls are yielded without `executed`:
 * the engine runs them through the Tool Gateway, appends the results to the
 * transcript and calls `run()` again (the loop, its limits and pauses live in
 * the engine). `io.executeTool` is not used by this brain.
 *
 * Failures are thrown, not yielded as `error` events, so the engine classifies
 * them exactly as before the refactor (budget, credential, permanent provider
 * errors fail the run; transient ones retry the job).
 *
 * The gateway's full result (content blocks, stop reason, usage record and
 * cost) is kept in `last` for the engine: the transcript and the `model_call`
 * step need more than the neutral events carry.
 */
export class ModelBrain implements Brain {
  readonly kind = "model" as const;
  /** The gateway result of the last completed `run()`. */
  last: GatewayResult | null = null;
  /** The most tools a request may list: the model's API's cap (`toolLimitOf`), or a lower one it refused a request over. */
  private maxTools: number | null;

  constructor(private readonly options: ModelBrainOptions) {
    this.maxTools = toolLimitOf(options.agent.model, toolCapKey(options.agent));
  }

  run(turn: BrainTurn, io: BrainIO): AsyncIterable<BrainEvent> {
    return this.turn(turn, io);
  }

  /** The gateway call a turn makes, as sent (a pre-warm sends the same with no output). */
  private request(turn: BrainTurn) {
    const { agent } = this.options;
    const conversation = this.options.conversation();
    const { system, notesAt } = conversation;
    const effort = turnEffort(agent.model, turn.effort);
    const maxTokens = this.options.maxOutputTokens ?? agentOutputTokens(agent.model, effort);
    const messages = sentToolSteps(conversation.messages, turn.tools, agent.model, agent.contextTokens, {
      system,
      maxOutputTokens: maxTokens,
      windowTokens: this.options.windowTokens,
    });
    const laid = turnNotes(system, notesAt, messages);
    const orderedSystem = orderModelSystem(laid.system);
    const session = agent.model.startsWith("custom:") ? opencodeAgentSession(agent.id) : this.options.session;
    // Never more than the API takes: the engine lists fewer first (`groupsWithin`), this is the last guard.
    const listed = this.maxTools === null ? turn.tools : capTools(turn.tools, this.maxTools);
    const specs: ToolSpec[] = listed.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      ...(t.stable ? { stable: true } : {}),
    }));
    return {
      orgId: turn.orgId,
      agentId: turn.agentId,
      agent,
      runId: turn.runId,
      personId: turn.personId ?? null,
      system: orderedSystem,
      messages: laid.messages ?? messages,
      maxTokens,
      ...(laid.notes ? { notes: laid.notes } : {}),
      tools: specs.length > 0 ? specs : undefined,
      ...(effort ? { effort } : {}),
      // The prompt up to the conversation stays cached for an hour: a message after a pause reads it.
      cacheTtl: "1h" as const,
      ...(session ? { session } : {}),
    };
  }

  /**
   * Writes the first turn's prompt to the provider's cache while the run waits for the person's next message
   * (token-trim B10): Claude's own API only, through the gateway (budget, usage and cost recorded), never failing.
   */
  async prewarm(turn: BrainTurn): Promise<void> {
    if (modelProvider(this.options.agent.model) !== "anthropic") return;
    await this.options.gateway.stream({ ...this.request(turn), maxTokens: 0, onDelta: () => {} }).catch(() => {});
  }

  private async *turn(turn: BrainTurn, io: BrainIO): AsyncGenerator<BrainEvent> {
    const { gateway } = this.options;
    this.last = null;
    const deltas = eventQueue<BrainEvent>();
    const send = (t: BrainTurn) =>
      gateway.stream({
        ...this.request(t),
        onDelta: (text) => deltas.push({ type: "text_delta", text }),
        onNote: (text) => deltas.push({ type: "note", text }),
        signal: io.signal,
      });
    const call = send(turn)
      // Refused for listing too many tools, before anything streamed: once more with fewer, the rest behind `find_tools`.
      .catch((error: unknown) => {
        const sent = this.maxTools === null ? turn.tools.length : Math.min(turn.tools.length, this.maxTools);
        const refusal = error instanceof ProviderError ? toolCountRefusal(error, sent) : null;
        if (!refusal) throw error;
        // No number in its words: half, as with an output cap (`outputCapRefusal`).
        const max = refusal.max ?? Math.floor(sent / 2);
        if (max < 1) throw error;
        this.maxTools = max;
        // The next runs on this key and model list within it from their first turn.
        rememberToolCap(toolCapKey(this.options.agent), max);
        return send({ ...turn, tools: this.options.fewerTools?.(max) ?? turn.tools });
      })
      .then(
        (result) => {
          deltas.end();
          return result;
        },
        (error: unknown) => {
          deltas.fail(error);
          throw error;
        },
      );
    // The failure reaches the consumer through the queue (after the deltas streamed before it).
    call.catch(() => {});
    yield* deltas.drain();
    const result = await call;
    this.last = result;
    yield {
      type: "usage",
      input: result.usage.inputTokens,
      output: result.usage.outputTokens,
      source: "api",
      model: result.model,
    };
    for (const block of result.content) {
      if (block.type === "tool_use") yield { type: "tool_call", id: block.id, name: block.name, input: block.input };
    }
    yield { type: "done", text: result.text };
  }
}

/**
 * The effort a turn is sent: the agent's, or "Automático"'s, as set (the provider adapter sends `xhigh` and `max` as
 * `high` to a model without them). None set: `high` on a model that takes an effort, since some APIs default lower
 * (Claude Opus 5.5 at medium) and an agent's work is long tool loops; only where the row knows its output limit,
 * since elsewhere it may turn out small (the gateway learns it from a refusal) and high thinking inside a small
 * limit cuts replies.
 */
export function turnEffort(model: string, effort: BrainTurn["effort"]): ModelRequest["effort"] {
  if (effort) return effort;
  const info = modelInfo(model);
  // Discovering a workspace endpoint's limits must not change an unset effort into an explicit high.
  if (info?.provider === "custom") return undefined;
  return info?.maxOutputTokens && (info.efforts?.length || info.reasoning) ? "high" : undefined;
}

/**
 * Callback → async iterator bridge: pushed items are yielded in order; after
 * `fail` the buffered items are still yielded, then the error is thrown.
 */
function eventQueue<T>() {
  const items: T[] = [];
  let closed = false;
  let failure: { error: unknown } | null = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  return {
    push(item: T) {
      if (closed) return;
      items.push(item);
      notify();
    },
    end() {
      closed = true;
      notify();
    },
    fail(error: unknown) {
      failure = { error };
      closed = true;
      notify();
    },
    async *drain(): AsyncGenerator<T> {
      for (;;) {
        while (items.length > 0) yield items.shift() as T;
        if (closed) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const failed = failure as { error: unknown } | null;
      if (failed) throw failed.error;
    },
  };
}

export function opencodeAgentSession(agentId: string): string {
  const h = createHash("sha256").update(`corvus-opencode-kv:${agentId}`).digest("hex");
  const variant = ((Number.parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}-${h.slice(20, 32)}`;
}
