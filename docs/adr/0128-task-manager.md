# 0128. The task manager: see every agent's tasks, stop them, and the agent is told

- Status: Accepted (built)
- Date: 2026-11-02
- Extends: ADR 0008 (runs), 0015 (tool gateway: `tool_call` steps), 0032 ("Calm waits": the computer's line), 0053 (routines' background runs), 0084 (agent status), 0121 (long work)
- Code: engine `packages/engine/src/task-manager.ts` (`taskManager`, `agentActivity`, `taskSteps`), `run-stopped.ts` (`tellAgentStopped`, `stoppedText`), `cancel.ts` (`cancelRun` takes `reason` and `tell`), `notices.ts` (`run_stopped`), `notification-producers.ts`; server `routes/app/management.ts` (`GET …/task-manager`, `GET …/task-manager/{id}/steps`, `reason` on `POST …/runs/{id}/cancel`); client `lib/task-manager.ts`, `lib/notices.ts` (`stoppedNoticeOf`), `api/queries.ts` (`useTaskManager`, `useStopTasks`); web and phone screens and the chat's strip

## Context

People wanted one place, like an operating system's task manager, to see what every agent is doing right now, what each task is using, and to stop any of it; and, inside a conversation with an agent, the same view for that agent alone.

Most of it existed in pieces: `GET …/active-runs` lists the runs in progress in the conversations a person is in, the gateway records every tool call as a `tool_call` step with its app, service and a short label (what the chat's live chip shows), and `cancelRun` stops a run of any kind. Two things were missing:

- **The agent wasn't told.** A running run that was stopped posts what it wrote with "_Stopped by …_", but a queued or waiting run ended silently, a routine's background run ended silently (ADR 0053 §6.7), and nobody could say why. The next turn didn't know its task had been taken away, so an agent could pick it up again on its own.
- **One view across conversations.** The live events go to each channel's subscribers; a page that follows every conversation at once can't subscribe to all of them without sending a private DM's activity to people who don't read it.

## Decision

### 1. One read: `GET …/task-manager`

`taskManager(db, userId, orgId, { since })` returns:

- `tasks`: runs still on (queued, running, waiting for an ok or an answer, or waiting on no person: `held` says whether on its computer with no room for the turn, its computer away, its plan's limit or the budget, from the executor's `waitingForBrain`), newest first, at most 100. Visibility is the `active-runs` rule (the conversations the caller is in, never someone else's DM or a private channel they're not in) plus the routines' background runs for admins (`manage_agents`) and for the agent's owner, who could not see them anywhere before. Each task carries its label (the long work's title, else the thread's, never the words of its first message: with neither, the apps say where it is), the routine behind it, the long work's plan, who asked, its brain, the agent's computer, `now` (its latest `tool_call` step: tool, label, app, service, icon, when), how many tool calls so far, and `canStop` (who asked, the agent's owner, an admin; `cancelRun` checks again).
- `ended`: what ended since `since` (default the last 24 h; the apps ask for today), at most 50, with who stopped it.
- `activity`: per agent, tool calls per minute over the last 60 minutes, counts only, for the line on each agent's card.

No cost and no tokens: this is where people stop work, not where they audit spend (that stays in Usage).

A run waiting on no person's answer also carries `wait`: its code, the plan or budget (`key`), the model and scope of a model's own limit, how far a pause got and its window (from its `usage_wait` step, so a routine's run with no card has them too), when the limit resets and whether the caller may press Continuar agora. `taskWaitWords` turns it into the row's two lines, on the web and the phone ("Pausada: plano a 95% da semana", "Volta sáb às 18:00"); `taskWaitGroups` finds the rows on one limit, which get one line over them, with Continuar agora on a pause (`POST …/task-manager/continue`, `continuePausedRuns`: the card's and Rotinas' rules, each run on its own, its card saying who let it go on, a refusal for all of them returned as is). The Tempo column warms only for work at it: a wait for a known reason isn't stuck.

A task's steps ("Ver passos") come from `taskSteps` (`GET …/task-manager/{runId}/steps`), with the same visibility: each call with the chat chip's fields and how it ended, never a connector's input or a tool's output (only a permission check's answer, which says whether a command ran). The full trail (`GET …/runs/{runId}`) still needs usage access.

The page asks again every 3 s while it is shown (`TASK_MANAGER_POLL_MS`). Polling an authorized read keeps the visibility rule in one SQL query; per-person real-time fan-out can come later if the poll turns out too slow.

### 2. "Using now" comes from the gateway's own record

The program a task uses is its latest `tool_call` step, mapped by the same `toolActivity` the chat's chips use: the agent's browser, its desktop, a terminal (code and commands), an app (a connector, a mailbox, a database, with its logo), or one of our own tools. A computer brain's turn shows the brain (Claude Code, Codex, Cursor) with what it last called through the bridge inside it; its own built-in tools (its shell, its file edits) aren't recorded as steps, so between bridge calls the line just says the brain.

There is no per-task CPU: computers report only their own load, sampled every few minutes. The column says where a task runs (the agent's computer, or our servers) instead.

### 3. Stopping tells the agent

`cancelRun(…, { reason })`, after `stopRun`, calls `tellAgentStopped`: a `run_stopped` notice in the conversation the task belonged to (where it answers; a routine's room for a routine), through `deliverNotice` with `wake: false`. Stopping means stop, so nothing starts; the agent reads the notice as an event before its next turn there ("[A person stopped your task]: Ana stopped your task «…» while you worked on it. What you already did or posted stays as it is. Their reason, in their words: «…». Don't pick it up again on your own: only when someone asks you to."). People see one line ("You stopped this task · Dev was told"); it never notifies, and conversation previews, unread counts and a thread's activity skip it (`QUIET_NOTICES`, `quietNoticeSql`).

Two stops tell nothing: "stop and send" (the message sent with it says what to do, `stopMessageId` or `tell: false` in `steering.ts`) and an agent stopping its own background work on a person's word (`work-tools.ts`).

The reason comes with the stop (the stop confirmation's optional field, or the right hand's stop tool); amended 2026-12-11: adding one after the stop ("Add a reason" on the stop line and the task panel, `POST …/runs/{id}/stop-reason`) was removed, a second way to say what the stop already asks for, on every stop line. A reason given with the stop still shows on the line.

### 4. The computer's line

The engine keeps a line for a shared computer's room and shows it (ADR 0032, "Calm waits", `computer-queue.ts`: `computerQueue`, `GET …/machines/{machineId}/queue`, the "Fila do computador" dialog on the web and sheet on the phone). The task manager reads that line rather than keeping its own:

- A task waiting for room carries `line`: its computer, its place, how many are in line, whether a person waits on it and when it should start (`estimatedStartAt`), all taken from `computerQueue`, so the order and the estimate are the queue's own.
- `computers` (in the same read) counts, per computer with work, the turns running and waiting: everyone may see how full a computer is.
- "Ver fila" (a computer's row, a task waiting for room) opens the queue's own dialog or sheet.

Computers report no live memory, only the last day's average; the line says "full" by having people in it, not by a gauge.

### 5. Where people see it

- **The page** (web; on the phone, a pushed screen with the list): the agents as cards with their last half hour, a table of tasks grouped by agent with state, what each uses, how long, where it runs and Stop, the routines' background runs apart, and what ended today. Stopping several asks first, with an optional reason. Stopping one routine's run asks first too, here and wherever else it can be stopped (`useStopRoutine` on the web): unlike an answer in a chat, which Continue picks up again, that run is over.
- **In a DM with an agent**: a pill in the header ("3 tarefas · 1 espera você") opens the agent's tasks in the thread panel on the web (a pushed screen on the phone, as a thread): its tasks with their steps and Stop, "Stop all" with its confirmation, and, for a task in line, its place and the computer's line.

## Consequences

- An agent always knows when a person took a task away, and why when they said it, including a routine's run and a task stopped before it started.
- Admins and owners finally see routines' background runs while they run.
- The page costs one query every 3 s per open page; its subqueries are bounded (100 runs, the run's own steps by `run_id`, the last hour of steps).
- A computer brain's own tool use between bridge calls isn't visible in "using now".

## Addendum (2026-11-05): work agents ask of each other

A coordinator delegated to three agents in their private conversations. The computer filled up with that work, the task manager said "1 trabalhando" and the cards "Livre", because the list followed the conversations the caller is in and no person is a member of those. Nothing could be stopped.

- **Who sees it.** `seesRunSql` (`computer-queue.ts`) is the one rule: the conversation's members, plus, for what no person is a member of (routines' background runs, agents' private conversations), admins and the agent's owner. The task manager, a task's steps and the line's rows read it. Other people's DMs stay theirs. A member behind the chain who is neither sees a count, as anyone else does.
- **Their own section.** `delegation` says who asked and what started the chain (a person, a routine); "Pedidas por agentes" groups them by the agent that asked. There is no conversation to open: `betweenAgents` hides "Abrir na conversa", and the steps are what the panel shows.
- **Counts for the rest.** `hidden` counts everything `visibleRuns` leaves out, per agent too, so the page's "trabalhando" covers what the computers' rows count and a busy agent's card never says "Livre". Never what the work is.
- **Stopping a chain.** `cancelRun` with `chain` (`stopHelpers`): every open ask below the run closes top first and as told, so nobody it asked for wakes; a wake that never started goes; an ask unread in a colleague's inbox leaves it, or the stop would hand it on. The runs nobody else waits on stop and are told by name, with the person's reason, and the run stopped reads which agents stopped with it. A run another ask still waits on goes on, with what it asked. If the run ended as the stop came, what it asked still stops and its agent reads that. Every stop of a run that has helpers takes them along: its row, "Parar tudo" of its agent, and a row of the line.
- **Stopping one helper.** Its asker is told who stopped it and not to ask again or hand it on unless a person asks (`endedWhy`), and wakes with that. The task's panel says so before the stop.
- **The line's rows.** Each carries `canOpen` and `canStop`. A row opens the task (`?task=` on the web, its screen on the phone) and stops it; `where.agents` replaces "uma conversa privada" for who may see that work. The dialog says what fills the computer (`queueFillText`).
- **No run holds room while it waits for a helper.** `ask_agent` and `tell_agent` return at once and the turn ends with the run `done` (`wakesLater`): what's left is a warm CLI, which closes when a turn needs the room.

## Addendum (2026-11-13): one line a row

Long titles and long contexts made the table's rows three to five lines tall. Every row is now one line, in every section, on the web and the phone: the title, then what it is about in quiet type, cut with "…" at its end.

- **What leaves the row.** A wait's second line ("Volta sáb às 18:00") and what a task does in its program ("Terminal · bun test"). `taskWaitWords` keeps both lines for a task's panel and its screen, not for the table's row.
- **Where it is whole.** On the web, in the row's tip (the kit's `Tip`: a resting pointer, the keys' focus, a long press, never the browser's `title`) and in its button's description for screen readers. The row's click still picks it. On the phone, a tap opens the task's screen, which says the title and its context whole.
- **No room for the columns** (the table narrower than 761 px): a row keeps its words, its time and its stop. A task's mark says how it stands, an agent's row and one that ended show theirs as a mark. Estado and Usando agora are in the row's tip, Ver passos in the toolbar for the row picked.

## Addendum (2026-11-14): Agora, the task manager in one click

People rarely opened the page, so work and what waited on them stayed out of sight until something posted. Agora puts the same list one click from every screen.

- **The button.** A 32px button between "Ir para…" and the sidebar's collapse (the rail's 40px tile under ⌘K; in a personal workspace, beside the bell; the Mac app's sidebar as the web's, its title bar holding only the sidebar toggle, back and forward). Its glyph is the state: the page's icon at rest, the faces of the two agents longest at work while work runs, each in its own aura (ADR 0084 §26), the amber wait mark when something waits on you (amber wins). No count: the bell and "Esperando você" count. Its tip says how many agents work and how many things wait on you. It reads the agents' work for the viewer (`AgentStatus.work`, ADR 0084 addendum), the runs the tab hears and the inbox's live count, nothing of its own.
- **The list.** A popover on the button's right (under it in a phone's drawer), read only while open: the task manager's view, every 3 s. Three sections, each shown only when not empty: Esperando você, Trabalhando, Em espera (waits on someone or something else, in line, and the returns agents set, ADR 0037). When the inbox counts more waiting on the reader than Esperando você has rows (a request to join, a proposal, a usage limit, ADR 0172), the section ends with a line to the Esperando você page carrying the sidebar's count ("As 3 coisas que esperam você"), or holds that line alone. Then the hidden work's line and "Abrir o gerenciador". "Nenhum agente trabalhando agora." only when nothing is on, nothing is hidden from the reader and nothing else waits on them, as the page's own empty state: the button can show faces at work the reader can't list, and then the hidden line says it.
- **A row** is one line, as the page's (the addendum above): the agent's face, its name and an agent's line's phrase ("ajudando a Ada", "esperando você" in amber, "na fila", "retorno às 00:32"), where and on what in quiet type cut with "…", its time, and ⋯. Whole in the kit's tip. It opens its place: a hand-off at the reply that handed it, a wait on a person at its card, a turn waiting for room on its computer the line's dialog, a routine's run Rotinas, a return the reply that set it. ⋯ holds Ver passos (the page at that task's steps), Continuar agora (a pause who may continue), Cancelar retorno (for who may, ADR 0037 addendum) and Parar, which asks in the row with the page's words and, for work another agent handed it, says that agent is told. While it stops the row says so and does nothing.
- **How a task stands for the reader.** Each task carries `work`: an agent's line's state for the caller (`workStateOf`, the same "waits on you" rule as the lists, `waitsOnViewerIn`), since when by the lists' clock (work another agent handed it from the hand-off, as `anchorsSql`), and the card it waits on. One more column set on the page's own query, no new endpoint or event. A run waiting on its plan or budget has none: `held` says it.
- **Phone.** The work-along line is Agora there: who works and for whom ("Atlas · ajudando a Ada"), amber when something waits on you. A tap opens that work's place, or the task manager when there are several; a long press offers Ver passos and Parar with the system's confirm for a run the reader's task manager lists, and opens the work's place for one it doesn't (two agents' work, for someone who reads only where it was handed off). iOS 26 keeps it in the tab bar's accessory; Android and older iOS get a 48-point strip on the tab bar's top edge, on the tab roots, whose lists keep its room at their end.

## Addendum (2026-12-02): the iPhone's conversation bar moves the count into "…"

UIKit centres a bar's title view only when it fits inside the mirror of the bar's wider side; otherwise it lays it after the back button. An agent's DM had its tasks' count, its computer and "…" on the right, so the conversation's pill stood about 66 points left of the screen's middle and got 96 to 139 points, cutting the name and its line. Channels stood about 30 points off, about 65 while their computer's line showed; code sessions about 30. Simulator pictures of four layouts were compared, and the middle of the bar now always stands in the middle, which on an iPhone means one item a side.

- **One item a side.** On iOS (outside a pane) every conversation's bar is the system's back button, the pill and "…": DMs with an agent or a person, channels and personal group conversations, threads (tasks', files' and missions' included) and code sessions. The pill's slot is the room the bar centres a title in (`centredRoom` for one item a side: 218 points on a 390-point iPhone, 268 on a 440 one), so the face, the name and its line show whole.
- **The count moves into "…".** Where something had a button of its own, "…" is the system's menu (`MenuBar`, `barLayout`). First those, each under its name: the agent's tasks ("Tasks of Atlas", in its DM whatever their count), its computer or, while turns wait for it, its line, a channel's search, a code session's computer. Then the options the "…" sheet lists, from the same rows (`useChannelOptionRows`, `useThreadOptionRows`), or a code session's own menu. A choice that needs a screen or a sheet of its own opens it as before. A person's DM and a thread (a mission's, a task's or a file's conversation included) had nothing but "…": it stays the app's sheet, which also shows what a menu can't (the sheet's title, the person's status of ADR 0084, what each choice does).
- **What waits on you stays in sight.** While tasks wait on the reader, "…" carries that count in amber, the system's badge (iOS 26 and later; before iOS 26 a bar item has none, and the tasks' row and "…"'s VoiceOver label say it). Work shows on the agent's face, which wears its aura (ADR 0084 §25) while any of its tasks works, since a bar item's image holds still; the aura is drawn small enough to stay inside the pill's curve, in a frame the face keeps as they come and go, so it never blinks.
- **Android keeps its bar button.** Material 3's top app bar puts the title at its start after the back arrow, then the icon buttons: the tasks with their badge, the computer, "⋮" last. A pane's bar (ADR 0212) is the app's own and centres the pill by itself, so it keeps its buttons as well.
- **A menu's words stay while it is read.** Any change in what the bar says sets it again, and react-native-screens 4.30 then clears the bar's items and makes new ones: the `identifier` only matches an item across a push's or a pop's transition, so an open menu very likely closes. Every reply is a task while it runs and puts the agent's computer to work, so the menu leaves out what comes and goes with each reply: how many tasks there are and how many work (on the tasks' screen; work is the aura on the face), and whether the computer is free or at work. The tasks' row says only what waits on the reader ("1 waits for you"); the computer's says how it stands while someone is needed there or holds it, or it can't be used (offline, paused, held), with no countdown, and the line while turns wait ("3 in line"). The menu's words then change when something starts or stops waiting on the reader, someone takes or leaves the computer, it goes away, the line moves, or the person changes an option.
- **Rows keep their places.** react-native-screens resolves a pick by its place in the menu it holds when the finger lifts, so a menu drawn before the bar was set again would fire whatever row stands there now. The rows of a conversation stay the same in the same order: a channel's search and an agent's tasks always, the computer last (the one row that may come and go, as its line, when the reader may not open the computer itself).
- **On a device.** Open "…" while the agent replies and let it start and end; let a task start waiting on you, and turns move in the computer's line, with the menu open; pick a row right after. Whether the menu closes then, and that a pick opens the row it showed, are checked on a device.

## Addendum (2026-12-05): Android moves them into "⋮" too

The 2026-12-02 addendum's "Android keeps its bar button" no longer holds: outside a pane, Android's conversation bar has
"⋮" as its only button, as iOS's has "…". Material 3's top app bar keeps its own shape (the back arrow, the title at its
start, "⋮" at its end, no centred pill), and what had a button of its own (the agent's tasks whatever their count, its
computer or the computer's line, a channel's search, a code session's computer) leads "⋮"'s menu, Material's dropdown
menu from the button (`BarMenu`), the conversation's options after them. While tasks wait on the reader "⋮" carries
that count in Material 3's badge, amber. Material's menu rows are one line: the words iOS's rows say under their names
(what waits on you, how the computer stands) are not shown there; the amber count on "⋮" still says what waits. A
person's DM and a thread keep "⋮" as the app's sheet, and a pane's bar keeps its buttons.

## Addendum (2026-12-05): Agora's glyph counts who works

At the tool column's foot, two faces in their auras read as one more agent's row, and the amber square stood out more
than what it meant. The glyph is now always a line of activity (`activity`, its own icon), a sibling of the gear under
it:

- **At rest** it is quiet, in the place's own colour.
- **While agents work** it takes the ink. At the column's foot how many work shows under it in the tile's own 40px; a
  new count draws the line once, left to right (not with reduced motion). In a row's 32px (beside the bell in a
  personal workspace, a phone's drawer) a number under the icon crowds the row, so there the colour alone says it.
- **While something waits on you** the icon takes the wait tone; the count of who works stays. What waits on you still
  has no count here: the bell and "Esperando você" count.
- **Its tip names who**, one line each in the agents' list's words ("Atlas · Trabalhando · 30 min"): who waits on you
  first, then who works, longest at it first, then how many things wait on you when some are not an agent's. Screen
  readers keep the counts. Faces stay in its list.

## Addendum (2026-12-25): what a lack of credit stopped goes on from here

Paying or adding credit made new work run, but the tasks that had failed meanwhile stayed in "Ended today" as "Couldn't
finish", with no reason and no way on.

- **What counts** (`creditStopSql`): the provider's account has no credit (`no_credit@…`), the workspace is on a billing
  hold (`payment`, `unpaid`, `ended`), or the hold kept a person's message (`no_ai` with `plan_hold`). A plan's limit
  and an agent's budget wait and go on by themselves; they never get here.
- **The row** of the same list says "Stopped, no credit" and has Continue in place of its time, for who may; the list's
  heading has "Continue all" for two or more, and the list opens by itself while something in it can go on. A row from
  a day before says the day.
- **Nothing restarts by itself**: the credit coming back starts nothing, so nothing is spent unasked.
- **For seven days** (`CREDIT_STOP_MS`), the latest 50 a person sees. `ended` stays bounded by `since`; `stoppedEarlier` holds the ones
  from before it that the caller may continue, so an older app never lists them as today's. With one of them listed the
  heading is "Ended".
- **Not offered** (`creditStops`), though the row says why it stopped: what something already made up for (its agent's
  later turn that ended well in that thread, the same words sent again by the same person in the same place, its
  routine's later firing), one whose message was deleted, whose agent is archived or whose task is finished, a mission's
  turn, and work an agent asked another (the one that asked was told it failed and went on).
- **A routine's run** is offered only when it had done nothing, since "Run now" starts it over: not one that reported,
  called a tool that may have changed something, or thought in a CLI's session. Nor one an event started (the event isn't
  kept for a second run).
- **Continue** (`continueTasks`, the same `POST …/task-manager/continue`): each run on its own, the oldest first, so a
  later ask of the same conversation joins it. One that did nothing starts again on its message, as "Answer now" (ADR
  0061). One that had worked goes on in a new run from its conversation, as Continue does (ADR 0121): the new run takes
  the message that asked, so its receipt, who is behind it and where it answers don't change, and the stopped run stays
  with its steps on a line only its agent reads (`failed` stays final, ADR 0008). That new run counts as worked from its
  start, here and in "Answer now": stopped again before its first step, it goes on again instead of starting over. One
  that thought in a CLI's session
  counts as worked, since what the CLI did there by itself leaves no step. Long work goes on from its end; a routine's
  run as its "Run now".
- A run that another went on from keeps a `context` step with `continuedRunId`, and is no task that ended.

## Addendum (2026-12-25): pausing every agent

An admin pauses every agent and routine from this page, and resumes them (ADR 0340). `paused` in the read says since
when and who; null while they work, absent on an older server. Paused, that is the first row of what holds the work,
with Resume for admins. A task it parked has `wait.code` `agents_paused` and reads "Paused"; its `held` is
`computer_busy`, so an app that doesn't know the pause says it waits its turn, never that someone must answer.
