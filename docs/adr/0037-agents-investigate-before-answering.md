# 0037. Agents investigate before answering

- Status: Accepted (rounds 1 and 2 built). Amended 2026-10-30: round 3, agents follow through. Amended 2026-10-31 by ADR 0089: round 3's promise word list goes (the judge reads every conversation run's end) and `follow_up` is bound by the stretch's limits instead of `NOTICE_WAKE_MAX_HOP`. Amended 2026-11-13: a return's line leaves the conversation for the bar above the composer, and only the person it is for, the agent's owner and admins cancel it (below). Amended 2026-12-10 (ADR 0097's addendum of that day): a return waits on something outside the agent, 3 minutes ahead at least, never pauses its own work, and announces no time
- Date: 2026-10-18
- Extends: ADR 0015 (approvals), ADR 0032 (agent engine), ADR 0034 (agents talk to each other)

## Context

Asked about a bug, agents answered with a plan and "can I take a look?" instead of looking. An audit of what the model reads found the prompt pushing it there:

1. Role presets (copied into `agents.instructions` when an agent is created): Dev "Before touching something big, describes the plan in the channel and waits for an ok"; PM "When context is missing, asks whoever requested before deciding"; QA "If it can't reproduce, asks in the channel…". Ops ran on Haiku.
2. The base prompt said only "Use your tools when they help", and the `ask_user` rule invited a question whenever "key information is missing", which the model read as "ask before looking".
3. "What you can do" ended with "Beyond this, you can't", which is wrong for computer brains (Claude Code, Codex): they also have their own read, search, shell and git tools.
4. Routine runs were framed as status posts: restate, or `NO_REPLY`.
5. The repositories block (`packages/engine/src/git/repos.ts`) says "When nobody names a repository, ask which repository…": to be revised in the same spirit (see "Later rounds").

## Decision

**Investigate first; reading never needs an ok; ask only for decisions.**

- A "How you work" block in every agent's prompt when it has tools (`HOW_YOU_WORK`, `context.ts`): look before answering about code, bugs, data or errors (repository, logs, errors, analytics, issues, memory) and cite what was read; come back with findings and a concrete next step ("I can open a PR that changes X in file Y"); ask only for decisions that are the person's (product choices, priorities) or before actions that change things for others; never ask permission to look or for what tools can find; never claim no access to what a tool just returned; chain tool calls in one turn.
- The `ask_user` rule asks only when the request is still ambiguous after looking, when the decision is the person's, or before a sensitive or irreversible action.
- Computer brains: `forComputerBrain` (`capabilities.ts`), applied per turn in `brainTurnOf` (`executor.ts`), swaps the limit line for one that counts the computer's own tools and adds "Your computer's tools": use them freely to read and investigate, no approval needed. The transcript keeps the model brain's text, since a run can fall back to it.
- Routine runs: check the real sources, compare with the last run (recent actions, memory), dig into anything unusual (why, since when, how big), end with a recommendation or what was done; `NO_REPLY` only after checking that nothing changed.
- Role presets (en and pt-BR) rewritten evidence-first: Dev investigates and proposes a PR with a test, opens big changes as a draft PR with the plan instead of waiting for an ok, never merges alone; PM looks things up first and asks only what's left; QA checks errors, recent changes and issues before asking for environment and version; Ops says since when, how big, likely cause and next step; Research (onboarding's Lia) cites sources and recommends. Ops defaults to Sonnet.
- Existing agents: migration 0069 rewrites `agents.instructions` that still equal an old preset text exactly (any locale, including Lia's old one-line description). Edited instructions are left alone. A migration over a boot job: it runs once, is ordered with the schema, and leaves no code behind.

Approvals are unchanged: sensitive actions (merge, deploy, rollback) still wait for a person.

## Behavior eval

Prompt changes are checked against a behavior eval built from the real failures above (`packages/engine/eval/behavior.ts`, `bun run eval:behavior`; manual, never in CI, needs `ANTHROPIC_API_KEY`). Each case (`behavior-cases.json`, plus an optional `behavior-cases.local.json` outside git) seeds an in-memory database with an organization, an agent from a role preset, a conversation (channel, thread, DM or routine run), memory and issues, and runs the real path: `postPersonMessage` → outbox → `executeRun` with the context.ts prompt, "What you can do", the Tool Gateway (scopes, approvals) and the tool loop. Only connectors are fake (GitHub, Sentry, analytics, Railway tools named and scoped like the catalog ones, with canned results); the model is real.

Scoring is deterministic checks (a reading tool before the answer, no asking permission to look, no "I haven't looked", no false "no access", required tools called, evidence cited, sensitive tools held for approval and never run, `NO_REPLY` only when expected) plus a cheap judge model with a rubric per case (looked first, grounded, concrete next step, asks only the person's decisions, case-specific points). The report (per case and per criterion, cost) goes to `packages/engine/eval/out/`. The checkers are unit-tested and the harness runs with the fake provider in `bun test` (no network).

## Round 2: act with undo, missions that arrive investigated

**Act with undo.** Internal, reversible changes need no permission: the agent does them and its reply carries one receipt per change with "Desfazer" for `UNDO_WINDOW_MS` (5 minutes; every undo or redo opens the window again), then the receipt stays as history. A routine its agent ended keeps it for 7 days (ADR 0053, addendum of 2026-12-25).

- Covered (only through agent tools, never people's own edits): issue created, issue fields changed (status, priority, assignee, labels, due date, title, description, criteria), issue assigned, memory saved / changed / forgotten, routine created (same creation rules as before: active) or changed, agent added to a channel (`add_agent_to_channel`, new), wiki page created or edited (agents still write the wiki only when a person asks), thread renamed or closed (`update_thread`, new). The two new tools act with the rights of the person who asked.
- Not covered, still approvals: merge, deploy, rollback, anything that leaves the organization (email, messages outside, payments) and deletes that can't be restored.
- `agent_actions` (migration 0070): org, run, agent, channel, the reply (`message_id`, set when the run posts: `linkRunActions` in the executor's `post`), the person the agent worked for (the trigger's author), kind, target (type, id and a label: number, title, slug), params for the sentence, `before`/`after` (what inverting needs and what detects someone else's change), `state` (undo/redo bookkeeping), `undoable_until`, `undone_at`/`undone_by_user_id`, `redone_at`. No foreign key to the run (receipts outlive pruned runs).
- Recorded in the tool layer (`actWithUndo`, `agent-actions.ts`), in the change's transaction for issues, wiki, channel members and threads. Memory saves and routines are recorded right after the change: they may call a model (memory judge, schedule reader), and a transaction is never held around a network call.
- Undo and redo (`agent-undo.ts`) go through the domain functions as the person undoing (activity, events, notifications as for any edit): a created issue is canceled (issues have no delete), fields go back to their previous values, a memory goes back to its previous version or is archived, a routine is soft-deleted or its fields restored, the agent leaves the channel, a wiki page is soft-deleted or gets a new version with the previous text, a thread gets its title back or reopens. Redo applies the change again. Refused with 409 when the target changed since (`action.changed_since`: compared field by field with `after`; for creations, activity by anyone else since; changes made by undo/redo of the same agent's receipts don't count), after the window (`action.expired`), or twice (`action.already_undone` / `action.not_undone`). A claim on the row comes first, so two clicks never invert twice.
- Who may undo: the person the agent worked for, admins, the agent's owner (403 `action.not_allowed`).
- API: `POST /api/app/organizations/{orgId}/actions/{id}/undo`, `…/redo`, `POST …/messages/{messageId}/actions/undo` (Desfazer tudo: newest first, each failure listed). Message lists carry `actions` on agent messages; `message.actions` (the message's whole list) goes to the channel when receipts are linked and on every undo/redo.
- The agent learns: an undo or redo appends a line to the reply's `meta.actionNotes` ("Ana undid: created issue #23"), which its next turns read on the people's side of the history (`[Undo]: … Don't redo it unless asked.`).
- Prompt: "How you work" says internal changes need no permission (do them, they show with Undo) and lists what still asks; the `ask_user` rule and tool descriptions say the same; "What you can do" lists the tools done right away. Memory saves, changes and forgets are receipts now; `meta.memoryUpdates` stays only for instruction proposals.

**Missions arrive investigated.** `propose_mission` now requires `findings` (`{kind: read | data | decision, text, refs?}`, at most one `decision`: the one question that is the person's) and takes the `plan` (item titles). The agent investigates with its read tools before proposing; with a plan the mission arrives planned (plan version 1, no plan-mode session) and the card shows findings, the open question and the plan. Start still unlocks writing (branch, code, PR, writes outside reading); the findings go into the Start prompt and the mission brief, since a mission from a flat DM lives in a new thread without the investigation. Missions a person starts (`/mission`) keep the read-only planning session, which records its findings with `record_findings`. `missions.findings` (migration 0070); the mission view has `findings` and `openQuestion`.

**Eval.** Four cases: organizing work creates the issue directly (a receipt, no question); a mission proposal carries findings that cite the code; "apaga o canal" still needs a person; an issue created on its own while the merge waits for approval. New checks: `receipts` (kinds on the reply) and `missionFindings`; the harness adds the workspace tools and a `propose_mission` with the real description and schema.

## Eval results (2026-10-18, round 3)

First run of all 19 cases against the real model (agents on `claude-sonnet-5-5`): **9/19**. Each failure was sorted into harness bug or real behavior.

Harness bugs (fixed in `eval/`, no check weakened):
- Fakes returned "Not Found" or "No results" for files and commits the same case's search had just shown (the agents then rightly said they couldn't open them), and two fixtures had `...` gaps, so "read the whole file" was impossible. Fixtures are now whole, consistent files (review prompt, store review, events, player, Kotlin locale switcher, webhooks, outbox, the `/sync` diff); code search honors `repo:`.
- The addressee classifier's call was recorded as the agent's first turn (the report showed the classifier's prompt as the agent's system prompt). Structured calls are kept apart now.
- The judge didn't see what the agent had in its prompt (memory, org context) nor which tools it had, cut tool results at 700 characters (so line citations looked invented), didn't see refused calls' errors, nor the mission card under the reply; it also decided pass/fail before writing its reason. All fixed; `asks_well` now says internal changes with Undo are expected (round 2).
- Checkers: "no access" counted any denial once any tool succeeded (a phone to reproduce on, the run history no tool returns, a file the tool answered Not Found); now only denials of what a tool returned count. "se você quiser que os pedidos de análise…" read "análise" (a noun) as asking to look. A question mid-paragraph didn't count as asking. "não li o arquivo" from a PM with no code tool counted as not looking.
- Evidence counts the mission card too (the tool tells the agent to reply in one or two lines; the findings are in the card).

Real behavior, fixed in the prompt ("How you work", "How to reply", tool descriptions):
- Chose among fixes with `ask_user` instead of recommending one; its findings were lost because a question (or an approval request) posts only the text of that same turn, and the model rarely writes text next to tool calls.
- Asked whether to keep reading ("Posso seguir com isso?"), ended with "ainda não verifiquei X".
- "Falta alguém assumir" instead of assigning the unowned issue.
- Changed its own routine through `propose_instruction_change` (needs an admin) instead of `update_routine`.
- Long replies after a simple internal change; apologies before the answer to "why couldn't you…?".
- Asked "can I request the rollback?" with `ask_user` (the findings never posted). Telling it to call the sensitive tool instead made it worse (an empty "Approval request" card, the routine case regressed), so the rule is now: recommend an unrequested sensitive action in the reply; for a product choice, lay out the trade-off and ask the one question.
- `create_issue` didn't take a due date (agents tried every time): it does now.

Production finding: with Jev (as in production) the addressee classifier scores "@atlas, quando entrar erro pede para a @ada…" at 0.3 / 0.06; nobody reached 0.5, so everyone acted, the original failure. `pickAddressees` (messages.ts) now lets a clear leader act below the threshold (score ≥ 0.15 and others below half of it); no lead still means everyone acts.

Judges: the addressee classification uses Jev like production (the cheap model only without `TYPESAFE_API_KEY`), and so does the grading (`--judge jev|llm|both`, default jev): one yes/no question per criterion, pass at p ≥ 0.5, no written reason. On the same 19 runs Jev and the Haiku judge agreed on 88/90 criteria; Jev grading costs about US$ 0.000002 per full run against about US$ 0.011 for Haiku. Cases run 5 at a time (`--concurrency`, each with its own database), with retries on rate limits: a full run takes about 67 s instead of about 5 minutes.

Result: **16–17/19** in the final runs (the last parallel run 16/19, the one before 17/19 rescored with the fixed question detector), from 9/19, with no regression among the 9 that passed. What still fails varies between runs: Jev near its threshold on one criterion (p 0.45–0.48), and a "couldn't see the worker code" the access check reads as a denial. Known gap: a sensitive call the person asked for still posts an empty-looking approval card when the model writes no text with it; fixing it needs the executor to let the model write the request's message before suspending.

## Round 3: follow through (2026-10-30)

Agents dropped tasks at the edges instead of going on. A run asked a person to approve a call, said what the result would bring, got the result after the approval and ended its turn with no text: its last message stayed the one from before the call and nothing woke it again. Other runs ended on a promise ("I'll check again", "vou te passar os números") that nothing would bring them back to keep. Long work itself ran to the end: what was missing is follow-through at the edges.

- **After a decision the task goes on** (ADR 0032 §3, amended): a decision that comes while the turn that asked still runs resumes the run once that turn ends, never in a second turn beside it. A run that ends its turn right after a decision without a word gets one more turn with what was decided and what came back (`decisionNudge`): what it is told comes first, and each result is cut in its middle (`truncateOutput`), so one inside an outside envelope (`<external_data>`) keeps its end and closing marker and nothing it is told reads as outside data.
- **A promise nothing keeps** (`follow-through.ts`): when the end of the run's last message promises more work by the agent itself (`promiseIn`, a word list in English, Portuguese and Spanish over the last 600 characters: a future with a verb of later work, "I'll check", "vou rodar", "voy a revisar", and "let me check", "deixa eu ver", "get back to you", "one moment", "te passo", "volto"; a future alone, "I'll be honest" or "vou ser direto", isn't one), and nothing the run set up brings the agent back (`wakesLater`: a follow-up still to come, an agent it asked that hasn't answered, a wait it stopped waiting on whose result hasn't come, a reminder it set to do the work then), one judge call (Jev, or the small model) reads the request and that message and picks `done`, `waiting` (it needs something specific from a person, or a card will wake it) or `unkept` (`followThroughVerdict`, unkept at p ≥ 0.6). Unkept: the message is posted and the run goes on once, told "You ended with a promise nothing keeps: … do it now, or set a follow_up" (`followThroughNudge`, `nudged: "promise"` step). Once per run (`followThroughChecked`), only with room for more turns, never for a routine's background run (its report reaches people through the conversation run it wakes, which is checked), and never in the agents' DM: there the last message is the whole answer another agent reads (`onConsultedRunFinished`). A run asked to implement an issue comments every answer it posts there, the one before a nudge too.
- **Coming back by itself: `follow_up`** (no scope, every agent; refused to routines' background runs by the run policy, a `here` tool). `minutes` from now or `at` (ISO 8601 with its offset: a time without one would be read in the server's zone, so it is refused), at most 24 hours ahead; `note` (for itself) and `about` (the people's words for the line). It posts a quiet line where the run replies, a `follow_up` notice that wakes nobody (`refs`: the run, the time, `about`, the person behind the run, `state` `pending`), and queues the outbox job `agent.follow_up` for that time. At its time the line moves to `done` and a `follow_up` notice with `refs.wake` goes to the run that set it (`deliverNoticeToRun`): a run still active reads it at its next step, else it starts a run of the agent in that conversation (or joins one working for the same person), which reads its note as the current message with the conversation since. That run acts for whoever was behind the one that set it (`authority.ts` follows `refs.runId`, as for `wait_result`), and it must answer (not an informing notice). Only while the agent is still in the conversation and answers that person, who can still post there: otherwise the line is canceled at its time and nobody wakes. Bounds: two per run, three waiting per conversation, and none from a run at `NOTICE_WAKE_MAX_HOP` (each follow-up wakes a run one hop further, so a chain of check-agains ends). A thread is one conversation; in a main timeline (a channel's, a DM's) each person's follow-ups are their own (`refs.personId`). `cancel_follow_up` cancels the agent's own there (one, or all of that conversation); a person cancels one from its line (`POST …/messages/{messageId}/cancel-follow-up`, anyone who can read the conversation; since the 2026-11-13 addendum only the person it is for, the agent's owner and admins). A canceled or deleted line wakes nobody. The lines notify nobody (the reply they bring does). Polling is the agent's: no CI event wakes it, it checks at its time.
- **The line** (shared words, `chat.notice.followUp*`, `followUpLine` in the client): the agent's `about` quoted in the app's own sentence, "Ari volta às 18:30 para «ver o CI»" with "Cancelar" while it waits (web), with its day when that isn't today ("Ari volta em 31 out às 09:00 para «ver o CI»"), "Ari voltou às 18:30 para «ver o CI»" once it came, "Ari não volta mais às 18:30 para «ver o CI»" once canceled, and at its time "Ari voltou para «ver o CI»". The phone shows the same lines with it. (Superseded by the 2026-11-13 addendum: no line in the conversation.)
- **The prompt**: "How you work" gets one line (`finishWhatYouStart`): finish what you start; never end a turn on a promise you don't keep in it, do it now or, when it has to wait, set a follow_up and say when (named only when the run has the tool); after an approval or an answer go on at once and tell what came of it; do the work instead of asking whether to when the outcome was asked for; in long work, a short line now and then.

## Addendum 2026-11-13: the return leaves the conversation, and who may cancel it

The line said the return twice (above the reply that explains it, with two clocks and words that turned at midnight),
scrolled away, and nothing else knew it: the agent read "Ausente" while it was due back. Anyone who read the
conversation could cancel it, with no context. So:

- **No line in the conversation, in any state** (`isReturnLine`, `settledNotices` in packages/client): set, come,
  canceled, and the notice that woke the agent. Her reply says it in her own words, and her run's steps keep "Agendou a
  volta à conversa". The engine keeps the line as it was (`QUIET_NOTICES`, the agent's context text, the outbox job).
- **The bar above the composer holds it** while nobody works there: the live pill's box, bare and one line high (faces,
  the clock, "Ada retorna às 00:32 · her words", "+1", ⋯), so work taking the box moves nothing. Work comes first, and
  the return comes back when it ends. A thread's bar holds that thread's returns, a channel's or DM's its main
  timeline's. Her words show whole or leave the line. The time says its day only more than 12 h away, so the words
  never turn at midnight. Past its time while it waits on an answer (ADR 0131 §1) it reads "retorna quando você
  responder". ⋯ lists them ("Retornos", the pins list's build): a row goes to the reply of the run that set it, its ×
  cancels, no confirm and no undo. The phone's dock has the same line, and its sheet.
- **The same return elsewhere, read where the line's conversation is read (`channelReaderSql`):** the agent's list line
  `work.state = later` ("retorno às 00:32", after its work, its waits and why it is out; its face stays Disponível),
  the thread's chip (`laterAt`, "Retorno às 00:32", after everything else), and the task manager's "Retornos" (canceled
  ones move to "Terminadas hoje" with who canceled: `refs.canceledAt` and `canceledBy`).
- **The read:** `pendingReturns` (`follow-through.ts`), one statement from the outbox's pending `agent.follow_up` jobs
  (its partial index) to their lines by id: a return is listed while its wake is queued. It is held once its wake
  finds the agent's question unanswered: the line gets `refs.held`, and its `message.created` and `agent.status` go out
  once. A wake that is only late isn't held. `GET
  …/channels/{channelId}/follow-ups` gives a conversation's, refreshed by the line's `message.created`;
  agent-status, the thread list and the task manager read the same function. Setting, canceling and the wake also send
  `agent.status`.
- **Who may cancel** (`mayCancelReturn`, also on the server: 403 `follow_up.not_yours`): the person it is for (behind
  the run that set it, `refs.personId`), the agent's owner, and admins (who manage agents). Everyone else who reads the
  conversation sees it without the control. A return the system cancels at its time gets no inbox note for now.

## Later rounds

- Measure it in production too: count `ask_user` calls and replies with no tool call before them on questions about code or errors (the behavior eval covers it before shipping).
- The repositories block in `git/repos.ts`: pick the repository from context (recent work, the issue, the only connected repository) before asking.

## Consequences

- Answers take more tool calls (cost and latency) but come back with evidence; budgets still apply through the Model Gateway.
- Computer brains get a slightly different system text than the model brain for the same run; the prompt-cache prefix for the model brain is unchanged.

## Addendum 2026-12-10: a return ends where its work is done, and a helper comes back where the person asked

A return belonged to the one conversation that set it: a run elsewhere that did exactly what it waited for could
neither see it nor end it, so the agent showed as coming back to finished work. A helper working for another agent
could not set one at all (nobody reads the agents' DM), so the nudge made it wait inside its turn.

- **Every run reads its agent's returns for the person behind it** ("# Your returns still to come", `returnsBrief`: the
  five soonest, with where each waits), in any conversation that person reads, and ends one already done or no longer
  needed with `cancel_follow_up` and its id. The tool takes the id of a return set in another conversation when it is
  for the same person, who may cancel it there (`mayCancelReturn`); with no id it cancels this conversation's.
- **A helper's follow-up** (a run another agent handed work to, in an agents' DM) waits where the person behind the
  hand-off asked (`handedHome`), when the agent takes part there, so people see it and may cancel it; with nobody behind
  the hand-off it is refused and the helper answers now. It wakes the agent there once its run ended. Any other run
  wakes where it answers now, moved there (`moveRun`) or not. `runReturns` finds a run's pending returns wherever they
  wait, by the workspace's pending `agent.follow_up` jobs. The DM nudge tells a helper facing a slow wait (a build, a
  deploy) to set one and answer with where things stand.
- **A row goes to its run's reply only where the return is** (`orgReturns`): a helper's answer in the agents' DM is in no
  conversation people read, so its row in "Retornos" leads nowhere rather than there.

## Addendum 2026-12-20: two returns to the same item are one

Two runs of one agent, in two conversations, each set a return to the same pull request a few minutes apart, and both
came: two turns of the agent then did the same check side by side and posted the same result twice.

- **`follow_up` merges into a return already waiting** (`twinFollowUp`) when that one is the agent's, for the same
  person (or nobody), comes due less than `FOLLOW_UP_LIMITS.mergeMinutes` (10) from the new time and names one of the
  same alert or pull request numbers ("#4120", "PR 77", "alerta 4120", `numberRefs`). Waiting in the same place, it takes
  the new note too and wakes the agent once with both. Waiting elsewhere, nothing is set here and the result says where
  it waits; no words go on to another conversation. For a person it is only one in a conversation they read.
- A routine's resume, a helper's return (`own` unset) and a confidential thread's (ADR 0190) are never merged.
