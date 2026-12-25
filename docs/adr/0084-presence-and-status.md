# 0084. Presence and written status, for people and agents

- Status: Accepted (built: the server, the shared client, §7–§11, the web and the phone app). Addendum 2026-10-31: a run reads how its teammates are now. Addendum 2026-11-13: an agent's face says its work, and its work shows where it was handed off. Addendum 2026-11-24: idle agents read idle
- Date: 2026-10-30
- Code: `packages/engine/src/member-status.ts`, `packages/engine/src/agent-status.ts` (`loadAgentStatuses`, `statusCandidates`, `statusQuestions`, `askRunStatus`, `startRunStatus`, `followWork`, `set_status`; called from `executor.ts` and `run-tools.ts` `invokeWithChip`), `packages/engine/src/judge.ts` (`score`), `packages/engine/src/team.ts` (`find_agent`), `packages/engine/src/tools/run-policy.ts` (kind `self`), `packages/db/src/schema/tenancy.ts` (`organization_members.availability`, `status_*`), `packages/db/src/schema/agents.ts` (`agents.status_*`), `apps/server/src/routes/app/management.ts` (`/people`, `PUT …/me/status`), `apps/server/src/routes/app/agents.ts` (`GET …/agent-status`), `apps/server/src/realtime/ws.ts`; shared: `packages/client/src/lib/presence.ts`, `packages/ui/src/presence/badge.ts`; web: `packages/ui` `PresenceBadge` (Avatar `presence`), `apps/web/src/components/StatusDialog.tsx`, `Presence.tsx`, `hooks/usePresence.ts`; phone: `apps/mobile/src/ui/PresenceBadge.tsx`, `src/features/status/*` (route `/me/status`)

## Context

Presence was one boolean: a person with a WebSocket open was "online". People asked for the usual chat statuses (online, busy, hidden, offline) and a line saying what they are doing. In a workspace where agents work next to people, the same questions apply to an agent: is it on heavy work right now, answering someone, or idle?

## Decision

1. **People choose an availability**, per organization (`organization_members.availability`): `auto` (online while connected), `away` (out for a while: answers may take time), `busy` (online, but rather not interrupted) or `hidden`. What others see (`presence` on `GET …/people`) is `online`, `away`, `busy` or `offline`; a hidden person is `offline` to everyone else and `hidden` only to themselves, so the two can't be told apart. While hidden, `last_seen_at` stops moving and no connect/disconnect event goes out for them: either would give them away. `GET …/members` returns neither field.
2. **A written status** (`status_text`, at most 100 characters, an optional emoji and an optional end, `status_until`). An expired one reads as none: it's cleared on read, no job. `PUT …/me/status` sets either part; empty text clears the line.
3. **Agents' presence comes from their work**, never set by hand (`GET …/agent-status`): `busy` on a routine, a task (`issue_id`) or a run going for over 2 minutes, or when the agent said so; `online` while answering or waiting on an answer, and for 30 minutes after its last run; `away` after that; `offline` when held by the operators. An agent with no AI is drawn offline by the apps, which already read `ai-status`.
4. **Agents write their own line** with the built-in `set_status` (text, emoji, `busy`, optional `minutes`): "Revisando o PR #12". Without `minutes` it is tied to the run that wrote it (`agents.status_run_id`) and is gone when that run ends; with them it lasts up to a day. It is in every run's core tools (no scope), changes nothing but the agent's own line, and the run policy allows it for every kind of run (kind `self`), unaudited like `pass`.
5. **Agents see each other's status** in `find_agent` ("@ops: Ops (busy, on heavy work: Deploy da v2)"), which used to say only "working now". Nothing routes by it yet.
6. **Live.** Changes go out as org broadcasts with ids only: `member.status` (a person changed their status, or their first connection opened / last one closed) and `agent.status` (an agent's line). Clients refetch the people or the agents' presence; the agents' list also polls every 30 seconds, since presence follows time and runs elsewhere in the workspace. A person's account button reads their own row, as every list does. The app's first read of the people often reaches the server before it counts the app's socket, so it says offline; the `member.status` that counting sends corrects it, and the apps' query client (`LiveQueryClient`) reads a list again when its invalidation lands during its first read, which TanStack Query would otherwise drop. A reconnect reads the people again, since what was announced while the socket was down never reached it.

## How an agent's status is set, and why it never sticks

7. **Three sources, one slot.** An agent's line comes from, in order: its own words (`set_status`, `agents.status_source = 'self'`), a line picked for the run (`'auto'`, §8), or nothing. An automatic line never replaces the agent's own words while they hold, nor another live run's task, mission or routine line, and a run with nothing to say never clears another live run's line. Both are tied to the run that wrote them (`status_run_id`); `minutes` keeps an own line at least that long, past the run's end.
8. **Jev picks the line, it never writes one.** Jev answers typed questions; it doesn't generate text. So code builds the candidate lines from facts everyone in the workspace may see, and Jev chooses one (a `choice` with a `none` option) in a request of its own (`askRunStatus`), sent beside the run as it starts and never in its way: the run doesn't wait for it, and a slow or failed answer only costs the line (it used to ride on the tool-group request, where a bigger request put the run's tools at risk). Candidates, each with its emoji, written in the workspace's language from templates:
   - the task it works on (`issue_id`: "Trabalhando em: Login com Google"), the mission, the routine ("Rotina: Relatório semanal"); a task's or mission's title only when its channel is public (a task with no channel is the workspace's);
   - where it answers, only a public channel ("Respondendo no #campanhas"); a DM or a private channel gives no line (a status is seen by the whole workspace: it never carries a private name or text, and "in a private conversation" tells nobody anything);
   - what it does, from the tool groups it may use ("Pesquisando na web", "Programando", "Lendo o Drive", "Analisando dados", "Escrevendo na wiki").
   The trigger message goes into Jev's state only (untrusted, never shown). **A line has to be worth showing**: each candidate also gets a `noul` ("would the team learn something useful from it next to the agent's name?"), and the chosen one shows only at 0.5 or more; a quick reply or small talk gets no line. At most 8 candidates. `none`, not worth it, or no Jev (a self-host without a TypeSafe key): no line, except what the work is for (task, mission, routine), which always is.
9. **Busy from the start.** In the same request (`statusQuestions`, `askRunStatus`, applied by `startRunStatus`), a `score` question rates how heavy the work is (a quick answer · a few short steps · minutes of work · long work in the background). Two top levels with probability ≥ 0.6 mark the run busy at once, instead of after 2 minutes. Without Jev, the 2-minute rule (§3) alone. The judge gets `score` as its third question type (`judge.ts`; the LLM fallback answers a level).
10. **It moves with the work.** When a run starts a step in another tool group, the automatic line follows it (code only, at most once every 30 s), only for real work: a run Jev rated heavy, a routine, or one going for over 2 minutes (a quick reply that opens one page gets no line). An agent's own line is checked then: a `noul` ("does the line still describe the step it is on?"); under 0.3, the automatic line takes its place. Waiting on an approval, an answer or its computer, the line becomes "Esperando aprovação" / "Esperando resposta" / "Esperando o computador", and the agent reads `online`, not busy.
11. **Nothing can stick.** Every line is checked when read, never cleaned up by a job:
   - a run-bound line shows only while its run is active, and a `running` run counts only with a heartbeat from the last 90 s (a dead worker's run stops counting at once; recovery fails or requeues it within a minute, `recovery.ts`);
   - a run waiting for more than a day loses its line (it stays `online`);
   - an end time (`minutes`) is at most a day, and a person's `until` is checked on read;
   - every run start and end sends `agent.status`, so the apps refresh at once; their 30 s poll is only the backstop.

## Consequences

- Presence is still ephemeral (the `Presence` adapter); only the choice and the line are stored.
- Jev calls: one per run start (`agent_status`: a choice, a score and a worth `noul` per candidate, at most 8), off the run's path. Line changes inside a run are code only, beside the tool call; the staleness `noul` runs only when an agent wrote its own line and the run changes group. `agent.status` goes out on a run's start and end and when a line actually changes.
- Open questions, left for later: whether `busy` should hold a person's pushes (Do not disturb), an automatic `away` for people idle while connected, a person's line from their calendar ("Em reunião até 15h"), and whether the router should prefer an agent that isn't busy.

## Addendum (2026-10-31): a run reads how its teammates are now

Agents told people that two teammates still had no AI hours after they got one: the conversation keeps the "I can't answer yet: I have no AI connected" cards, and nothing in a run's context said otherwise. A run whose context names other agents ("Where you are", "# Your team") now gets "# Your teammates now" (`teammatesNowPrompt`), one line per agent in the context's order: "no AI connected yet" or "its computer is away for now" (`agentAiStates`), "paused" when held, busy with what (its line), or else "has an AI, answers when called", and that this outweighs what older messages say. Idle is no state to report for an agent: a mention or `ask_agent` wakes it at once, and "away" read as "not available" (`find_agent` still says presence).

It is a per-turn block, read whole (`found`): after "Where you are" it would be the first thing a computer brain's "# This turn" clips. A run that resumes (its computer back, a decision, an answer) reads it again (`teammatesNowAgain`, from the agents the block keeps in `ContextBlock.teammates`), since a wait for a sleeping computer can last the night; within one stretch of work it stays as read, so the model brain's prompt cache holds. Only the agents the context names (the conversation's, and "# Your team" up to `TEAM_IN_PROMPT`): one AI check each per run and per resume.

## Addendum (2026-11-03): out of office

12. **An agent with nothing to think with is out of office.** An agent whose plan (Claude Code, Codex…) hit its limit with no model to fall back on (the fallback off, or no key for its model), or whose monthly budget for the model is spent, reads `out` instead of online or away (`out-of-office.ts`, from what is already stored: the runner's plan readings, `machine_accounts.usage` / `executors.ownUsage`, this process's limits, and this month's `agent_budget_periods`). Its line says why and when it is back: `out_of_plan` with the plan window's reset (null when the plan didn't say), `out_of_budget` with the next month ("Sem limite no plano · volta às 15:00"). Its own words (`set_status`) stay; held still reads offline; a run of its own that is actually thinking (a fallback that works) keeps it online or busy. The badge is the agents' body in the info color with an arrow out the door.
13. **The router leaves it out.** A message nobody mentioned it in goes to the others (`RouterDeps.outOfOffice`, `outOfOfficeIds`): it would only answer after the reset, late and out of context. A mention or a DM still reaches it and waits for the reset as before (ADR 0118). Its teammates read it too: `find_agent` and "# Your teammates now" say "out of office: … back at …", so they ask someone else meanwhile.
14. **People can be out of office too.** A person picks "Out of office" (`availability = 'out'`, beside away, busy and hidden; the "Vacation" suggestion now picks it). Unlike away and busy it shows whether they are connected or not, since that is its point, and it ends with their line's `until` ("back Monday"): after it they read as `auto` again (`availabilityNow`, checked on read). Same badge as an agent out of office. No migration: `availability` is text.

## Addendum (2026-11-09): new agents and the right hand

15. **Away is for an agent idle a while since it last worked.** One that never worked counts from its making: online for
    30 minutes after it was made, then away, instead of away from the start. The team's right hand (ADR 0137) is never
    away: it is where the workspace's people come to talk, so it reads online unless busy, out, held or with no AI.

## Addendum (2026-11-13): an agent's face says its work, and its work shows where it was handed off

Work one agent handed another (`tell_agent`, `ask_agent`) runs in the two agents' DM, which nobody reads. Only the
hand-off's divider said the other agent worked: its face read red "Ocupado" (a run over 2 minutes), and the lists, the
thread's chip and Início knew nothing of it. And "Ocupado" reads as "do not disturb", while an agent at work takes more
work; "Ausente" told people an agent due back later was gone.

16. **An agent's face says one of five things**, first match: offline (held, or no AI), out of office, **waiting on you**
    (amber, a hollow 3×3 square: its run waits on your decision or your answer), **working** (`--agent` blue, three white
    dots: a run is running, or it said it's busy) or **available** (green, "Disponível"). Agents never read red "Ocupado"
    or amber "Ausente" again. The server keeps `busy` and `away` (§3) for agents' own tools (`find_agent`) and the
    router; the apps map them (`agentPresenceShown`, `AgentFace`). People's badges don't change.
17. **Work has one place, per viewer** (`agent-work.ts`). A run is placed at its anchor (`anchorsSql`): up the hand-offs
    it answers (`agent_consultations.target_run_id`, the latest at each step, at most `MAX_HANDOFF_LINKS`) to the first
    run outside two agents' DM. A routine's run is its own. The viewer reads the place and the agent it works for only
    where they read that conversation (`channelReaderSql`); anyone else reads the bare state, which the face already
    says, so nothing new leaks.
18. **State per run, per viewer**: `working`; `you` when it waits on an approval the viewer may decide (`decidableBySql`,
    the one rule of `decides`) or a question or secret asked of them; else a neutral wait (someone's approval, someone's
    answer, its computer, its AI provider); `queued` (in line for a worker, or for room on its computer). A wait on its
    plan or budget is none: out of office (§12) says it.
19. **Where it reads.** `GET …/agent-status` gains `work` (the agent's most important item for the viewer: you, working,
    a neutral wait, queued, then the oldest; with since when and how many), in one more SQL statement whatever the number
    of agents. `GET …/active-runs` lists delegated runs at their anchor with `forAgentId`. A thread's `working` counts
    queued or running work anchored there (one hop of hand-offs), with `wait` and `since`, and its `needsYou` follows
    `decidableBySql`. The task manager's delegated rows say where they were handed off (`delegation.from`), and are
    titled by what the latest consultation asked (`subject`, one line of at most 120 characters, `consultSubject`) for
    the same viewers only: whoever doesn't read the anchor, admins included, never gets the question's words. A computer
    brain that parks mid-turn announces its status and its consultation at once (`suspendRunForTool`).
20. **One set of words and one clock.** Lists say "ajudando a Ada · 22 min", "#vendas", "esperando você · 3 min",
    "esperando aprovação", "na fila"; chips "Trabalhando · 22 min"; the profile card "Trabalhando · ajudando a Ada". Work
    counts from the hand-off, or the run's start; a wait from when it began (`formatLineTime`); lists tick once a minute
    and show no time in the first one.
21. **The right hand is each person's own** (ADR 0137). Its face, its busy state and its work come only from the
    viewer's own talk with it (`rightHandFor`). Its line never shows: it is one value for the whole agent, written by
    whichever run spoke last (`set_status` included), so it could carry someone else's private conversation. Out of
    office still says so to everyone.

## Addendum (2026-11-24): idle agents read idle

Every agent read "Disponível" all day: the apps drew the server's `away` as free (§16), a run parked on an approval or an
answer for days kept it `online`, and the right hand was never away (§15).

22. **Away after 10 minutes** (`AGENT_AWAY_AFTER_MS`, was 30) since its last run ended, or since it was made. A run that
    only waits (an approval, an answer, its computer) counts from its last change (`updated_at`), so a parked one stops
    keeping it online after 10 minutes; its wait line stays (§11). The right hand idles too: replaces §15's exception.
23. **The face says it**: `AgentFace` gains `away`, drawn with the people's away badge and worded "Inativo" (`presence.idle`),
    never a person's "Ausente" (it reads as gone) and never asleep or on standby. Working, waiting on you, out of office
    and offline come first, as in §16, so work always shows. Web and phone read it from `agentPresenceShown`.
24. **Agents read it too**: `find_agent` says "idle, answers when called", never "away": a mention or `ask_agent`
    reaches an idle agent at once, and most agents are idle most of the time.

## Addendum (2026-12-03): an agent at work wears its aura

Each surface had its own sign of an agent at work: a ring round the face in some lists, a halo pulsing on small faces,
a 3×3 pixel spinner beside a face or in its place, the "working" badge, and a group's one spinner in the first agent's
colour. Two agents at work side by side read differently, and a row's steps and its failed calls crowded what it does
now.

25. **One sign, the aura** (`WORK_AURA`, `packages/ui/src/agent/aura.ts`): a fine line in the agent's own body tones
    right outside its face's tile, following its corners, `workAuraWidth` wide (1.5 px on the small faces up to 3 on
    the largest), crisp, no blur and no gap, that breathes once a lap, with a brighter light running round it. A
    blurred band a few pixels past the face read as a smudge round it, warm tones most of all, so the sign is a line.
    The face draws it itself: the web's `Avatar` (`AgentAura`, a box past the face by the width with its middle masked
    out) while thinking or writing (or `running`), the phone's `AgentFace` (`AuraFace`, the tile and the grown tile as
    one Skia shape on the UI thread) in "run" or "think" (or `aura`). Its "working" badge goes while it wears it. Still
    under reduced motion (the line alone, stronger); paused off screen. It replaces the ring and the halo.
26. **One sign per agent.** A spinner, a turning chip or a band beside a face that already says it goes. In a group each
    face wears its own, never one sign in the first agent's colour. Agents at work together (the working row) stand as
    every group of faces does (the web's `AvatarStack`, the phone's `FacePile`), each about a quarter over the one
    before it: apart, two faces read as unrelated. Each keeps its tile, so the first looks the same alone and in the
    group and only the words move as others come and go. A face's aura is part of it there: the overlap goes from aura
    to aura and the cut starts past the light, so no light runs over another face and the eyes stay whole. Where an
    agent's work showed only as a spinner, its face in its aura takes its place. What is no agent's work (sending a
    file, a button waiting, a page loading) keeps a neutral loader.
27. **The working row says only what the agent does now**: its face in its aura with the app it is in now as a mark on
    its corner (`barApp`: its last call to an app, held `BAR_APP_HOLD_MS` past its end so a burst of calls reads as
    one), then one line. No trail of past steps (its reply's block holds them, failures included) and, on the web, no
    stop on the row: the composer's stop is there. The phone keeps "Parar" on its line, its one stop while the rows
    are out of view.

## Addendum (2026-12-07): "waits on you" is what was asked of you

An admin saw "Esperando você" on another person's agent, and "1 espera você" over its tasks in the agent's DM, while
nothing waited on them: §18 read an approval as theirs whenever they may decide it (`decidableBySql`), and an admin may
decide every approval. Its inbox item, push and email go only to the agent's owner (`notifiedIds`). The task counts said
"espera você" for any wait on a person, someone else's ok or answer too.

28. **Asked of you, as the inbox was** (`askedOfSql`, `notifiedIds` in SQL): `you` when the approval was asked of the
    viewer (the people a request names, else the agent's owner or its owner role's holders, else the admins; a cover of
    someone asked; never the person whose request it was unless they decide by role), or a question or secret asked of
    them. Replaces `decidableBySql` in §18 and in a thread's `needsYou` (§19). Who may decide doesn't change: an admin
    still decides any approval from Aprovações and its card.
29. **The counts say the same.** "N espera você" on an agent's tasks (the DM's header on the web and the phone, the task
    manager's rows and chips) counts only tasks whose `work` is `you` (`waitsOnYou`; an older server's, any wait on a
    person). Someone else's ok reads "Espera aprovação" (`taskManager.state.okOther`) with the clock, in grey: amber and
    the waiting square stay for what waits on you.

## Addendum (2026-12-08): a person's row always says something

In the web's members column a person who wrote no line had an empty space under the name, next to someone else's
"🍽️ Almoçando", unless away or busy: the row read as missing something.

30. **No line written, how they appear** (`presenceLine`): "Disponível" while online (`presence.available`; "Online"
    repeated the Online heading over the rows), else the presence word ("Ausente", "Ocupado", "Fora do escritório",
    "Offline", "Oculto" to yourself). The same word sits under your name in the sidebar and in "Definir status"'s
    preview of how others see you. The badge's label and the "Aparecer como" choices still name the state ("Online").

## Addendum (2026-12-13) — Work in conversation lists

31. **A thread shows its own work.** The face of an author or participant wears the aura only when that agent is
    working in that open thread. The same agent can start several threads and answer in the channel. A run's root
    alone cannot distinguish those cases. The thread list, live rows after a reconnect and “Parar e fechar” use
    where the run answers (ADR 0214). A pin shows who wrote the message.
32. **A return has a destination.** In DM previews and channel member lists, a scheduled return (ADR 0037) appears
    only for that conversation's main timeline. A thread shows its own return on its chip. The agent's availability
    and waits still apply across the workspace, and the task manager still lists all returns the viewer can read.

## Addendum (2026-12-13): an agent's line leads with our icon, never an emoji

33. **Our icons, not emoji.** An agent's line on every surface (the header pill, the name under the bar, the members
    column and sheet, the profile card, Home, a message's author) leads with an icon from the product's own set, in
    the line's colour: an emoji drew in each system's own style and read as the agent's own words. The kinds of §8 each
    have one (`AGENT_KIND_ICON` in `packages/client/src/lib/presence.ts`: a task `issue`, a routine `replay`, a channel
    `comment`, code `code`, long work `bolt`, a wait `clock`, a limit `pause`…). Each must read at 14 px: a branch
    alone (`pullRequest`) read as a chair, so it is off the list and a pull request is `gitPull`. The phone draws our
    line icon in place of the system's symbol there (`InlineIcon`, `own`), as the web draws its kit's.
34. **`set_status` picks an icon by name.** Its `emoji` became `icon`, one of a closed list both apps draw
    (`AGENT_STATUS_ICONS` in `@agenteschat/ui/presence/status-icons`, held by `apps/mobile/test/status-icons.test.ts`).
    It is kept in `agents.status_emoji`, the column that predates it; a name off the list, such as an emoji written
    before, reads as none and the line takes its kind's icon. The API sends it as the line's `icon` and `emoji` as
    null, so an older app shows its own fallback and never a name as text. A person's status keeps the emoji they
    picked.

## Addendum (2026-12-14): access for good asks the agent's owner first

A teammate saw "Esperando você" on another person's agent, and found no card for it: the agent had asked its owner, in
their DM, to turn on a connector it lacked (`request_permission`, ADR 0126 addendum of 2026-11-02 §1). That kind of
approval skipped §28's "the agent's owner first": everyone who may give access on the agent's page was asked, the owner
and every admin alike, with an inbox item and a push each.

35. **Access for good asks as every other approval does** (`askedOfSql`, `approverIds` for `notifiedIds`): the agent's
    owner, or its owner role's holders, when they may give that access on its page (they hold its `decidingKeys` on
    that agent, `managesAgentSql`); with nobody of theirs who may, everyone who may. Who may decide doesn't change: an
    admin still turns it on from Aprovações and its card, untold. A cover still never reaches it (ADR 0139).

## Addendum (2026-12-18): a work's line says whose approval it waits on

A person asked an agent for work in a channel. Its approval went to the agent's owner, as §28 asks, yet the line under
the work said "Esperando sua aprovação" to the person who asked: the work's line (ADR 0121) read an approval as theirs
whenever the request was theirs. Nothing waited in their inbox or over their composer, so they searched every
conversation for a card that was never theirs.

36. **The work's line reads §28 too.** A work waiting on an approval carries who it was asked of (`WorkView.approval`,
    `notifiedIds`), and the line under its anchor, a handed work's line and the agent talk card say "your approval"
    only to them (`approvalWaitsOn`). Everyone else reads that it waits on an approval, without "your", and the talk
    card keeps its amber for them alone. An older server sends no list, and the line reads the person who asked as
    before.

## Addendum (2026-12-22): on the phone, a DM's header is a face and a name

The header said the same thing three times. Under an agent's name stood its presence and what it does, its face wore an
aura for it, and the conversation's own working line said the step. On an iPhone it was two rows tall for that.

37. **The line under the name says only what the face can't** (`agentHeaderLine`, phone). Its own line, set with
    `set_status`, and why no answer comes now: it waits for you, it is out of office, it has no AI. Being free and being
    at work say nothing in words there: the badge and the aura show them (§25, §26), and the step is the working line's
    at the conversation's end. Its role is on its profile, one tap away.
38. **A person's line shows when they wrote one**, with when it clears. Their presence is the badge on their photo.
39. **A screen reader still hears all of it**: the presence in words, what the agent does or its role
    (`useDmLine`'s `said`).

Web: the DM's header keeps its line whole (§25, §33). It is one row there already, and the room beside the name is empty.

## Addendum (2026-12-22): on the phone, a list of conversations has no color of its own

Conversas said on the same screen, in amber, that Tito waited for an ok, that the channel's request waited, that a third
agent asked something. Every row with news was also bold, darker and dated in another gray. With several agents at work
the list had more marks than names, and the one thing that called on the reader looked like the other nine.

40. **The words say it, in the ink.** What waits on you leads its row's line with who asks and for what, in the ink and
    a step heavier, then the thing itself ("**Espera seu ok:** fazer o merge do PR #131", "**Otto pergunta:** qual
    fornecedor?"), in place of a state's word and a title. Work going on is in the ink, a wait that isn't yours is quiet
    after its clock. No amber, on a row, on Threads, on a favorite's mark or on the line under the list that says who is
    at it. The one color left is the red count of a message that called on you by name. Everywhere else a wait keeps its
    amber: a request's card, the inbox, the header.
41. **A request is said once, where it is.** The row of the conversation it was asked in says it: the channel's, the
    DM's, the thread's (`indexRowStates`). An agent's DM says only what was asked there, or what has no row in the list
    (a task's request, a file's, one in a channel the reader left), so one request never reads as two.
42. **What is only on this phone shows over the last message** (`withOwnWords`). My message that waits for the
    connection leads, after a clock, with its own words. Then the words left in the conversation's field
    ("**Rascunho:** …"), unless something there waits on me. The list reads them again when the field closes, never at
    each key.

Web: the sidebar's rows are one line with no room for the words, and keep the face's badge (§16).

Code: `apps/mobile/src/features/chats/now.ts`, `rowFacts.ts`, `useOwnWords.ts`, `ConversationRowView.tsx`; tests
`apps/mobile/test/features/home-now.test.ts`, `home-rows.test.ts`, `home-strip.test.ts`,
`apps/mobile/test/draft-store.test.ts`.
