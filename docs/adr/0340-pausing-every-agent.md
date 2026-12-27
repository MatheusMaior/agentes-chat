# 0340. An admin pauses every agent and routine, and resumes them

- Status: Accepted
- Date: 2026-12-25
- Builds on [0008](0008-agent-runs.md) (runs and their waits), [0056](0056-operator-api-and-external-provisioning.md) §8
  (the operator's hold), [0053](0053-routines.md) (routines and their slots) and [0128](0128-task-manager.md) (the page)
- Code: `packages/engine/src/agents-pause.ts`, `parkForPause` in `executor.ts`, `AgentsPausedError` in `standing.ts`,
  `RUN_PAUSE_TOPIC` in `cancel.ts`

## Context

The people of a workspace could stop tasks one agent at a time and pause routines one by one. Nothing stopped all of them
at once, and a stop ends a task: what it was doing is lost. The only thing that stops every agent was the operator's
hold, which belongs to whoever runs the server and fails what is under way.

## Decision

1. **A switch of the workspace's own.** `organizations.agents_paused_at` and `agents_paused_by_user_id`, set and cleared
   by who holds `administrator` (`POST` and `DELETE /organizations/{orgId}/agents-pause`), audited
   (`organization.agents_paused`, `organization.agents_resumed`). Pausing twice keeps who did it first.
2. **Never mixed with the operator's hold.** A hold is checked first and keeps its words and its `org.paused`. The pause is
   refused as `org.agents_paused` ("An admin paused all agents."), with nothing about terms or how to contest it.
   Resume changes the pause alone, and is refused with the hold's own error while one is on.
3. **It refuses agents, not people.** `standingRefusal` says the pause only when asked for an agent, so search, calls
   between people and invitations go on. What a person does on an agent's computer (its screen, its browser, a terminal)
   goes on too (`operatorRefusal`). There, only what thinks (`brain.turn`, `task.start`) is refused.
4. **What is under way waits.** The process running a run aborts it as at a server's stop: the step ends, its results are
   saved, the job is handed back, and its next claim parks the run in `waiting_input` with the wait `agents_paused`. A
   turn on a computer does end there, unlike at a server's stop, and goes on in its session as a cut turn, told what it
   had done. A call our server was serving for that turn runs to its end, so it is on record. A queued run, or one back
   from any other wait, parks at its claim the same way. No job wakes this wait. A computer whose turn had ended is asked
   only what was left (what a person decided, a reply not sent yet, a new message), never the request again, and an
   approved action that hadn't started yet waits too.
5. **What a person writes meanwhile is answered at once**: the run fails with "An admin paused all agents.", and they
   send it again ("Try again") after. Written from an outside chat, which shows no such receipt, it is answered there in a
   message. One that names no agent starts nothing and gets no answer: the operators' explanation and `why_no_answer` say
   the pause. What the system brings (a timer, a finished command) waits in the inbox of the run parked in that
   conversation, so it doesn't pile up into runs.
6. **People keep their say over what waits.** A paused run can be stopped. An approval or a question can be answered or
   refused: the decision is kept, and the run acts on it once, after Resume. Until then an approved one reads as in line
   (`agentsPaused` on the approval), never as running; one whose run already ended keeps the state it had. A run
   stopped while an approved action runs keeps what that action came to on its call, and Continue tells it, a stop that
   comes after the pause included. Stopped once the action was done and before its computer was told, Continue tells that
   too. Decisions made while the turn that asked is still being cut are never left to a turn that won't resume the run:
   the job that finds one looks again 3 s later.
7. **Routines skip their slots** (`org_paused`), as on a hold, and keep their schedules. None is replayed. The pause never
   touches a routine's own switch, so one a person paused stays paused. A plain reminder goes out as usual: no agent
   works on it, and a person must not miss it. An operator's hold still keeps it.
8. **Resume queues only what the pause parked**, the oldest first, `PAUSE_RESUME_GAP_MS` (2 s) apart. A run the pause held
   for more than 7 days ends instead (`PAUSED_RUN_MAX_MS`). A routine's that hadn't begun is missed once its slot is 12
   hours old, as after its computer was away; one that had begun (a turn, or any call it made, one that waits for an
   approval too) finishes what it started, however old its slot. The
   recovery sweep ends them on time without a Resume too, and wakes one left with no
   job once the pause is over.
9. **Older apps** read a parked run as in line (`computer: queued`, `held: computer_busy`): it waits on nobody and goes on
   by itself. Long work has a state of its own (`agents_paused`): its card stays In progress, with no badge and nothing
   in its history, and its agent's status says nothing. Lists of who is working now (`GET /active-runs`, the team page,
   the active missions of the Home) leave it out.
10. **Agents don't join calls.** Bringing one in, or calling it, is refused with the pause's words. One already in a call
    says them instead of answering. Calls between people go on.

## Limits

- A command or a coding task an agent left running in the background on a computer goes on, as on a hold. What its end
  brings waits.
- Summaries, learning and search indexing of the workspace go on: no agent acts in them. So does the recap of a call that
  ended, also on an agent's own AI (`whilePaused`, on the gateway and on the computer's turn).
- A one-time routine that asks an agent, due during the pause, is skipped, not run late.
- The receipt of a message sent before the pause says its agent is in line, the word every installed app has for a run
  that goes on by itself.
- The other processes hear of a pause through the pub/sub. One that misses it sees it within 20 s, at the run's next
  beat, or at its next model call.
