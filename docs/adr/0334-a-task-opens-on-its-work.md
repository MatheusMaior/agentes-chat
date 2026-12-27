# 0334. A task opens on its work

- Status: Accepted
- Date: 2026-12-25
- Amends [0145](0145-task-conversations.md) (which thread is a task's conversation, and §6 on the web)
- Code: engine `packages/engine/src/issues.ts` (`backgroundWorksOf`, `conversationFor`) and
  `packages/engine/src/task-conversation.ts`; web `apps/web/src/components/TaskConversation.tsx`,
  `apps/web/src/pages/IssuePage.tsx` and `BackgroundWork.tsx` (`IssueWorkStatus`)

## Context

A person asks an agent for something in a channel. The agent takes a task and works in the background, and everything
it says goes to the thread under its message (ADR 0121). The task has a conversation too (ADR 0145), a different one.
So the card reads "In progress", the person opens it to see the work, and at the bottom of the page they find an empty
"Talk about the task". What they write there is read by the agent, in a place where the work's own messages aren't.

## Decision

1. **A task's conversation is where its work goes on.** It is resolved when the task is read, in this order: the task's
   own conversation once anybody wrote there; else the thread of its newest background work; else its own, made on first
   use as before. Work that posts in the main timeline is read at its progress card, whose replies are the thread. The
   count, who took part, the comment box, an agent's comment on the task and "Open conversation" all use this one
   answer. Nothing is copied or moved, so there is no migration, and a task people already talked in stays as it was.
2. **Only for who may read that thread.** The work's channel must be the task's own channel and open to the reader, or
   be public with the task tied to no channel. A direct message and a code session are open to their members alone, so an
   administrator who sees the task from outside isn't sent there. A task limited to some people (ADR 0151) keeps its own
   conversation, since the channel has others in it. So does a task tied to another channel than its work's, or what
   people write on a private channel's task would be posted in a public one, and one whose work was in a channel that is
   archived now. The thread keeps the channel's own access rules.
   ADR 0145 gave tasks a room of their own because most belong to no channel, and so that a private task leaves nothing
   in a timeline. Both still hold: those tasks have no such thread and keep their room.
3. **On the web the conversation is the task's first tab**, before Details, Files and History. It is the open one once
   there is work or a message in it, with the work's state and its stop in one row above the messages. The side column of ADR
   0145 §6 is gone.

## Consequences

- Opening a task shows its work: the messages, and a composer that writes to the same thread the agent posts in.
- A reply written from the task is a message in the channel's thread. Whoever reads the channel reads it, as they read
  the work.
- A person who may read a public channel without being able to post there reads the work in the task and can't comment
  from it.
- A task whose own conversation has messages doesn't show its work's thread as its conversation. Its card in the chat
  still opens the work.
- A task isn't idle while people still talk in its newest work's thread (`idleSql`), even for a reader who can't open
  that thread. What is said there doesn't change the task's own row, as in its own conversation.
- The phone resolves the same conversation, since the server does it. Its task screen keeps its layout.
