# 0317. A routine can run as a script its agent wrote and proved

- Status: Proposed
- Date: 2026-12-16
- Amends [0053](0053-routines-unattended-work.md) §5 and §6 (a scheduled firing may finish without a model),
  [0135](0135-dashboards-and-widgets.md) §5 (a widget's scheduled update may be a proven script's, through
  `update_widget`) and [0308](0308-widget-read-recipes.md) §5 (a scheduled report may now repeat a proven script, never
  a bare read)
- Builds on [0015](0015-tool-gateway-and-approvals.md) (the Tool Gateway), [0219](0219-agents-apply-their-improvements.md)
  (an improvement applied after a review, with Undo), [0250](0250-message-origin-and-whose-words-count.md) (a run
  nobody is behind teaches nothing by itself) and [0190](0190-confidential-results.md) (confidential results)
- Superseded in part by [0325](0325-routine-script-validation.md) for failed reads in shadow and early widget repairs.
- Superseded in part by [0330](0330-routine-scripts-judged-by-result.md) for the agent's own computer work, handovers,
  a widget's note in other words and numbers that moved during the proof (§3, §4, §6).
- Amended 2026-12-25 by the 0053 addendum of that day: a run started by hand is asked for a script (§3) only where the
  routine reports every time. Elsewhere it must speak when the routine wouldn't.

## Context

Every firing of a routine is a whole agent run: its prompt, memory and wiki searched, its tools listed, a loop of
model turns, and on most workspaces a turn of Claude Code or Codex on a computer that must be awake. A routine that
checks a source every hour and finds nothing new costs the same as one that finds something, and most watchers find
nothing most of the time. The work itself is often mechanical: the same reads, the same rule for what is news, the
same shape of message. The model re-derives it on every firing, and every tool result passes through its context.

ADR 0308 repeats one verified read for a numeric widget, and keeps scheduled reports and actions out of it: a report
may depend on new evidence, so a read alone proves nothing about the next message. A script is the agent's own
judgment of what is news, written down, which a read is not.

## Decision

### 1. The script

A routine's script is a JavaScript module, written by the routine's own agent, whose default export does one
firing's work and ends in one of three ways:

- `report(message)`: the message the agent would hand off, posted through `hand_off` (as-is, as the agent's message,
  where the routine reports).
- `silent(note)`: nothing new; the note is the run's record, as an agent's final text is.
- `escalate(reason, facts)`: this firing needs the agent. The same run goes on with the model, with the reason and
  the facts in its routine block (`untrustedBlock`).

The runtime gives a script its firing times and a small set of functions and data.

- `tools` exposes only the reads named in the script (`tools.name`, `tools["name"]` or destructuring)
  and allowed by the run's policy. Each call goes through `ToolGateway.invoke` with the run's context.
  The gateway checks the resolved tool again at invocation. The same scopes, audit, connector counts,
  confidentiality rules and masking apply.
- `state` holds a small object across successful firings, for example the last seen IDs. The state and
  read time advance together (§2).
- `ai.choose(question, choices, facts)` asks the workspace's judge for a choice. The run pays for
  the call. The answer cannot grant permissions. If the judge is unavailable the agent takes over.
- `console.log` returns lines to the agent during a trial.

A tool returns `{ text, data, json() }`. The `json()` method parses JSON text or returns structured
data, and throws if neither is available. A script can read up to 256,000 characters
(`ToolContext.byScript`), including page text or an API response via `web_fetch`.
A trial must finish at least one source read and
inspect its `text`, `data` or `json()` before returning. A firing that ignores all responses can only escalate.
Reading the answer during serialization of the final state is too late. Returning with a call still pending
invalidates the result even if the late answer succeeds. The host cancels pending reads where supported
and discards late replies.

A failing call, an unreadable `json()` answer or an unanswered choice hands the firing to the agent with the
original cursor, even when the script catches the error. The script must itself notice a missing field or a
different response shape and escalate when it cannot tell what changed.

It runs inside the server in QuickJS compiled to WebAssembly (`quickjs-emscripten-core`, MIT), not on a computer: no
network, file system or host object but the ones above, with limits on CPU time, memory, stack, wall time, calls,
calls at once, answer size and state size. Each firing gets an interpreter of its own, an instance of the module
compiled once, in a memory that can't grow past 32 MiB beyond its start and goes with the firing: QuickJS's own
memory limit counts allocations, not bytes, in this build, and a memory all firings shared would keep its largest
size, which WebAssembly never gives back, and what one firing broke. The script runs on the thread that serves
every request, so besides its second of CPU in all it never works more than 100 ms without a break. Its code is
read by nothing but the interpreter. Whatever the script does
inside the interpreter changes only its own outcome, which the server checks again; the server keeps three rules so
it can do no more: every entry into the interpreter is timed against the CPU budget (anything that runs outside a
timed entry is stopped), answers go in as JSON and come out as text, never as objects, and every handle a firing
opened is freed when it ends.

### 2. Where it runs

At the same point as ADR 0308's read (`executor.ts`, before the prompt, the embedding, the model or the computer, and
after that read, which goes first for a widget), for a scheduled firing of a routine that has a live script. A
person's manual run, a resumed turn and an event run go to the agent as before. The firing is the same `agent_runs`
row and the same `routine_runs` row, closed by `closeRoutineRun`; its calls are the run's own steps.
`routine_runs.script` records the mode, outcome, number of reads and `ai.choose` calls, elapsed time and any
comparison verdict. A script's proposed state, the last confirmed read time it started from and its own read
time can wait there until the firing closes. A held-back report or widget update waits there for comparison.
Those temporary fields are removed at settlement and never enter the history returned to clients.

An active report commits its state and `lastRunAt` in the transaction that delivers the message or updates the
widget. If the acknowledgment fails, the ledger tells the worker whether delivery committed. A still-open
run goes to the agent. For silence, a handover, shadow or recheck, the cursor advances only after the
ledger records success. An unsuccessful delivery or agent failure leaves the previous cursor in place. Each
settlement consumes its pending line once and only updates a live script that still has the starting cursor.
A routine that reports every time hands a script's silence to the agent for the report (ADR 0053 §4).

### 3. How a script is born and proved

Only a routine whose people turned habits on (§5: off by default) that fires on a schedule (no event, no webhook, no
Drive document, no reminder; a widget's on the terms of §6) whose agent is still its agent may get one, and only from
its own run: `propose_routine_script { code,
summary }`, offered only in the firing it is asked in (below) and in a firing its active script handed over or failed
(to write a better one). The executor decides it once as the firing starts, after its script's turn, and keeps it on
the run's steps (`scriptOffer`): every listing of that run's tools, a computer brain's calls included, lists it from
there, from the first turn to the question's. Every other firing lists exactly the tools it did before scripts, so its
agent works as it did. The agent writes it at the end of a good firing, when it has just done the work
by hand. On a routine that fires at least five times a week, once a firing's work is done (its record kept, before the
run ends), the run is asked in a turn of its own, in the same session, whether a script can do these firings: it
writes one or says why not, and what it says is no part of the firing's record. Asked inside the firing's prompt
instead, an agent on a computer did the work and ended without deciding, with every wording tried: the firing was its
turn. The question says why the last script went; it is not asked again for 14 days (`routines.script_asked_at`,
claimed in one statement so two firings never both ask, cleared by an edit of the routine's work), nor within 7 days
of a retirement for disagreeing or failing, nor in a firing that already proposed one, nor in a confidential thread.
Whatever ends that turn early (a provider's failure, its plan's limit, an outage, its computer away, full or too old to
keep its CLI to our tools, the step cap) ends the firing with its record, never as a failure or a wait. Ended so (all
but the step cap) before it proposed a script, the question got no answer, which is no "no": the run's trace says why (a
`scriptUnanswered` step, a word of `UNANSWERED_CAUSES` and, for a brain that couldn't take the turn, its listed code),
and the routine may ask again a day later (`SCRIPT_ASK_RETRY`) instead of 14 days. The answer only
looks and writes: from the question on, the Tool Gateway refuses every call of that run but its reads, a directory's
search, `pass` and the script's tool (`scriptAnswerAllows`, read from the run's `scriptAsked` step, so every brain's
calls meet it), so the question can't post, hand off, save, update a widget or ask anyone; and it gets four model calls,
after which the firing ends with its record. On a computer that turn has our tools alone (`BrainTurn.scriptAnswer`, the
locked turn of ADR 0137 §4, in the same session): a terminal's or the files' own tools never pass through the gateway,
so they aren't offered. A routine a person sent back stays its agent's for 30 days: no question and no tool, so their
click holds.

Routines with their own actions stay with the agent. An action prepared for one exact scheduled slot keeps that
slot with the agent. The gateway classifies the resolved tool on each agent call while habits are enabled.
Before asking or saving a proposal and during proof, the run's steps must be compatible with a script. A write,
a request for approval, a recorded computer action or a call of unknown effect rules it out, even when both runs
are silent. A script cannot open an approval card for a read that now needs one.
A regular report or widget update can be repeated. Waking an agent or sending a GIF cannot. The first shadow run
also checks whether the proposing run failed, performed an action or posted news that a silent trial missed
after the proposal was saved.

1. **Trial.** The tool runs it at once, its reads real and its message held back. A broken script is refused with
   the error, so the agent fixes it in the same run (three tries a run). Where the agent posted on that firing and the
   trial reports, the two messages are compared as in shadow (below), the judge told that the script's memory started
   empty, so what only memory of earlier firings gives (what changed since the last one) may differ; a difference is
   refused with both messages. A silent trial after the agent delivered news is refused too. The trial's
   state is the script's starting point. The agent receives the proposed message, note, reason, data, logs
   and any error as outside text (`untrustedBlock`), just as it does in a handover.
2. **Shadow.** For the next scheduled firings the script runs first with its message held back, then the agent does
   the firing as always and nothing of the script reaches it (nor the tool to write another). When the firing closes,
   they are compared: silence against silence agrees; the script staying silent where the agent reported, speaking
   where it stayed silent, or failing, retires it. Where both reported, the messages must say the same. Code agrees on
   the same words, or the same sentence around the same numbers in the same order, however written (1.234,5, 1,234.5):
   whole numbers only when equal, since one may name something (a pull request, a year, a version), others within
   0.5%, and never when one way of reading both makes them whole and apart (3.412 and 3.415 are 3412 and 3415 in
   Portuguese). Explicit versions and long identifiers retain their spelling. A conflict between them ends
   the comparison as a disagreement. The judge assesses unresolved comparisons. A score of 0.8 or higher
   confirms agreement. A score below 0.5 retires the script. Other scores, unavailable judgments and
   confidential runs give no evidence. Neither an automatic report nor an escalation proves agreement.
   Three completed comparisons in a row with no verdict retire the script in shadow or at recheck. A conclusive
   agreement clears that streak. A failed agent run supplies no evidence. The judge accepts amounts within
   half a percent and clock times minutes apart. Numbers that identify something must match exactly.
3. **Active.** Three agreements promote it (a disagreement retires it first). The routine's creator is told once, and
   the routine's page says it with Undo ("Voltar ao agente"), as an applied improvement (ADR 0219).

A routine run teaches nothing by itself (ADR 0250) and never manages routines (ADR 0053 §2): the proof, run by code
against what the agent did, stands where a person's click would. What a script can do is never more than its run
could (§1). Shadow and rechecks can catch a script that misjudges news on the sampled firings. The judge
reads both messages as data and only decides one comparison at a time.

### 4. How it stays honest

- A script that throws, escalates or breaks a limit hands that firing to the agent. Three failures in a row retire it.
- A change of instructions, report policy, destination, creator, access, actions or agent retires the habit.
  The run carries a digest of that work. Saving a proposal and delivering a result check it along with the
  routine's switch and the expected script under a row lock. Reads and model calls happen outside those locks.
  Disabling a habit returns unchanged work to the agent. A changed assignment supersedes the old firing.
- It goes back to shadow for one firing every 7 days (routines that fire hourly or more often), 14 days (up to
  daily) or 28 days (rarer), compared as in §3 (its message too): an agreement confirms it until the next, a
  disagreement retires it, and an inconclusive result retries until the limit in §3. Weekly frequency uses the
  half-open interval `[now, now + 7 days)`, with the same daylight-saving rules as the scheduler. A firing counts
  slots only when the result can affect a decision and stops at the relevant threshold.
- If delivery is blocked, for example because the creator lost channel access, the run records the reason.
  The habit keeps its previous state so a later firing can still deliver the news.
- A person retires it from the routine's page; a new proposal replaces the live one.
- A retired script runs no more. The agent's next good firing may write another (30 days on, when a person sent it
  back); the question after it says why the last one went, so it can do better.

### 5. People

People know a routine's script as its **habit** ("Hábito" in Portuguese, the glossary's word in every other
language): the routine became a habit, a run was done by habit. "Script" names a language and a file to most people,
while a habit says what happened: the agent did the same work so often that it now does it the same way without
thinking. The code, the table, this record and the agent's own tool keep the word script, which is exact for a model
and a programmer. Where the agent's own words reach people (a firing its script failed or handed over, whose summary
and report they read), it is told their name with its article ("o hábito" in Portuguese): told "script", a real agent
wrote "the routine's script failed" under a run the page calls "the habit failed"; told the bare word, it wrote "o
habitual". The routine's page, on the web and the phone, shows whether it became a habit, since when,
how often it went to the agent, and the live script's description and code to the people who read the current
instructions (ADR 0053 §9). The audience can change, so retired habits show the reason and date without exposing
old code or summaries. Whoever may edit the routine can send it back to the agent. For a widget, the board's
own visibility and edit permissions also apply to the list, history, direct reads and management operations.
Private and home boards remain private even to other administrators (ADR 0135 §8).

Run history distinguishes mechanical completion from a habit that called the judge with `ai.choose`. Only a
completed mechanical firing carries the “without AI” label. A blocked report never appears as completed.

A routine becomes a habit only where its people want it: "Pode virar hábito" ("Can become a habit"), on the routine's
page for whoever may edit it (`routines.scripts_allowed`), a widget's routine's too, is off by default. Habits are
new, and a script that does a routine's work in the agent's place is a change people should choose routine by
routine, and can watch, before it is the default; a feature flag per workspace was weighed and left out, since the
switch already lets habits come gradually. On, the next firing may ask, whatever the agent answered before. Off, its
habit retires at once, tested or doing the firings (`off`), no script runs, the agent is never asked for one and its
tool is never listed. Off costs nothing either: the switch travels in the firing's brief (`RoutineBrief.scripts`), read
with the routine as it fires, and every check of the run (its script's turn, its tool's listing on every call, the
question's lock, what a script handed over) reads it there first. The Tool Gateway hands its sources the authority it
reads for each listing and call anyway, brief included (`ListedFor`), and the statement that ends a routine run returns
its script line for settlement. A firing with the switch off sends the database nothing for habits.
The switch and `saveScript` lock the same routine row. Switching off either blocks the save or retires the
habit it just saved. The switch shows where a habit fits (a routine
of a kind that takes one, firing five times a week or more by its schedule, paused too, a widget's only on a widget a
script may redo) or while the routine has one. Who only reads a routine sees its habit, never the switch. A habit
retired as `off` is not shown as one that went back to the agent: the switch says it.

### 6. Widgets

A widget's routine (ADR 0135 §4) can have a script too. It ends in `update(data, summary)` (the widget's new data and
a line for its history) or `escalate`, never `report` or `silent`, and is given `shown`, the data the widget showed
before. On top of §1 to §5:

- Only a widget a script may redo: one that already shows data and isn't a draft, whose alert is off (whether an
  update deserves an alert is its agent's call each time), that shows no sentences (`text`, written again on every
  update), and that no verified read keeps (ADR 0308's read goes first). A script beside the agent never stands in the
  way of that read's proof: its calls are marked `byScript` on the run's steps and never count as the agent's.
- Only its scheduled updates: its first build, a person's Update now and a change request stay the agent's.
- Its data are checked as `update_widget` checks an agent's plain update (shape, the note's length for the widget's
  width, its format and kind), and an active script's update goes through that tool: the widget, its history and its
  routine run end as after the agent's update, the sources the agent named stay, and no alert is ever raised by it.
- Its trial must give the data the agent just gave `update_widget` in that same run: the same fields and items, every
  text the same words (spacing, case and a closing period aside) and every number within 0.5%. In shadow and at a
  recheck the same comparison, with the agent's own update of that firing, is the agreement; an agent that made no
  update proves nothing. A widget whose agent words its note afresh each time stays with the agent. The script's data
  wait on its routine run only until that run is settled.
- What it was proved on (the widget's agent, instructions, format and kind, alert, board, draft, and the width that
  sets its note's length) is kept hashed with it (`routine_scripts.widget_fingerprint`): any of it changing retires it
  (`edited`; another agent, `agent_changed`). A change of these that its routine follows (`syncWidgetRoutine`: its
  instructions, agent or board) retires it at once; one that reaches the widget otherwise (its width on the board's
  layout, its alert, its kind) at its next update, which checks before any script runs. That update is the agent's. As
  when a routine's work changes (§4), new instructions, another agent or a script retired by the change let the next
  update ask for another. The delivery also checks the widget's update timestamp, so another edit during a slow
  read wins. An update after a read that failed, even one the script caught, goes to the agent.
- The question comes once the agent's own update of a scheduled firing is done, on a widget that updates at least
  five times a week, and says what the trial must match.

## Consequences

A mechanical firing can finish without a model call or a computer. A script that uses `ai.choose` pays for
those choices. A handover still runs the agent. Shadow and recheck run both paths and may ask a judge about
unresolved messages. The limit on inconclusive results bounds repeated comparisons and gives the agent back
the work when the system cannot establish agreement.

The sandbox constrains what a script can do. Trial, shadow and recheck sample its decisions and can miss a
condition that has never occurred. Routines with writes, computer work or approvals and widgets needing
judgment on every update stay with the agent. Each server carries an extra 0.5 MB WebAssembly module, loaded
on first use. An eligible routine with habits enabled and no script can spend an extra turn on the question
every 14 days in a warm session. The default remains off (§5).
