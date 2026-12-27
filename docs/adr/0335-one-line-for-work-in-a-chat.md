# 0335. One line for work in a chat

- Status: Accepted
- Date: 2026-12-25
- Amends [0121](0121-long-work-takes-itself-home.md) (what a job's progress card shows, and its way in),
  [0137](0137-the-teams-right-hand.md) (the tasks handed on under a reply) and [0145](0145-task-conversations.md) (the
  line a taken task leaves in the chat)
- Code: web `apps/web/src/components/BackgroundWork.tsx`, `IssueWork.tsx`, `Fold.tsx` and `InPlace.tsx`

## Context

The same work had several faces in a chat:

- A tracked job showed a progress line with "Open thread" and the task's chip with a page of its own. Two ways in led
  to two places.
- A task an agent took by assignment showed a line that never changed. It said the agent took the task, also after it
  was done.
- Tasks handed to other agents showed as chips that said "In progress", also while one waited for the person's answer.

Each is small. Together they ask a person to learn how the app stores work before they can follow it.

## Decision

1. **A task an agent took or was handed is one line in the chat**: its number and title, the agent's face and name, the
   state of the work, and a chevron. The state is the work's own ("Working", "Waiting for your answer", "Done",
   "Stopped"), not the board's. Only a wait on the reader has a colour. The line follows the work to its end. While the
   agent's run isn't tracked as work yet, the line says how that run stands, and before any run, the task's own stage. It
   is the same line for one task, for several handed on at once and for one that is over.
2. **The rest is one press away.** The line opens under itself: how long, the agent's last message or the question it
   asks, one way in, and Stop while it works. Every line starts closed, the waiting one too: with several tasks at once,
   details nobody asked for hide the one word that matters. The pressed line stays where it is, and moves up only by
   what would open under the conversation's foot. News of the work never closes it.
3. **Lines under one message share one width**, so their states end on one edge. A long title is cut and reads whole
   once the line is open. The state is never cut.
4. **A job an agent took on in the chat, and a routine it started there, are the same line** under its words. The
   message says who, so the line doesn't repeat the face. Inside, the job keeps what only it has: the steps it is on,
   where it posts its updates (in a menu after Stop, for who asked), and Stop also while it waits, since it may have no
   task to stop it from. There is no second look for work.
5. **The way in opens the conversation the work goes on in**, or the result once it is finished. When that is the
   task's conversation (ADR 0334) it opens over the chat, in the task's dialog. When the work goes on in another thread,
   that thread opens. What a job in the main timeline asked or answered opens there, since the task's conversation is
   the thread under its card. For a reader who can't open that other conversation, the way in is the task.
6. **Two agents talking keep their talk line** (ADR 0095). It is a conversation between them, not a task.

## Consequences

- Someone who looks at the chat knows which work is going on, which waits for them and which ended, without opening
  anything.
- Several tasks handed on at once take the height their chips did. A job takes less than its card did.
- What an agent last said, and what it asks, takes one press.
- The phone's cards take the button's new name and keep their layout: the line is still to follow there.
