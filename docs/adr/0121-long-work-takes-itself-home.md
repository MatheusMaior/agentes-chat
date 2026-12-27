# 0121. Long work that takes itself home

- Status: Accepted (built)
- Date: 2026-11-02
- Supersedes: background work (`start_work`, proposed and never built). Takes only ideas from the unmerged draft on `feat/agents-find-a-way` (ADR 0099 § Background work).
- Extends: ADR 0008 (runs), 0032 (brains), 0084 (agent status), 0089 (stretches), 0095 (hand-offs), 0097 (`decideTurnEnd`), 0112 (steering), 0114 (Cursor), 0118 (usage pause)
- Code: `packages/engine/src/works.ts` (move, updates, check-in job, queue, end, reconcile, views), `work-tools.ts` (the four tools), `executor.ts` (adoption, safety net, queue park, job yield, report home, wait/end hooks), `messages.ts` / `dispatch.ts` / `run-scope.ts` (`workKeepsThread`), `brains/select.ts` (`sessionFor`, `mayFallBack`), `agent-status.ts` (`work` line), `working.ts`, `recovery.ts` (`activeRunsIn`), `issues.ts` (`linkIssueToWork`, `setWorkIssueState`, `shareIssueWithEveryone`, `blocked`, `backgroundWork`), `notification-producers.ts`, `cancel.ts`, `continue-run.ts`, `context.ts` (prompt line, "# Your background work here"), `context/learn.ts`, `usage-pause.ts`, `notices.ts`, `events.ts` (`agent.work`); server `routes/app/issues.ts` (`POST …/issues/{id}/share`), `schemas.ts` (`WorkView`), `workers.ts` (sweep), `engine.ts`; client `lib/long-work.ts`; ui `components/WorkLine.tsx`; web `components/BackgroundWork.tsx`; phone `features/chat/WorkLine.tsx`; migration `0174_background_work.sql`; env `AGENT_WORK_MAX_PER_ORG`

## Context

- **One run holds the conversation.** An agent has one active run per conversation (`startOrJoinRun`, the `active` CTE of `insertMessageWithRuns`). A 40-minute task kept the working bar spinning for 40 minutes, and the agent couldn't answer side questions there.
- **`agent_runs.background` is a routine's run**: no person behind it, it never posts, it never falls back to the API. It can't be reused for a person's work.
- **Brains run long work differently.** The API model runs the loop; Claude Code keeps one process per (agent, session) and a single turn can last the whole job; Codex uses app-server threads; Cursor runs one `agent -p` per turn.
- **Live steering** reaches Claude Code at its next tool boundary and Codex app-server at its next model request; Cursor and the API model read messages at their next step.

## Decision

### 0. The same run steps out of the conversation

Going to the background starts no child run: the run already working keeps going and stops holding the conversation's slot. Permissions, audience, scopes, budget and the person behind it stay the same, the computer brain's session and process carry on mid-turn, and cards, hand-offs, proof and the controller keep working unchanged.

`moveToBackground` (`works.ts`), in one transaction: locks the run and claims it (`work_id is null`), posts the **anchor** where the run answers now (the agent's `say`; on an automatic move the cheap model's line about the work, else the `work_auto_moved` body code with the workspace language's words as the fallback; `meta.longWork = { id, auto? }`), inserts the `agent_works` row and, for an ask in a main timeline, makes the anchor the run's thread (`own_thread`). Asked inside a thread, the thread stays (threads don't nest). It then publishes the anchor, `agent.work`, an `agent.idle` marked `background` (the apps drop the run's live bubble) and a message on `run-work:{runId}` so the executor holding the run adopts it even when the tool ran through the bridge on another replica. The executor's `replyThreadId`, `where`, `ctx.threadRootId` and its events' `background` mark are mutable and follow the move.

`meta.work` already names a reply's tool block, so the anchor's meta is `longWork`; updates carry `workUpdate`, ends `workEnd`.

### 1. When work becomes background work

- **The agent decides**: `work_in_background({ title, say, next_update_minutes?, plan?, card?, card_issue?, description? })`, through the tool gateway and so the MCP bridge on every brain. Listed only for a run a person is behind (`runAuthority` → `person`), in a channel or DM people read, never in a mission's thread, an agents' DM, a routine's run or a run that already is a work (`workEligible`). The prompt line (`WORK_IN_BACKGROUND_LINE`) goes in "How you work" when the tool is there.
- **The safety net is deterministic**: a timer per execution attempt (`autoMove` in the executor) counts active time (`transcript.activeMs` across parks, waits excluded) and model calls, and moves an eligible run at `WORK_AUTO_AFTER_MS` (4 min) or `WORK_AUTO_AFTER_CALLS` (20), concurrently with a long computer turn. Its title is the thread's when a person wrote it, else a short name the org's cheap model gives the conversation in its language (`nameWork`: a thread, or a top-level ask with the few main-timeline messages before it; recorded with the run's agent), never the ask's own words; with no name it is empty (the line says "em segundo plano") and its card waits for a name. The same call words the anchor (see the addendum of 2026-12-08). The note reaches the brain like a check-in (an agent-only `work_check_in` notice, live on a steerable turn).

### 2. Every brain, one surface

The same tools everywhere (`work_in_background`, `post_update`, `steer_work`, `stop_work`) and the final message as the report. `post_update` is listed with `work_in_background` (a CLI lists its tools once per process) and refuses until the run is a work.

- `sessionFor`: a conversation run never takes a session that a work run or an active run shares, through any row that carries it (an earlier finished run included).
- A work's turn end drops the check-ins it never read (agent-only `work_check_in` notices, `dropWorkNotices`): the turn's text is the report. A work still in line at a turn's end parks there (`workStartsNote` when its turn comes), never ends `done`.
- `mayFallBack`: a work waits for its computer instead of switching brains. (Removed since: no run switches brains, ADR 0032's 2026-11-15 addendum.)
- No runner change and no protocol bump.
- An API-model work yields its job after `WORK_JOB_YIELD_MS` (1 h) at the loop top: it saves its transcript and queues its own `agent_run.execute` 10 s later. A single computer turn longer than the outbox's 6 h lease stays the known ceiling. (Raised since: the addendum of 2026-12-22 on long computer turns.)

### 3. Progress updates

- Updates go to the anchor's thread (or the ask's thread); the report goes **home** (`home_thread_id`) as a normal reply with `meta.workEnd = { id, status }`.
- `post_update({ text, next_update_minutes?, plan?, important? })`: plain text ≤ 500, credentials masked; 5 min between updates unless `important` (then 1 min); the promise clamped to 5–20, default 10.
- **Check-in** (`agent_work.check_in`, deduped by work, seq and due time): a nudge the agent alone reads, then after `graceMs` (3 min) the server's own update (`work_auto_update`, worded from the run's automatic status line), and a new promise in 10 min; compare-and-set on `update_seq`; the fallback carries the promise it was queued for (`due`), so a wait that restarted the timer drops it. A work 15 min old without a card gets one from its own `card` check-in, queued at the move, whatever its updates did.
- **Waiting** (approval, question, usage pause, its computer, the line): `next_update_at` is null and no timer runs (`pauseWorkTimer` from `finished`); the card that stopped it is the update; on resume the promise starts over with 10 min (`resumeWorkTimer`).
- The report notifies the person behind it as news of its own (`work_end:{id}` group, so it pushes); updates never notify; the asker follows the anchor's thread.

### 4. Tasks board

A card when the agent sets `card` (or names one with `card_issue`), when the run already works on an issue, or when a live work reaches 15 min. An existing issue is linked, its `criteria` untouched. A new card: the work's title, the agent's description or the excerpt of the ask, assigned to the agent, `source = { type: "agent", workId, channelId, messageId }`, `channel_id` = the conversation's (seen by who reads it; **Mostrar para todos** clears it: only a work's card, by who asked for the work, the card's creator or an admin, with a `shared_everyone` activity line; the apps offer it only for a DM's or a private channel's card). `card_issue` links only a card the asker can read, in the work's conversation or workspace-wide; otherwise a new card is made.

| Work | Issue status | Blocked badge |
|---|---|---|
| Queued | `todo` | – |
| Working | `in_progress` | – |
| Waiting on a person, paused, its computer | its stage | `issues.blocked = { reason, since }` |
| Failed | its stage | `{ reason: failed, text: errorCode }` |
| Done | `done` (or kept `in_review`) | cleared |
| Stopped | `todo`, activity "work_stopped" | – |

Every update is an `issue_activity` event `work_update`. The plan (`[{ id, text, state }]`) shows as "Plano do agente", apart from the people's criteria. `IssueView` carries `blocked` and `backgroundWork` (the work's view).

### 5. Agent status

`AgentStatusKind` gets `work`; `AgentStatusLine` gets `since`, `count`, `second` and `wait`. Precedence: the agent's own words > its works > a conversation run's line > wait lines. A title shows only where everyone may read it (a public channel); elsewhere the line says "Trabalhando em segundo plano". The time leads the line ("Trabalhando há 20 min: X"), so a line cut to fit loses the end of the title, never the time. A live work makes the agent busy. `listWorkingRuns` carries `work` (title, plan progress, since); `workingNow` makes it `kind: "work"`.

### 6. Conversation UX (web and phone)

- Work runs never drive the conversation's working bar: their events carry `background`, and `activeRunsIn` marks them so.
- The anchor's **WorkLine** (`packages/ui`, phone `features/chat/WorkLine.tsx`, one view model `workLine` in `packages/client/src/lib/long-work.ts`): "Em segundo plano · 12 min · próximo update em ~8 min", the queue, "Aguardando sua aprovação", "Pausado no limite do plano · volta às 14:00", "Terminou em 38 min", "Não terminou", "Parado por Bia aos 12 min"; the last update as a second line; Abrir thread (only where no thread line already opens it), Tarefa #42, Ver resultado, Parar. Plain text that wraps.
- The agent stays free: an own-thread work no longer matches the join rules, and an in-thread work is excluded explicitly (`workKeepsThread` in the `active` and `floor_runs` CTEs and `startOrJoinRun`). A reply in the anchor's thread joins the work run (live on steerable brains).
- A new run in the conversation reads "# Your background work here" and has `steer_work` (forwards the person's messages unchanged into the work's inbox, live when it can) and `stop_work` (through `cancelRun`, so `mayStopRun` decides).
- **Parar** calls `POST …/runs/{runId}/cancel`; who may is computed by the apps as for any run (who asked, the agent's owner, an admin); the line is broadcast to everyone, so it can't carry a per-reader flag, and a refusal shows as a toast. `stopRun` closes the work home at once ("Parado por …").

### 7. Limits and safety

- Caps (counted under a per-workspace advisory lock): 3 live works per agent (`WORK_LIMITS.perAgent`), `AGENT_WORK_MAX_PER_ORG` (default 10) per workspace. Past a cap the move still happens and the work is `queued`: its run parks at the loop top (`waiting_input`, `waitingForBrain.code = "work_queue"`); ending any work releases the oldest that fits (`releaseQueuedWorks`) and queues its run; a run released while it parked wakes itself.
- Usage (ADR 0118): a work is long work by kind; in `usageWaitPlace` works go after conversation runs and before routines.
- Budget, the tool-call backstop and stretches apply unchanged. `continueRun` carries `work_id` and reopens the work in its own thread.
- A run that ends `done` without finishing (out of steps, stuck, its brain cut off) posts its closing line home with `meta.workEnd = { status: failed, errorCode }` (`run.too_many_tool_calls`, `run.stuck`, `run.brain_interrupted`); `endWork` takes that status. Its wrap-up note asks for the report (`WRAP_UP_WORK_NOTE`). The call count moves a run only after 90 s of active time (`WORK_AUTO_MIN_MS`).
- Failure: the end goes home with `meta.workEnd = { status: failed, errorCode, errorParams, lastUpdate }` (a stop: `byUserId`, and `bodyParams.byName`), worded by the apps (`workEndBody`), the card gets the blocked badge, `run_failed` notifies as before.
- Restarts: a work run is an ordinary run for `recoverStaleRuns`; check-ins are outbox jobs; the recovery worker also runs `reconcileWorks`, which closes once (`finished_at is null`) a work whose run is terminal and releases what fits.
- No duplicates: updates are tool calls in the one executor holding the lease; the fallback and the agent's update race on `update_seq`; the end on `finished_at`; the move on the locked run with `work_id is null` and the unique anchor.
- Learning (ADR 0120) ignores work runs when it checks whether the agent still works in that conversation.

### 8. Data

Migration `0174_background_work.sql`: `agent_works` (with `org_id`, `anchor_message_id` unique, partial indexes on live and queued), `agent_runs.work_id` (FK, set null on delete; partial index), `issues.blocked`. The work's current run is its newest run with that `work_id`.

### 9. Tests

`packages/engine/test/works.test.ts` (move and freed conversation, flat DM, in-thread ask, steering and `stop_work`, the safety net by time and by calls, check-in nudge/fallback/race/redelivery, update gaps and clamps, waits, cards and their stages, the 15-minute card, caps and the queue, the workspace cap, the sweep twice, status lines, Continuar), `engine-brains-line.test.ts` (a steerable brain gets the check-in live and keeps its session while a conversation run gets another; a brain that reads at its turn's end gets it next turn and the server's line covers the silence), `apps/server/test/long-work.test.ts` (the anchor's view, `agent.work`, `background` in active runs, Parar refused to others and closing it home), `apps/mobile/test/features/long-work.test.ts` (every line state in both languages, status lines, badges, server bodies, `workingNow`).

### 10. The owner's decisions (2026-11-02, approved as recommended; ADR 0124)

- **A card from a DM or a private channel stays private** to who reads that conversation; Mostrar para todos stays the way to show it to everyone (`works.test.ts` holds it).
- **Continuar after a provider error**: a work whose run failed with `run.provider_error` or `run.provider_unavailable` shows Continuar under its end (`workContinuable` in the apps; `continueRun` takes the work's `result_message_id` and marks `meta.workEnd.continuedRunId`). It carries the same work, as Continuar at the step limit does.
- **A finished anchor keeps no promise**: the line says "Terminou em N min" (or the failed or stopped wording), the anchor's text is dimmed, the server's automatic anchor never promised one (since 2026-12-08), and an agent's anchor drops a last sentence that promises a time (`workAnchorBody`). `say` no longer carries a time: the line under it does.

## Left out

- Works for unattended runs and for missions (missions keep their own plan and progress).
- A Bloqueado column: a badge for now; one enum value later if wanted.
- "Continuar agora" on the paused line: the usage pause card in the work's thread has it.

## Addendum 2026-11-05: moving a run out of its thread

Asked inside a thread, a work kept the thread, and nothing could change that: `replyThreadOf` was fixed at the start and `post_message` refused the run's own channel. `post_message({ channel, text, move_here: true })` now posts at the top level of that channel (the thread's own, or another) and calls `moveRun` (`works.ts`): `agent_runs.channel_id` is the channel, `thread_root_id` the trigger (so `replyThreadOf` is null), and a work gets `channel_id`, `home_thread_id` null and `own_thread` false, so its updates and report land there too. Every later wake reads that row. A line stays where it was (`meta.movedOn`, `bodyCode` `moved_on`, the link as a message pill); it routes to nobody. The executor follows through `adoptWork`, which reads `channel_id` too, on the same `run-work` topic. `movableRun` holds what `workEligible` holds, minus the work checks: a person's run in a conversation people read, outside a mission's thread. A person writing in the old thread afterwards starts a new run there. A work's anchor stays where it was posted.

## Addendum 2026-11-06: a person who writes to a working agent gets an answer

A reply in the work's thread joined the work run. The run was deep in its own job, so the person got the quick reply's fallback ("Still on it (7 min). I'll read your message after this step.") instead of an answer, though moving the work out of the conversation was meant to keep the agent free to talk.

- **A reply turn answers.** A running work never takes a person's message (`workTakesPersonMessage` in `run-scope.ts`, in the `active` CTE of `insertMessageWithRuns` and in `startOrJoinRun` for a person's message). The message starts an ordinary run. In a channel, a reply in the thread a live work posts to (its anchor's, or the thread it was asked in) is addressed to that agent with no mention (`work_thread` CTE, `meta.forWork`, so the router stays out), unless it names a person: then it talks to them and the router decides. In a DM the agent is addressed anyway.
- **It knows the work.** "# Your background work here" (`workBrief`) now carries each work's last three updates and latest steps (the talker's `stepLine`, its narration included) next to its title, minutes and plan, and tells the turn to answer a question about the work from them, and to pass a change on with `steer_work` and say in one line that the work takes it at its next step. `steer_work` moves the message into the work's inbox (live on a steerable turn), only while its run is still active (checked in the same update), so a work that ended meanwhile refuses it and the reply turn keeps it. The work keeps running.
- **Still taken by the work:** a work waiting on something a person's message moves (browser help, another agent's answer) with no wait for its computer, line or plan; answers to its questions (`answered`); agents' messages (`workKeepsThread`, unchanged).
- **The computer's room.** The reply turn is a person's turn (rank 0, `personWaiting`): it skips the agents' spacing and may take the person's reserved slot. A work run no longer carries `personWaiting` on a later claim, so it never holds that slot against the person beside it, and in the computer's line it ranks as asked work (`roomAsked`, never `roomPeople`, even one its first turn set before it moved), so the reply turn goes ahead of it. A work's first turn that took the slot before it moved keeps it until that turn ends (the runner holds the slot by request; releasing it mid-turn would need a protocol step).
- **A foreground turn keeps the queue,** and its fallback line says what happens: the agent is in the middle of a task, can't answer yet, the message is queued, and it reads it at its next step or, on a computer brain that didn't take it live, when that round of work ends (`talker_status` `reads: "turn"`, `work.statusReplyTurn`).
- **The last update once.** In a thread view the work's updates are the messages under its anchor, so the anchor's line drops "Último update" there (`workLine` `inUpdatesThread`, web `MessageWorkLine inThread`, phone `MessageWorkLine` inside its thread).

## Addendum 2026-11-06: the step line says what the agent is doing, and a question card holds a question

A turn of 40 s showed only "pensando…": the working-text hold (`createDeltaPublisher`, `WORKING_TEXT_MAX`) keeps what the agent writes between calls out of the chat, and a computer brain's own calls (Claude Code's Read, Grep, Edit; Codex's shell) sent no `agent.tool`, so the step line had nothing to say.

- **Its words, never a message.** What the agent wrote since its last call is held per run (`holdStepWords` in `events.ts`), and its next call's `agent.tool` start carries the first sentence, plain, on one line of at most 120 characters (`said`, `takeStepWords`). A model brain's narration is its first call's. A computer brain's own call sends `agent.step` (`tool`, `said`) as it starts when the runner says so (`tool_started`: Claude Code and Grok Build, ours through the bridge left out), else once it ended (Codex and the others, an older runner); words that read like a key or a token are masked, and the silence word is never them. Neither is stored or posted, a background run sends neither, and the right hand's are scrubbed of sign-ins.
- **The step line** (`waitStep`, `barStep`: the bar above the composer while the row waits for words, web and phone) shows the words quoted (`chat.wait.said`), else the running call's verb, else a computer brain's own call's (`Read` → "mexendo nos arquivos do PC"), else "Pensando…". Each new call replaces it. The words show only past 5 s of the turn (`STEP_WORDS_AFTER_MS`): a quick answer shows nothing new. The answer arriving ends the waiting row as before, and its tools stay folded under it ("Usou N ferramentas").
- **No card cuts silently.** An approval's title and detail that don't fit end in "…" (`cutMarked`); a message an agent asks to post shows whole up to that cap.
- **A card holds one short question.** `ask_user` refuses a question over 300 characters (`QUESTION_MAX_CHARS`, `questionTooLong`) and says to write the explanation first (posted above the card) and ask one short question with choices. A `why` over 1000 characters is refused (`WHY_REFUSAL`), no longer cut. A reply on its way to a question card (ADR 0097 `ask_card`) that is longer than a question is posted whole instead (rule `ask_long`); the card no longer cuts it at 1000 characters.
- **Why it asked at all.** The follow-through judge read an answer to "what is missing?" as "listed what's missing instead of asking", nudged the agent to ask, and its next turn re-checked, corrected itself and became the card. The `ask` criterion now says a list that answers such a request is done. "# How you work" says what the agent's permissions allow and can still be undone (a form saved before submitting) it just does; sending for review stays among what needs a person.

## Addendum 2026-11-12: what a person passes on to a work is followed through

A reply turn passed a person's next step on to a work ("then post the summary in #team") with `steer_work` and said the agent would do it once the work was done. The work read the message, ended with its report without doing it, and nothing started the agent again: a message the work read counted as handled, and the reply turn had promised for a turn that never comes back.

- **Only its asker steers a work.** A work acts on its asker's access, so `steerWork` puts only the messages of the person who asked for it (`requested_by_user_id`) into its inbox and live delivery, marked with the work (`meta.steeredWorkIds`) and its run (`meta.steeredRunIds`). Anyone else's never reaches the work: it is marked with the work, kept on the work's anchor (`meta.heldAsks`, under the work's row lock, as its end takes it), and the reply turn says in one line that it runs once the work ends or is stopped, as them, with their own access: a correction from them becomes their own step after the work. The work reads its asker's with `PASSED_ON_NOTE` (`renderSteered`, between steps and live through the `workId` hook): do it before finishing, and say in the report what it did with it, or why not.
- **No other way in.** A work waiting on a person's help takes only its asker's messages (`workTakesPersonMessage` at the insert, and `mayJoin`, which every join goes through, the rest of an inbox handed on included). A work's question that names no one is its asker's (`postPauseCards`), so another person's reply neither answers it nor resumes the work. A work back from a decision reads only what was said for its asker meanwhile (`whileHeld`: their messages, and the agent's own lines only from runs working for them). A work never catches up on its conversation after a usage wait (`isCatchUp`).
- **Each end follows up what is due, once.** One predicate, `continuableEnd` (`runs.ts`), says whether Continuar can go on from an end, for `continueRun` and `endWork` alike: a person's stop, a step-limit or stuck reply (`meta.stepLimit`), or a work its AI provider cut off. At any `done` or `failed` end, `endWork` (in its transaction) takes the anchor's kept asks into an `agent_work.follow_up` job keyed per ending run. At an end Continuar can't go on from (done; its brain cut off, our error, an empty reply, no AI, a restart that cut a tool), it adds its asker's: what its runs read (`steeredMessageIds` steps) and what is still unread in the ending run's inbox, which leaves the inbox so its release doesn't hand it on too (a reply turn's own message can't start a second run and was lost). At one it can go on from, those stay with the work: its transcript holds what it read, `transcript.unreadAsks` the rest, which `continueRun` hands to the next run while each author can still post there. A restart's cut (`failInterrupted`) ends the work before it releases the inbox, and a pause on a decision (`releaseHeldInbox`) hands on only what wasn't passed on to the work. A person's stop follows up what never reached the work and its asker's unread asks, each told the work was stopped, so it does what still makes sense or passes; what it read stays in its transcript for a Continuar.
- **One follow-up per person.** The job (`followUpWork`) locks the work and, for each person who wrote the asks, while they may still post there and ask the agent, writes an agent-only `work_follow_up` notice where the work reports (its channel, `home_thread_id`), or, when the work went on where they aren't (`moveRun`), where they asked, told not to pass on what it did or found there. Each notice quotes only that person's messages, each cut at 4,000 characters, with a short body nobody reads. Each notice starts or joins a run on that person's own authority (its server-set `refs.personId`, `authority.ts`, like a GitHub event's), so nobody's ask runs on another's reach and the right hand never decides a card of one person's for another. A retry finds the notices already written for that end (`refs.endRunId`).
- **Quiet when the report covers it.** The notice is an informing one (`reply-policy.ts`): "Do now what they asked that the work didn't do and didn't say why not, then tell them what came of it. If the report says it did, says why not, or says it waits on them, pass: nothing is posted."
- **The reply turn.** "# Your background work here" passes on a next step for after the work too, says in one line what `steer_work` answered (the work takes it on, or it runs after the work, as them), and never says the turn will do it later itself. `steeredByOthers` also looks where the runs were asked, so a run sent on elsewhere (`moveRun`) keeps another person's words as theirs.
- Tests: `works-passed-on.test.ts` (end to end with the asker: passed on, read with the note, one follow-up that passes; another person's ask that needs her reach, which never reaches the work and whose follow-up, as her, can't use the owner's; a follow-up that acts; two people: one follow-up each on their own authority, the right hand deciding only the owner's card, the job again writing nothing; the unread taken at a done end; a brain cut off and a restart's cut, both followed up, unread included; a pause on an approval keeping the work's messages; the step cap keeping the unread for Continuar; a failed work going on with Continuar, then one follow-up of both asks; at an end Continuar can go on from, another's ask followed up now and the asker's dropped for someone who can no longer post; a long message cut; none for a work nobody passed anything on to, at its end or a stop; the note only in its own work, between steps and live; another person's words still counted after a move; no other way in: a wait on help, the inbox sweeper, a catch-up, a resume, an inbox handed on, a question that names no one; a stop while waiting on an approval, followed up and told so; a moved work, followed up where she asked).

## Addendum 2026-11-14: what comes for a work after its report goes home too

A work that asked other agents something and ended its turn reported home with the answers still out. Each answer then woke the agent where the ended run pointed: the anchor's thread. The result the person was waiting for (the files, the summary) landed under the anchor, after the report, where nobody looks once the work says it ended; in the conversation the agent later spoke of things the person had never seen.

A notice for a run whose work ended and had its own thread (`deliverNoticeToRun`, `workHome` in `run-resume.ts`) is now written where the work reported: its channel and `home_thread_id`. The run it wakes is triggered there, so it answers in the conversation. While the work is on, a notice still lands in its thread; a work asked inside a thread keeps that thread, as before.

## Addendum 2026-11-15: work handed between agents reports where the person asked

The right hand handed a person's ask to another agent with `tell_agent`. The delegate worked in the two agents' DM (or in a task's conversation), which no person reads: `movableRun` refused it, so it had no `work_in_background`, `post_update` or card, and its progress and report reached the person only when the right hand woke to relay them. Each delegate's reply woke the right hand again.

- **A handed work.** `handOverWork` runs right after a hand-off starts its run (`tell_agent`, and the right hand handing a task, `askAgentToImplement` with `by`). When a person is behind the chain (`handedHome`: the run answers hand-offs, `consultationOrigin` names the person's conversation, the authority is `person`), the run becomes background work with `how = 'handed'`: `channel_id` is the person's conversation and `handed_thread_id` its thread there, `home_thread_id` stays the run's own reply thread where it runs (the executor posts its report there unchanged), `anchor_message_id` is the hand-off's message and `consultation_id` its row (migration 0281). Nothing for a heads-up, a routine's chain, a run that answers agents only, or a run the hand-off only joined (it keeps its own course). A handed work's run keeps taking other agents' notes where it runs (`workKeepsThread`).
- **Its updates and report go home.** `updatesThreadOf` and `workHomeThreadOf` read `handed_thread_id` for a handed work, so `post_update`, the server's update and an end line post in the person's conversation as the delegate. `endWork` copies the report the run posted where it ran into the person's conversation (`meta.handedReport.fromMessageId`); the copy is the work's result. `work_in_background` from such a run makes the same handed work.
- **Its card.** It gets its card at once (`ensureWorkCard`): the task it was handed, or a new one made by the agent that handed it, from the person's conversation, seen by who reads it. `setWorkIssueState` moves it To do → In progress → Done with no `update_issue`.
- **What the apps draw.** `WorkView` carries `handedBy`, `askerRunId`, `planStep` and `result`. The reply that handed it carries `handedWorks` (on its run's last message in a list; live through `agent.work` and the client cache). The line reads "Handed to Atlas · working on it · step 3 of 5 · 2 min", amber while it waits on the reader, "done in 10 min" with See the result; the pair row for that hand-off goes. The delegate's messages in an agent's DM show its name, its question card says "Atlas asks you", and its updates carry no tool block.

## Addendum 2026-11-19: a reply turn's promise about the work is the work's

A reply turn beside a running background work could say it would bring what the work finds once it ends. The follow-through judge read that as the reply turn's own unkept promise and nudged it to go on, so the reply turn started doing the work itself, and the person's next messages went into a turn that wouldn't read them for minutes. `comesBackHere` doesn't count a work asked in the main timeline (its updates go to its own thread), on purpose: a new request beside it must still be kept.

The judge now reads the titles of the agent's own work running in the background in the conversation (`background_work`, from `liveWorksHere`, for a run that isn't that work; read again only where the run's context found some, `WORK_BRIEF_HEADING`, so a run with none costs no statement), and a promise about what that work will bring (its findings, its result, word when it ends) counts as kept by it: done. A promise about anything else still gets its nudge.

## Addendum 2026-11-19: the line before shorter work (ADR 0207)

`work_in_background`'s `say` is what a person reads at once before long work. Work of seconds to a couple of minutes (a search, a page in the browser, a few files) had no such line: until the reply, the person had only the step line. `say_now` (ADR 0207) is that line for the rest: one short line, once per run, posted at once where the run answers. It doesn't apply to a work (`workId`: its voice is `post_update`, and the tool says so), and the prompt says never to call it with `work_in_background`, whose `say` already is the line. A line said before a run moves to the background stays where it was posted, and the anchor comes after it.

## Addendum 2026-12-04: the anchor's line is a card on the web too

Under the anchor the web drew §6's line in a grey plate ("Em segundo plano · 2 min · próximo update em ~9 min", the last update under it, Parar as a word), while the phone had moved it into the conversation's card. The web now draws that card (`AnchorLine` in `apps/web/src/components/BackgroundWork.tsx`): the card's frame (the hairline and the cut corner, as a reply's tools), the agent's face in its aura while it works, "Em segundo plano" on the face's top with the stop square ending that line (`StopTaskButton`, "Parar: <title>" to a screen reader), the state as the hand-off line's badge (`handedLine`: "Trabalhando", "Esperando sua resposta", "Pronto") with its facts and ways in (Abrir thread, Tarefa #, Ver resultado) under it; under a hairline, what it asks or its last update, and when it says more as a line of its own (`nextUpdateLine`, which the phone's card reads too). Under 420px of the message's width the state goes under the face across the card (a MediaRow). A task's page keeps the plain WorkLine.

## Addendum 2026-12-08: a move the server made says what the work is

When the safety net moved a run, the anchor was the same sentence for every work ("This will take a while, so I'll keep going in the background. I'll post updates here, the next one in about 10 min."), a system line in the agent's voice that named nothing, and it repeated the next update the card's line already shows. When the cheap model couldn't name the work either, the card said only "In the background": nothing told the people what the agent was doing.

- **The anchor names the work.** `nameWork` (`thread-assess.ts`) asks the org's cheap model, in the one call that names the work, for the line the agent posts: first person, the conversation's language, what it works on, that it goes on in the background and posts updates here, no time and no promised result. The model reads the run's own message marked `[the ask]`. That line is the anchor's body, with no `bodyCode`. A person's thread title still names the work, and the call is made for the line alone. When the model gives no line (no cheap model, a failure, a confidential thread), the anchor keeps `work_auto_moved`, whose words no longer carry a time in any language. `bodyParams.minutes` stays only for phone builds whose words still promised it. `work_auto_movedOver` is gone: the server's line has nothing to drop once the work is over.
- **The agent speaks first.** The note the run reads after an automatic move (`autoMovedNote` in `work-tools.ts`) asks for a `post_update` right away, in the agent's own words, saying what it is doing. The card shows that update under its title within one step. The first update has no gap to wait. When nothing named the work, the note also asks for `title`: `post_update` takes it only while the work has none, and gives it to the work's own thread when that thread has no title or only the cheap model's.
- Tests: `works.test.ts` (the model's line as the anchor from one call that marks the ask; the server's line without a time when the model gives none; a person's thread title with the model's line; `post_update` naming an unnamed work and its thread, a named work keeping its title; the safety net's note asking for the first update and a name), `apps/mobile/test/features/long-work.test.ts`.

## Addendum 2026-12-10: a person reaches their work from any conversation they read

"# Your background work here" and `steer_work` reached only works homed in the run's own conversation, so a person who
changed their mind about a work elsewhere (in their DM with the agent while it worked in a channel, or about a work
another agent handed it) was never heard by it, and the agent went on with the old plan.

- **The brief lists the works the run's person asked for** (`liveWorksHere`, `workBrief`), here and in any other
  conversation that person reads, each with where it is. `steer_work` and `stop_work` take those too. Nobody else's.
- **The follow-through judge** reads those works as keeping a promise about them, as one here does.
- **News about a work's own item** (ADR 0156's events): a merge or a comment on the pull request a live work opened
  reaches that work's run at its next step (`deliverNoticeToRun`), not a second run beside it. A work held on a decision
  (its own merge's approval) still gets one: that run reads nothing new until the decision comes.

## Addendum 2026-12-11: a work is its thread's (#1870)

"# Your background work here" counted every work of the agent in the run's conversation as the run's own, whatever
thread it was asked in. With the agent in two threads of one channel, a work asked in thread A showed in thread B's
context as B's own ("You are already working on this in the background"), with no place on its line, and B answered
about it, passed messages on to it and could stop it; `stop_work` (`workRunId`) checked neither the conversation nor the
thread.

- **A work is its thread's.** It belongs where it talks: the thread it reports to (`workHomeThreadOf`: the thread it was
  asked in, the main timeline when it was asked there, a handed work's `handed_thread_id`) and, for a work asked in the
  main timeline, its anchor's thread, the card's replies, which address the work without a mention (`forWork`) whether
  its updates stay on the card or, for an older work with `ownThread`, go there (`updatesThreadOf`); a work the
  requester moved with "Continue in a thread" (addendum of 2026-12-20) has that thread as its home. A handed work's
  anchor is the hand-off's note in another conversation, so it talks in its `handed_thread_id` alone. `worksHereSql`
  (`works.ts`) holds that against where the run answers (`replyThreadOf`; a run named without its trigger reads the main
  timeline's). Nothing is stored: `agent_works` already held both threads.
- **The person still reaches theirs, as elsewhere.** The addendum of 2026-12-10 stands: the run's person reaches the
  works they asked for in any conversation they read, now in any thread of one too (`worksReachedSql`). A work of theirs
  that isn't the run's own where it answers is told with where it is, like one in another conversation: "in a separate
  thread", or "in the main conversation outside this thread" from a thread, the words of the addendum of 2026-12-20; the
  brief says a work with a place runs there, not here, and isn't this conversation's work. Anyone else's work in another
  thread is neither in the brief nor reached.
- **One reach for every reader.** `liveWorksHere` (the brief, the tools listed, the follow-through judge's
  `background_work`), `steerWork` and `workRunId` (`stop_work`) read the same works. `stop_work` takes what `steer_work`
  takes, the run's own works here and its person's elsewhere, as the addendum of 2026-12-10 says, and nothing more; who
  may stop one is still `cancelRun`'s. The anchor's Parar (`POST …/runs/{runId}/cancel`) is unchanged.
- In a channel whose agents reply in threads (ADR 0214), each top-level ask is a thread of its own, so a work there is
  the run's own in its thread only.
- Tests: `works.test.ts` (a work asked in thread A: another person in thread B or the main timeline has no brief, no
  tool, and `steer_work` and `stop_work` are refused while the work runs; its asker in thread B reads it "in a separate
  thread" and steers it; thread A reads it with no place, steers and stops it; a work asked in the main timeline, with
  or without `ownThread`, read there and in its card's thread by anyone, kept from another thread but for its asker, who
  reads it "in the main conversation outside this thread"), `handed-work.test.ts` (a work handed for a person's thread
  A: another person in thread B or the main timeline gets no brief, no tool, `steerWork` and `workRunId` refuse it and
  the work and its run are unchanged; its asker in thread B reads it in another thread; thread A reads, steers and stops
  it).

## Addendum 2026-12-25: a work's tool called after it left the list answers

`steer_work` and `stop_work` are listed while a live work is there, so a work that ended while the agent thought, or the
run's own move to the background, took away tools its prompt had just named: the call came back as an unknown tool. A
call now finds the four tools whatever is listed (`ListedFor.calling`), on every brain, and each says why it doesn't
apply and what to do instead. `withdraw_request`, listed only while a request is open, does the same.

## Addendum (2026-12-20): Continuar after a step limit is gone

By ADR 0015 (addendum "no step limit"): `continuableEnd` is true only for a person's stop and for a work its AI provider cut off. A reply that carries `meta.stepLimit` from before is a plain past line and cannot be continued (`run.not_continuable`).

## Addendum 2026-12-20: what agents send waits for the work, never beside it

An agent's own follow-ups and notices, and another agent's mentions and asks, each started a run of their own in a
channel's main timeline while the agent already had a turn at work there, and one beside a work asked inside a thread.
Several turns of one agent then did the same reads and posted the same result, each unaware of the others.

- **A message an agent wrote reaches the agent's turn at work as a person's does** (`startOrJoinRun`): in a channel's
  main timeline it joins the queued or running turn that answers there, as the router's pick of a person's message does.
  `mayJoin` still keeps principals apart: what is for someone else gets a turn of its own.
- **In the thread of a work that leaves it to the agent's other runs** (asked inside a thread, `workKeepsThread`), it
  waits for the work's end (`afterMessageIds`, `waitOnRun`) and then gets a run of its own that reads what the work did
  and leaves alone what it already did. A person's message there still gets a reply turn at once, and a Continuar never
  waits.
- Tests: `delivery.test.ts`, `works.test.ts`.

## Addendum 2026-12-20. Background work stays in the conversation

A person could ask in a DM, see progress and a question move under an unfamiliar message, get the answer back
in the DM, and click a choice there that sent the next turn back under the progress message. A correction sent
to both places could even produce two answers. The server had coupled freeing the conversation's slot to
opening a thread. A thread also became a second, implicit address for tools and replies.

**Keep the conversation until the requester chooses a different one.** The existing reply policy selects the main timeline or a thread when a turn
starts. Both voluntary and automatic background work keep that address. An active exchange postpones the
automatic change until the last line, question, decision or message read from a person is four minutes old.
Moving a conversation explicitly still works. Keep existing threads, including work already using its own
thread and hand-offs between agents. No history is copied or rewritten.

- **An optional action on the progress card.** A person who asked for a live or queued job in the main
  conversation can choose “Continue in a thread”. Nothing waits for this decision. The progress card
  becomes the root, opens the thread and stays in the main conversation as the way back into the work.
  With earlier replies, “Continue in this thread” reuses their thread. Opening the replies alone changes no destination.
  Closing the panel only changes what the person sees. “Continue in the main chat” on the thread's
  root brings the job back. Both clients use the same choices. Only the requester can move the work
  on the card. Lodi and connected MCP apps cannot move it on their behalf. Work that started in another thread,
  legacy progress threads, hand-offs and confidential conversations keep their existing rules.
- **One destination for new messages and open decisions.** The server checks the requester and their
  current permission to post. Each action sets a destination, so duplicate clicks are safe. The run,
  work, unanswered questions, pending approvals, secret forms and their inbox links change together.
  The same message ids keep each decision actionable once. No new notification or agent turn is needed.
  A card with replies or an approval shared with another run prevents the move. Answered cards, earlier
  updates and other jobs stay where they were. A live job appears in Threads before its first reply.
  Returning to the chat leaves no empty entry behind. Existing replies, titles and thread state survive.
  On return the server tells every open client whether a thread remains, its reply count and whether
  it is idle. The sidebar and the link below the card stop asking for a reply there before the list
  refreshes. A different job can still be waiting there. Each reader's personal status stays private.
  A discussion under the card keeps the work's title in Threads and Recents unless it has its own name.
- **A move during generation.** The worker and the move lock the same run before posting a card or
  report. A delayed worker reads the current destination in that transaction. A delayed notification
  reads the card's current location. The apps remove moved messages from the old list before refreshing
  both views, so a saved chat cannot put the question back above the wrong composer.
- **One progress card.** In the main timeline a progress update refreshes the anchor's latest line and the
  task board. If the anchor is gone, post the update in the conversation. Keep progress messages in real
  threads. The card names the job and opens the pending question or approval, then the result, by its
  actual message and thread. Missing, confidential and inaccessible messages keep their usual visibility
  rules. On Android the native stack reserves the conversation bar's height so the list cannot cover the
  title, Back and the menu when returning from a thread. The iPhone's floating bar stays as it was.
- **A reply goes where it was made.** On web and phone, Reply on an inline job quotes it in the same
  conversation. Starting a thread is a separate action. A choice or interactive block on a report replies
  beside that report even if the channel preference changed. For older jobs, require the exact artifact on
  the public report before redirecting an answer away from the old progress thread.
- **Keep parallel requests apart.** In the main conversation, a decision and a report quote the original
  request when it is safe to show it. The server resolves quotes of a work card or report from stored messages.
  An intermediate message such as a file preview before a question carries `workReply`. Reply quotes it in
  place and addresses its stored run's job only while the conversation matches. It never selects a question.
  The file's own comments remain available separately.
  A correction to a particular job cannot be forwarded to or stop another one. A new request can start while
  the first is waiting. A background question there accepts a response on its card, a direct quote, or a
  matching typed option when a single asking run has one visible question offering it. A bare reply with
  two asking runs settles neither. A quote of a live progress card narrows the choice to that job. Two
  questions on the same job offering that option still need a specific question. A removed, moved or
  expired card cannot take an option. These rules follow a job into its card's thread and back. Another
  request in that thread can start its own task while the first question remains open. Foreground
  questions and jobs started inside existing threads still accept free text.
- **One report.** A draft reopened by a correction or a turn-end check stays private until the run ends.
  A revised report replaces it. If the agent ends silently the saved wording still goes out with the files.
  For short requests read during the work, check whether the same visible report explicitly covers each one
  before starting another turn. This check is limited to the requester's own plain text and a successful
  report in the same conversation. Require a calibrated score of at least 0.95 for each request. A binary
  yes gives no measure of confidence. Skip the check for more than eight messages, requests over 2,000
  characters or a report over 12,000 characters. Never judge a truncated text. Recheck the messages in
  the transaction and record the covered ids on that run. An unread request, another person's words,
  a stop, uncertain coverage or a failed check still gets follow-up. Identical words in two deliberate
  conversations are independent.
- **One recovery action.** When the conversation shows a failed work with Continue, the original
  request drops the separate retry for that exact run. An unrelated failure, a newer run and a report
  outside the loaded history keep their own receipts. The card points to the report with its reason.
  Key, model and support actions stay beside it. Continuing marks that report as resumed in every
  open client so it cannot still ask the person to start over. A different job, another answer or a
  temporary busy response cannot dismiss Continue. The requester can resume their own job even when
  someone else owns the agent or started the thread. The server still checks every attempt.
- **Stopping has one visible outcome.** The cancellation endpoint, the worker and recovery can all observe
  the same stop. The work owns its final message and, for an interrupted run that can resume, its Continue
  action. Keep drafts in the transcript. An old run cannot close an already resumed job or continue again
  from an obsolete failure. If a run reads confidential data after it starts, its private progress and
  action receipts must stay off the shared card and the public stop message.

The DM list keeps the most recent activity, including replies in a thread. A preview from a thread carries its
label on first load and on live updates. The next main message clears the label. This leaves unread counts and
the content permitted in a preview unchanged. ADR 0172 covers concurrent questions in the two places.

The regression suite uses two overlapping jobs, a correction arriving during a model turn, interactive
reports, old cards and a channel that changes preferences. Run `bun run --cwd apps/web build` followed by
`bun run check:work-conversation` for the browser flow and `bun run check:work-conversation --transfer`
for DM and channel moves, reload, approval and final delivery. Run `bun run check:work-conversation --safety-net`
separately to exercise the real four-minute timer.

## Addendum 2026-12-20. Follow-ups in a legacy progress thread

After a work reported home, its agent could keep going in the work's own thread: a timer a turn set there
(`follow_up`), an answer a turn there waited on. Each result landed under the anchor, where nobody looks once the
report says the work ended.

- **The closing message goes home.** A run its trigger's notice woke (`meta.notice`), whose closing message would go in
  the own thread of an ended work of its agent (`endedWorkThread`), posts that message where the report went
  (`workThread` in the executor). What it says on the way, its cards and lines stay in the thread.
- **A person in the thread is answered there.** A run a person's message started keeps answering where they wrote.
- **A thread the requester chose stays the destination.** The work reports there, so a later timer's answer
  stays there too. The rule for an automatic progress thread applies only to older work with `ownThread`.
  If the requester moves the work while a timer or another agent's answer is arriving, the notice and the
  turn it wakes use the destination on the locked run, even if the work finished during delivery.

## Addendum 2026-12-21: the work's line says what it does now

Once a run became long work, the apps dropped its live row and every later event of it (`background`), so the
conversation showed only "in the background · N min" and the last update for as long as the job ran.

- The apps keep a moved run aside (`StreamsState.aside`, `workRunOf`): no row is drawn from it, and it holds its latest
  calls only (`ASIDE_CALLS`, without their output). A pause between its turns keeps it; its end (`run.finished`,
  `run.canceled`) drops it. A run heard only after a reload starts there with its next event.
- The work's card in the conversation (web `WorkCard`, phone `WorkBubble`) says what it does now in the live row's
  words (`workNow`, the same `waitStep`), changed in place and never posted as a message, in place of the last update.
  Between calls with nothing of its own to say it shows the last update, never "Thinking…". A tap opens its latest
  steps under it (`WORK_RECENT_STEPS`), newest first. The phone task screen's line hears no run and keeps the last
  update.
- The server flags a work run's events (`background: true`), its end too: a flagged `run.finished` or `run.canceled`
  of a run already aside still drops it.
- The report still arrives whole, once, as a message (no streaming).

## Addendum 2026-12-22: work whose card is further up still shows at the end

The work's card stays where the work began. What the run posts after it (a draft, files, a question) and what people
say push it up, so once the person answered the question the agent went on working with nothing at the end of the
conversation saying so, while the list and the side panel said it worked.

- **The conversation's last row speaks for it** (web `WorkingTail`, phone `WorkingLine`, both from `worksBelow`), as for
  any run: the agent's face in its aura, what it does now in the live row's words (else "working…"),
  the card's own time, and "Ver", which goes to the card. No stop there: the card has it. This narrows §6, where work
  never drove that row.
- **By the messages' order, not by what is on screen.** The row shows while a work at work has a message after its card,
  and not while the card is the last message. A row that came and went as the card scrolled in and out would move the
  conversation under the reader.
- One per agent, its newest work. A run of the same agent answering here has the row first. A work that waits has its
  request's card, one that is over has its report, and one that went on in a thread has the row in that thread.
- The side panel's and the members column's "Working for 3 min" now counts on while it is open.

## Addendum 2026-12-22: a turn on a computer goes on for as long as it works

A turn on a computer was canceled 3 hours after it started, however busy it was, and what it was doing was lost with
"did not answer within 10800 s". That is one more cap on work a person asked for, like the ones the latest addenda of
ADR 0089 and ADR 0015 removed.

- **Silence ends a stuck turn, not its age.** `BRAIN_IDLE_TIMEOUT_MS` (15 minutes with no event and no tool call) is
  unchanged, and so are a person's stop, budgets, plan limits and stuck detection.
- **The outer bound of one request for a turn is its tool token's life** (`RUN_TOOL_TOKEN_TTL_MS`, 24 h,
  `requestTimeoutMs`): past it every tool of the turn would be refused.
- **Two shorter limits stood behind the 3 hours and moved with it.** The run's job keeps renewing its lease past that
  bound (`MAX_RUN_RENEWED_MS`; other jobs keep `MAX_RENEWED_MS`, 6 h), so a second job of the run still sees the first
  at work. And a turn asked from another process keeps its `machine_rpc` row for an hour past its answer: the row was
  deleted an hour after the ask, so that process never read the answer of a longer turn.
- **A turn no process took is over in 15 minutes.** When the signal that hands a turn to the process holding the
  computer is lost, nothing works on it, so the one that asked doesn't wait for the outer bound.
- **Still shorter:** the computer's git credential lives 6 hours (ADR 0024). A turn that pushes later than that renews it
  with `git_clone`; commits stay in the checkout meanwhile.

## Addendum 2026-12-25: where a job posts its updates is a setting of its card

"Continue in a thread" and "Continue in the main chat" (addendum 2026-12-20) stood on the card's face, beside "Open
thread" and "See question", like the next thing to do. Nothing waits for them, and they start nothing: they only choose
where the job's updates are posted, which their names don't say.

- **In the card's menu, never beside the ways in.** On the web the card has a "More options" button beside its stop. On the
  phone the choice is in the menu of the held message (ADR 0310), under More, with the message's other actions.
- **Named for what it does**: "Post updates in a thread" and "Post updates in the chat". The first covers a card that
  already has replies too, which used to read "Continue in this thread": the job joins their thread either way.
- Who may use it, when it shows and what it does stay as they were.
