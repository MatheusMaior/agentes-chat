# 0051. Compaction with summaries: inside long runs, and when a conversation goes quiet

- Status: Accepted. The 2026-12-15 amendment describes background preparation during runs and updates to thread summaries. The idle thread job and the epoch remain proposals.
- Date: 2026-10-21
- Extends: `fitContextWindow` (`packages/engine/src/context-budget.ts`), thread summaries (`context/summaries.ts`, ADR 0017)
- Related: ADR 0050 (anchor and epoch)

## Context

- Inside a run, when a request would not fit the window, `fitContextWindow` replaces old tool results (≥ 1,000 chars) with "[Result removed… call again]", Jev picking which. Nothing is summarized: the model loses what it learned from those results and may call the same tools again. With background work up to 100 steps, this happens more often.
- Across runs, history is cut at 30 messages. The thread summary (`ensureThreadSummary`) is generated on the reply path, only when the thread is already truncated (`force: true`), so the person pays its latency.

## Decision

### Inside a run: summarize the old steps

- Trigger: estimated input above 90% of the model's window, or above 150k tokens, whichever comes first.
- First, the existing cheap step: placeholders for old tool results. If the request still passes 80% after that, summarize.
- The summary call (usage kind `summary`, through the Model Gateway) gets the run's older steps and writes a block "# What I've done in this task so far": goal, decisions taken, files and sources read with the key facts, actions done, what is left. ≤ 10,000 tokens.
- The transcript keeps the system prompt, the trigger, the summary block and the last 6 steps intact (a tool call is never split from its result). The new transcript is saved (`saveTranscript`), so resumes and recovery agree.
- On error, the run continues with placeholders only (as today) and the error is a step.

### Between runs: summarize when the thread goes quiet

- Job `thread.compact` (priority 2, ADR 0046) runs 20 minutes after the last message of a thread with more than 30 messages since its anchor (debounced: a new message pushes it back).
- It updates the thread summary, moves the anchor (ADR 0050) to the last summarized message, keeps the 10 most recent messages after it, and bumps the thread's epoch.
- The next run finds the summary ready; the reply path no longer calls `ensureThreadSummary({ force: true })` except as a fallback when no summary exists and the history doesn't fit.

### Epoch

`threads.compaction_epoch` (new column) increases with each compaction. Frozen prompt sections (ADR 0050) are renewed only on a new epoch.

## Consequences

- Long runs keep their findings instead of re-reading; long threads start fast.
- Summaries cost model calls in the background; they are attributed to the agent (kind `summary`) and count toward its budget, as today's thread summaries do.
- `eval:behavior` gains a long-run case: after compaction the agent doesn't repeat calls already summarized and finishes the task.

## Amendment (2026-12-13): what was built

Built, in-run only:

- **Trigger.** The window budget stays the trigger it was (`fitContextWindow`). The 90% / 150k trigger above isn't used: it would compact runs that fit today, and costs and answers would change for them. After the placeholders, a request still above 80% of the budget (`SUMMARIZE_ABOVE`) has its older steps summarized. A run that fits never pays for a summary call. A request still over budget with no old result left to remove is summarized too. Never in a run of a confidential thread (ADR 0190): its words go to its own model only.
- **Summary.** `summarizeOlderSteps` (`context-budget.ts`) runs everything after the trigger's turn (`notesAt`) except the last 6 steps through one call to the workspace's summary model (`resolveSummaryModel`), kind `summary`, with the org, agent and run. That call goes through the Model Gateway, caps the output at 8,000 tokens, stops with the run and times out after 60 seconds. The block "# What I've done in this task so far" is added to the trigger's turn. History, the trigger and the system prompt stay byte for byte. The kept steps start with the agent's call, so no call is split from its result. Three things are copied word for word below the summary, never paraphrased: the calls with an effect (name, input, first line of the result; calls whose name starts with a read verb are left out), so the agent doesn't redo them; the messages people sent during those steps (the server's own notes are not carried on); and the progress note. A later summary folds in the previous one and replaces its block, keeping those copied sections. `postedUpTo` and `say_now` indexes move with the messages. The transcript is saved, so resumes agree.
- **Failure.** If the call fails, returns nothing or is cut at its token cap, the run keeps the placeholders alone, as before, and doesn't ask again for the rest of that run. The run's `context` step records `summary: { error }`. On success it records the messages folded in, the summary's size and the tokens after.
- **Progress notes.** `post_update` (background work) and the mission main session's `update_plan` take `progress_note`. It is the agent's own note: done, next, and key facts such as ids, paths, links and numbers. It replaces the previous note, is capped at 4,000 characters with credentials masked, and is never shown to people. It is stored in `agent_works.progress_note` and `missions.progress_note` (migration 0442). The note is saved even when the progress line is too soon to post, and a `post_update` with only `progress_note` saves it quietly, with no line for people. The agent reads it again in three places: in the mission's brief on every mission run (only the mission's own agent), under the summary when a run is compacted, and in the "continue" line when a person continues a stopped work.
- **Not built yet:** the `thread.compact` job, the anchor and the epoch (between runs; tied to ADR 0050), and the `eval:behavior` long-run case.

## Amendment (2026-12-15) · Prepare during the run and verify at the next turn

**When to prepare.** The API brain estimates what it will send, including system text, tools, the reversible cuts of ADR 0043, the output reservation, margin and the agent's cap. At 65% of the input budget it prepares a summary alongside the turn if there are at least two complete older steps before the six most recent steps. A parallel call and its result must stay together. After applying a summary, the threshold uses 65% of the space freed. Only one preparation is active per claim. A switch of model, cancellation or end of the claim cancels it. No background process edits the transcript.

**What it reads.** The summarizer reads the original steps, including text saved before an earlier cut. Its input is limited to 60% of the smaller of the effective run budget and the helper's window. Large results get excerpts from both ends when necessary. The call uses the Model Gateway, usage kind `summary`, a 60 second timeout and at most 8,000 output tokens. It can cost a call even if the run finishes before using it. Confidential runs skip preparation. The engine checks confidentiality both before sending and before applying.

**When to apply.** A ready summary stays off the prompt while the request fits. When space runs out the engine verifies the original prefix, task, model, access to `expand`, progress note and the cut between complete steps. It builds the candidate with the live tail, including every message after preparation started. The candidate must fit and use fewer estimated tokens than the alternative with shortened results. A late answer never holds up the turn. The ordinary cut still works and the same preparation can survive that cut. A failed, superseded, incomplete or oversized answer never replaces history.

**What survives.** The original trigger, incoming messages, answers to questions and approval or permission decisions are carried separately from the generated text. The summary records confirmed changes, findings, outstanding tasks and corrections. A bounded list gives the name, input excerpt and first result line for actions. The progress note and posting indexes move with the accepted summary. Text results can be reopened from the transcript with `expand` under the same access rules (ADR 0043). The saved transcript is sufficient to resume. Pending work is local to the running claim.

**Thread summaries.** A refresh rereads original messages when they fit. Otherwise it carries the last valid summary and uses the newer replies, sharing the available space among messages and preserving both ends of long ones. Trust from previous sources carries forward. An edit or deletion invalidates older versions. Before saving, a transaction checks the thread, confidentiality, changes since the initial read and the previous version. New replies stay available for the next refresh. The stable history anchor (ADR 0050) still determines which version the next run sees. Plain-text summaries can use the agent's selected endpoint as described in ADR 0146.
