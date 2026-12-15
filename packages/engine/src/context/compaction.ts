import {
  agentOutputTokens,
  contextWindowOf,
  type ModelMessage,
  type SystemBlock,
  type ToolSpec,
} from "@agenteschat/providers";
import { isConfidentialRun, runConfidentiality } from "../confidential";
import {
  type ContextBudgetReport,
  compactToolResults,
  cutResultIds,
  estimateRequestTokens,
  fitContextWindow,
  olderSteps,
  PREPARE_SUMMARY_AT,
  requestBudget,
  SUMMARY_MAX_TOKENS,
  SUMMARY_TIMEOUT_MS,
  sentToolSteps,
  shiftAfterSummary,
  summarizeOlderSteps,
} from "../context-budget";
import { sha256 } from "../crypto";
import type { AgentRun } from "../runs";
import { progressNoteOf } from "../works";
import { type ContextDeps, textSummaryModel } from "./summaries";
import { boundedTools, restoreTools, type SavedTool, saveTools } from "./tool-history";
import { EXPAND_TOOL } from "./tools";

interface History {
  system: SystemBlock[];
  messages: ModelMessage[];
  notesAt?: number;
  savedTools?: SavedTool[];
  refusedToolIds?: string[];
  postedUpTo: number;
  saidNow?: { at?: number }[];
}

type Run = Pick<AgentRun, "orgId" | "id" | "agentId" | "threadRootId" | "workId">;
interface Request {
  model: string;
  limitTokens?: number | null;
  windowTokens?: number;
  maxOutputTokens: number;
  tools: Pick<ToolSpec, "name" | "description" | "inputSchema">[];
  task: string;
  confidential: boolean;
}

type Summary = NonNullable<Awaited<ReturnType<typeof summarizeOlderSteps>>>;
type Prepared = { summary: Summary; note: string | null } | { error: string };
interface Pending {
  controller: AbortController;
  model: string;
  task: string;
  expand: boolean;
  budgetTokens: number;
  archived: ReadonlySet<string>;
  end: number;
  prefix: string;
  ready?: Prepared;
}

// Only the prefix being replaced has to agree. Later turns and messages are read from the live transcript.
const prefixOf = (t: History, end: number) => sha256(JSON.stringify([t.notesAt, t.messages.slice(0, end)]));

/** At most one speculative summary per running claim. Nothing the background call does writes the transcript. */
export class RunCompaction {
  private pending?: Pending;
  private failed = false;
  private retained = 0;

  constructor(
    private readonly context: ContextDeps | undefined,
    private readonly run: Run,
    private readonly signal: AbortSignal,
  ) {}

  close() {
    this.pending?.controller.abort();
    this.pending = undefined;
  }

  private sealed() {
    return this.signal.aborted || isConfidentialRun(this.run.id);
  }

  private async prepare(context: ContextDeps, job: Pending, t: History): Promise<Prepared> {
    const { orgId, id: runId, agentId } = this.run;
    const signal = AbortSignal.any([this.signal, job.controller.signal, AbortSignal.timeout(SUMMARY_TIMEOUT_MS)]);
    const [model, note] = await Promise.all([
      textSummaryModel(context, orgId, job.model),
      progressNoteOf(context.db, this.run),
    ]);
    const state = await runConfidentiality(context.db, orgId, runId);
    if (!state || state.connectionIds || this.sealed() || signal.aborted) return { error: "summary canceled" };
    const summary = await summarizeOlderSteps(
      async (system, prompt) => {
        const result = await context.gateway.complete({
          orgId,
          agentId,
          runId,
          kind: "summary",
          model,
          system,
          messages: [{ role: "user", content: prompt }],
          maxTokens: Math.min(SUMMARY_MAX_TOKENS, agentOutputTokens(model, "low")),
          effort: "low",
          signal,
        });
        if (result.stopReason === "max_tokens") throw new Error("summary cut at its token cap");
        if (result.stopReason !== "end_turn" || signal.aborted) throw new Error("incomplete summary");
        return result.text;
      },
      {
        messages: restoreTools(t.messages, t.savedTools ?? []),
        notesAt: t.notesAt,
        task: job.task,
        note,
        summaryWindowTokens: Math.min(contextWindowOf(model), job.budgetTokens),
        savedTools: job.expand ? (t.savedTools ?? []) : undefined,
        refusedToolIds: t.refusedToolIds,
      },
    );
    if (!summary) return { error: "no room for summary" };
    // Do not keep a second copy of the most recent steps or use them to replace a newer tail.
    summary.messages.length = summary.start;
    return { summary, note };
  }

  private start(t: History, request: Request, expand: boolean, budgetTokens: number) {
    const range = olderSteps(t.messages, t.notesAt);
    if (!this.context || !range) return;
    const job: Pending = {
      controller: new AbortController(),
      model: request.model,
      task: request.task,
      expand,
      budgetTokens,
      archived: new Set(t.savedTools?.map((tool) => tool.id)),
      end: range.end,
      prefix: prefixOf(t, range.end),
    };
    this.pending = job;
    // Appending to the last user message during preparation cannot move this cut.
    const snapshot = { ...t, messages: t.messages.map((m) => ({ ...m })) };
    void this.prepare(this.context, job, snapshot)
      .catch((error): Prepared => ({ error: error instanceof Error ? error.message : String(error) }))
      .then((ready) => {
        if (this.pending === job) job.ready = ready;
      });
  }

  private async current(context: ContextDeps, job: Pending, t: History, note: string | null) {
    const [latestNote, state] = await Promise.all([
      progressNoteOf(context.db, this.run).catch(() => undefined),
      runConfidentiality(context.db, this.run.orgId, this.run.id).catch(() => null),
    ]);
    return (
      state &&
      !state.connectionIds &&
      !this.sealed() &&
      this.pending === job &&
      note === latestNote &&
      (olderSteps(t.messages, t.notesAt)?.end ?? 0) >= job.end &&
      prefixOf(t, job.end) === job.prefix
    );
  }

  /** Called before the model turn. Below budget even a ready summary stays off the prompt. */
  async fit(t: History, request: Request): Promise<ContextBudgetReport | null> {
    const { orgId, agentId, id: runId } = this.run;
    const { model, limitTokens, tools } = request;
    const expand = tools.some((tool) => tool.name === EXPAND_TOOL);
    const privateRun = request.confidential || this.sealed();
    if (
      privateRun ||
      (this.pending &&
        (this.pending.model !== model || this.pending.expand !== expand || this.pending.task !== request.task))
    )
      this.close();
    const bounds = { ...request, system: t.system };
    const budget = requestBudget(request);
    const { budgetTokens } = budget;
    const viewOf = (messages: ModelMessage[]) => sentToolSteps(messages, tools, model, limitTokens, bounds);
    const size = (messages: ModelMessage[]) => estimateRequestTokens({ system: t.system, messages, tools });
    const view = viewOf(t.messages);
    const before = size(view);
    const threshold = this.retained + PREPARE_SUMMARY_AT * (budgetTokens - this.retained);
    if (!privateRun && !this.failed && !this.pending && before >= threshold && budgetTokens > 0)
      this.start(t, request, expand, budgetTokens);
    if (before <= budgetTokens) return null;

    // Calculate the alternative on a view. The original results remain available to the summarizer.
    const input = { ...bounds, orgId, agentId, runId, messages: view, refusedToolIds: t.refusedToolIds };
    const judge = privateRun ? null : this.context?.judge;
    const comparing = this.pending?.ready && "summary" in this.pending.ready;
    let fitted = await fitContextWindow(comparing ? null : judge, input);
    if (!fitted) return null;
    const job = this.pending;
    if (job?.ready && this.context && !this.sealed()) {
      const ready = job.ready;
      const report = fitted.report;
      if ("error" in ready) {
        this.failed = true;
        report.summary = ready;
      } else {
        const { summary, note } = ready;
        const { start, end, summaryChars } = summary;
        if (end === job.end && (await this.current(this.context, job, t, note))) {
          const messages = [...summary.messages, ...t.messages.slice(end)];
          const afterTokens = size(viewOf(messages));
          if (afterTokens <= budgetTokens && afterTokens < report.afterTokens) {
            this.close();
            t.messages = messages;
            if (summary.savedTools?.length) {
              // A full archive may evict old entries while preparing. Only merge cuts made since the snapshot.
              const later = t.savedTools?.filter((tool) => !job.archived.has(tool.id)) ?? [];
              t.savedTools = later.length ? boundedTools([...summary.savedTools, ...later]) : summary.savedTools;
            }
            shiftAfterSummary(t, start, end);
            this.retained = afterTokens;
            return {
              ...budget,
              estimatedTokens: before,
              afterTokens,
              removed: 0,
              removedChars: 0,
              source: "summary",
              fits: true,
              summary: { messages: end - start, summaryChars, afterTokens },
            };
          }
          report.summary = { error: "summary would not save enough space" };
        } else report.summary = { error: "summary superseded" };
      }
      this.close();
      // A rejected summary still gets the usual relevance ranking when there is a choice of results to cut.
      if (comparing && judge && !this.sealed() && report.source === "none" && fitted.removed.size) {
        fitted = (await fitContextWindow(judge, input)) ?? fitted;
        fitted.report.summary = report.summary;
      }
    }
    if (this.sealed()) this.close();
    const { report, removed } = fitted;
    if (!removed.size) return report;
    // A slow summary can still be used next turn if the only change to its source was our own space-saving cut.
    const preparing = this.pending;
    const unchanged = preparing && prefixOf(t, preparing.end) === preparing.prefix;
    const keepText = cutResultIds(view);
    if (expand || (this.context && !privateRun && !this.failed)) {
      const archive = saveTools(
        t.savedTools ?? [],
        t.messages,
        new Set([...removed].filter((id) => !keepText.has(id))),
      );
      if (archive.length) t.savedTools = archive;
    }
    t.messages = compactToolResults(
      t.messages,
      removed,
      keepText,
      expand ? new Set(t.savedTools?.map((t) => t.id)) : undefined,
    );
    if (unchanged) preparing.prefix = prefixOf(t, preparing.end);
    report.afterTokens = size(viewOf(t.messages));
    report.fits = report.afterTokens <= budgetTokens;
    return report;
  }
}
