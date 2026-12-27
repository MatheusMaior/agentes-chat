# 0336. A message can be edited, deleted and brought back

- Status: Accepted
- Date: 2026-12-25
- Amends [0009](0009-messages-partitioning.md) (a trigger on `messages`), [0010](0010-realtime.md) (the event
  `message.deleted`), [0190](0190-confidential-results.md) §8 (the prune takes a message's versions) and
  [0337](0337-forwarding-a-message.md) (a deleted message's words leave what passed it on)
- Code: `packages/engine/src/message-changes.ts`; what still waits on a message in `message-waits.ts`; the guard in
  migration `0542_message_versions`; the copies in `copiesOf` (`messages.ts`), `requoteNotifications`
  (`notifications.ts`), `forgetSummariesOf` (`context/summaries.ts`), `renewThreadTitle` and `renameRangesOf`
  (`threads.ts`), `rewriteAnswer` (`questions.ts`), `rewriteHandoffNotes` (`browser/handoff.ts`), `forgetProposals`
  (`context/proposals.ts`), `followThreadName` (`threads.ts`: `relabelThread` and `rewriteMissionOrigin`), `renamedStop`
  (`run-stopped.ts`), `renameSessionOf` (`code-sessions.ts`) and `followForwards` (`forward.ts`); what agents are told
  in `changed-messages.ts`

## Context

A message's words don't stay in its row. Replies keep a line of it, quotes name it, inboxes and pushes quote it,
threads take their name from it, search indexes it, summaries and memory are written from it, and agents read all of
that. No table can hold a foreign key to a message (ADR 0009), so nothing follows a change by itself. And dozens of
statements update a message by its id alone, from runs and jobs that may end long after a person deleted it.

## Decision

### 1. The row says what the message says now; `message_versions` keeps what it said

One row per change, holding the message as it was right before it: `edit`, `delete` or `restore`.

- **An edit** changes the words alone. Its earlier words are for whoever reads the conversation
  (`GET …/messages/{id}/versions`), as long as the message is there.
- **An operator's review of a run or a task** ([0056](0056-operator-api-and-external-provisioning.md) §6) gives the
  request as the work was given it, then each later wording (`Edited to`), so an edit never changes what a review
  says was asked. Edited while the work ran, the request's label says so, as its agent was told of it. A deleted message's words are in no review, its earlier versions included.
- **A delete** empties the row and moves everything it held into the version, for Undo. Nobody reads that version:
  not the conversation, not an administrator, not an operator's content read, which says `deleted` and no more.
- **After 30 days** (the trash's own time) a daily job erases a deleted message for good: every version of it, its
  earlier words included, and its recording. It holds each message as Undo does, so one that came back keeps all of it.
  A workspace kept from deletion (a hold) keeps its own.

### 2. The database keeps a deleted row empty

A trigger on `messages`, `messages_keep_deleted_empty`: an update that leaves `deleted_at` set also leaves the body and
the people mentioned empty and `meta` with a short list of ids and marks. A list of what stays, so a new key never
leaks. It holds for every writer there is and will be, which 60 checks in code would not. Words from outside beside its
own (a post it answered, a forwarded one, ADR 0117) leave the mark `readOutside`, or deleting the message would lift
from the run that read them what holds it back.

A deleted message is also never published as a message (`publishMessageCreated`), or a late write to its row would put
an empty one back on people's screens. An email of an agent's mailbox (ADR 0333) hidden while in Spam uses `deleted_at`
too and is no deleted message: the trigger passes it.

### 3. Who

To someone who can't read the conversation, the message is one that doesn't exist, in all four calls.

**An edit**: only the person who wrote it. An administrator changes nobody else's words.

**A delete**: the person who wrote it; and in a channel (or a thread of one), whoever has `administrator`, whoever wrote
it, an agent or an app included. Never somebody else's in a DM of any kind, in a task's, a file's or a code session's
conversation. One function decides (`mayDelete`), and the apps' menu asks its mirror in `packages/client`, which a test
keeps equal to it.

**An Undo**: only who deleted it, while they may still delete it. What an administrator deleted its writer doesn't bring
back, even one who had deleted it once before: the last delete counts.

It is one and the same delete: the same menu item, the same toast with Undo, nobody asked or notified. The audit log
says who deleted it and whose it was, never the words. The place it leaves in a thread doesn't say who deleted it.

**Not while it waits.** An agent's or an app's message is refused (`message.waiting`, `stillWaits`) while something
waits on it: an approval, a question, a secret, a help in its browser, a folder of a computer, options or a vote, an
event, a change to memory or settings, a mission's card, a card that wakes its agent or keeps an answer; or a run parked
on its note, long work told on its line, a session in a coding app, a call being recorded or summed up. A request that
joins a card holds it, so a card being deleted takes none (`openApprovalCard`). Whoever waits would never be answered,
and Undo would bring back a card that moved on without it: while its row is deleted, nothing written to it is kept. A
card with no end of its own waits a week, as in the inbox. A button nothing is held by (open a screen, invite people)
doesn't count. Once settled, the card goes with the message and comes back with it, and its record stays where it is
(`approvals`, `agent_questions`, usage).

Not the lines the server wrote: the root that stands for a thread made from a range, a task, a file, a mission or a code
session is neither edited nor deleted, by anybody. Not editable either: a voice message, a GIF, files or a forwarded
message with no words of its own, an answer given on a card (the card keeps its own copy) and anything in a confidential
thread. An archived thread is read only for this too.

### 4. Nobody is asked or told again

An edit starts no run and sends no notification, even when it names someone new. That person's unread count sees the
mention; someone it stops naming loses the notification. A deleted message whose job is still waiting is routed to
nobody. An agent whose run ended because the message was gone is the one exception: Undo asks it again (§9).

### 5. What an earlier version may show

People edit a message to take a password out. So an edit's version is stored with whatever our own detection knows as
a credential masked: the shapes the composer warns about (`key-shapes`), those a tool's output is redacted by
(`redactCredentials`) and those memory refuses (`maskSecrets`). It is masked again when shown, for what the detection
learns later. Saving a proxy from a chat card (ADR 0262) hides its password in the versions too, and in what passed that
message on.

### 6. Copies are written again, not patched when read

Agents read `meta` from the row, so what a reply says of the message it answers has to be right there:

| Copy | Edited | Deleted (Undo puts it back) |
|---|---|---|
| Replies (`meta.replyTo`) | the new line | says it is gone |
| Quotes (`meta.quotes`) | `editedSince` when it no longer says the passage; the web's card of it says Edited | `deleted`; the passage is in the quoter's own words and stays there, but the web's card in its place says only that the original is gone |
| A thread's root | | with replies it keeps its place with no words (`deleted`), and everything that works in its thread goes on (`holdsThreadSql`) |
| A thread's title a model wrote | asked for again a while later; one of an edited root goes at once | goes, and is asked for again; Undo asks too and brings no old one back |
| What copied a thread's name: its inbox items, a mission's `mission.md`, which quotes the first message too | says what the thread is called now, whenever the title or the first message changes | the same |
| The note that a task was stopped, named by its thread | the same | the same |
| A code session named by the request that opened it | named by the new words, unless a person named it | named "Code session" |
| Threads made from a range that starts at it, named by its words | named by the new ones, unless a person named them | named "Thread" |
| The card of a question or a browser help it answered | not editable; the help's note follows | the answer goes, the question stays answered |
| Inboxes | the new words | its items go, those of its card or its report too; a merged one loses the words, and a question the reply of its agent before it |
| The line of a long work, which quotes its latest update | | loses the quote |
| Search | out in the same transaction, and in again by a job with the new words | out in the same transaction; what it only named or fed (a thread from a range, a profile) comes in again with what is left |
| Thread and week summaries that cover it | emptied, written again when needed, from the last version that doesn't cover it | the same, and again on Undo |
| Memory | stays | emptied, with the receipts that quote it, when it came from deleted messages alone, unless it is the agent's own note |
| An entity's profile | stays | loses the line this message gave it |
| A change proposed from that memory, and the right hand's card that asks about it | stays | emptied, and nobody can apply it; one already applied stays, as the instructions or the context it is now |
| The lesson left by refusing or undoing such a change | stays | the same as memory: it names the same messages |
| Files | stay | an upload, or a file its agent made for it (never a live one), on no other message of the workspace, on no task, in no mission's delivery and in no email an agent sent or waits to send goes to the trash, with its public link, if whoever deletes the message may delete it; in doubt it stays |
| Messages that passed it on elsewhere (§8) | stay as they were | lose its words, its author's name, its files and its GIF; the comment beside them stays |
| A conversation summed up for one person (ADR 0017) | written again if it changed while the model wrote | the same; past a second change it is refused |
| Wiki backlinks | read again | gone |

What people copied themselves (a task's text, a wiki page, a reminder they set on it) is theirs and stays, and so does
what they asked an agent to change, waiting for someone's yes or not.

**Emptied, not only archived.** People and agents open archived memory. What it said waits for Undo in the message's
version, so the daily erase takes it too; the empty row left behind is listed nowhere (`notForgottenSql`).

**A person's correction of a reply** is theirs: once the reply is deleted, the lesson keeps what the person said, and
quotes it no more (`requoteCorrections`).

**A name may hold any message's words.** A model reads the whole thread to title it. So a title is never kept for Undo,
and what copied it is written from what the thread is called now, whichever of its messages changed, never by comparing
with the words that went (`followThreadName`). Our copy of `mission.md` is written in the same transaction, as people
open it while its computer is away; the file there follows with the sync, and what is kept of an edit made there leaves
its Origin out.

**Memory is there while one of its messages is.** Two messages behind one memory may be deleted and come back in any
order. What a delete takes is kept as the lines it took and the place of each (which stays, empty), never as the whole
text, or an Undo would write back what another delete took since. It is kept in the version of every message it came
from, so whichever comes back brings it back. A new text of a memory (`update_memory`) names the message it came from
alone; one that adds to the old text names both.

**What is being written meanwhile.** A model may be reading a message as it is deleted. Whatever writes from it holds
the messages it read in the same transaction and looks at them again: memory whose messages are all gone is refused
(`requireLiveSources`), a title is asked for again, a summary is dropped (`stillAsRead`). It compares what each message
says, never times: a delete's time is from before it commits. What is written from memory read before (a new version, a
copy, a skill, a proposal) looks at that memory again (`requireAsRead`), and so does a summary written from an earlier
one. The same goes for a copy made of the words themselves:

- What an agent posts holds the request it quotes, the note of a stopped task holds the thread's name, and a thread made
  from a range holds its first message.
- A person's reply is read by a judge before it is written, which may take seconds. Once written, it holds the messages
  it answers and quotes and looks at them again (`withFreshCopies`). The note of a browser help does the same with the
  message that ended it, an inbox item with its message and its thread's name, and `mission.md` with the thread.
- A search document looks at what it was built from.

**An agent's own note.** An agent's `remember` with nothing a person said behind it, and its how-tos, stay. What its
learning took from a person's words, or from another agent's, goes with them (`goesWithSources`), though both are
written as the agent's.

**Cost.** Nothing leads from a message to its copies. An index on `meta` would: but Postgres writes every index of a
row again when an indexed column changes, and `meta` is the column every card, poll and long work updates, so each of
those would pay for something as rare as an edit. Copies are always in the same channel and after the original, so the
change walks the channel from there by its index `(channel_id, created_at)`, 5,000 messages in the change's own
transaction and the rest page by page in a job (`message.copies`), which reads the message again at each page. Most
edits come within minutes and never need the job. Until it ends, a reply thousands of messages later may show the old
line; a list still blanks a deleted one when read.

### 7. How the apps hear of it

`message.deleted`, with the place it keeps for its thread. An edit and an Undo are `message.created` with `changed`, and
the message in `changedMessage`, never in `message`: apps from before this add what comes there to the list they have,
and one older than the list would become its first row, hiding everything in between. They read the list again instead.
The card of a question whose answer was deleted or came back goes the same way: `question.answered` says a run goes on,
and those apps would show an old one at work.

### 8. What was passed on elsewhere

A forwarded message holds a copy of the words (`meta.forwarded`, ADR 0337) in a conversation its writer may not be in.

- **An edit changes none of them**, or somebody could change words where they can't write. A forward is what its sender
  saw, and is not marked as edited.
- **A delete takes the words out of every one of them**, in the same transaction, with the author's name and id (the
  apps find a name by it), the files and the GIF. The card stays with `deleted: true`, and the apps say it with a
  reply's words for a message that is gone. The comment beside it is its sender's and stays. Everything that copied
  those words from there (replies, inboxes, search, summaries, titles, memory) follows as for a message of its own, and
  the apps hear of it as of an edited message (`changedMessage`), with no `editedAt`. A list, a thread or a reply of one
  that only passed the message on treats it as deleted (`wordsGone`).
- **Undo** writes all of it back.

`message_forwards` finds them: one row for each forwarded message, written with it, with the messages whose words it
carries (`source_ids`, by a GIN index) and where each one's begin (`starts`). There are several when a message is
forwarded that quoted another under its comment:

- Passed on again **with nothing added**, it still is the first message, by its first author, and follows that one
  alone. Deleting the one in between changes nothing there.
- Passed on again **with a comment**, it carries the comment and quotes what it had forwarded. It follows both: the
  first deleted, the quote goes and the comment stays; the one with the comment deleted, all of it goes.

What a delete takes out waits in that row (`kept`), whole, and the message is always written from there with what is
left of its sources, never from what another delete took: two deleted and brought back in any order never bring each
other's words. A source erased for good, or gone with its channel, leaves `kept` with the daily job.

**Files.** One everybody there could open already went as it is: its link goes, and the file follows its own message. A
copy made for the forward goes to the trash with the words and comes back with them, by the rule of a message's own
files (§6), of any kind: used there since, or a document somebody wrote in, it stays in the Drive. This server moves it,
not the person who deletes, who may not see it.

**While it is being sent.** A forward holds its sources in the transaction that writes it. A delete that comes first
leaves it nothing: it is refused as a message that isn't there, and the files copied for it go. One that comes after
finds its row.

**From before `message_forwards`.** Forwarding came before this table, so a server that upgrades has forwarded messages
with no row, and its old process may write some during the deploy. Once per database, ten minutes after the start
(`recordOldForwards`, a boot task), each gets one by the message its card names, and loses the words if that one was
deleted meanwhile. The files copied for it are told by who made them, where and when. One that passed on, with a
comment, a message that had itself forwarded another names only the one in between: deleting the first doesn't reach the
words quoted there.

### 9. What an agent is told

A run reads its conversation once, and a computer's session goes on from one run to the next: neither sees a change by
itself.

- **Each change is told once** (`changed-messages.ts`): a run is told of the messages it read that changed since, and of
  those its agent's run before it here read that changed after that. An edit says the new words and how to open the
  earlier ones; a delete says when the message was sent, never what it said; a message deleted and back in between says
  nothing. The run's step `toldChanges` is the record, so it doesn't matter which process told it. A computer's turn
  that was told and then cut is told again when it is sent again (`cutTurnContext`).
  It hears of at most 20 messages at once, and of the rest at its next step.
- **By who deleted it, not who wrote it.** Its own messages count as read, so it is told when one of them goes, as of
  any other and with no word on why.
- **What its history already has is no news**: a change made between the run and its first read of the conversation (a
  typo fixed at once, the Undo that asked it) is recorded as told, with no words. Only one to a message its agent's run
  before it read is still told, as a computer's session holds the old words. Any older message of the conversation
  counts as read, also one past what the history holds: a summary, a search or an earlier run may have shown it.
- **Where**: read in the same statement as the run's inbox, before each call to the model; and with the result of a
  computer's next call of one of our tools (`readAtToolBoundary`), as its turn may be the whole run.
- **A run at work isn't stopped.** Told that what it was asked is gone, it stops by itself and says in one line what it
  had done, or ends without a word. It may once every message people asked it with is deleted (`askTakenBack`, read from
  the messages themselves, so a restart or an Undo changes nothing); background work ends so too, with no line that it
  ended. While one of them stands, it owes that one its answer. Stopping it at once is the stop button's.
- **A run that hasn't begun ends without a word** when its message is deleted, a person's, an agent's or an app's,
  parked on its plan or its computer included: when it wakes, before anything is asked of either. One whose first turn
  did something, or still runs on its computer after its server went, has begun. What else was sent to it, read already
  or not, gets a run of its own.
- **Undo within a day asks again** the agents whose run ended without a word because of the delete, if they are still in
  the channel, or the message asked them from outside it, and the run did nothing: a new one takes its place. The run
  ends in one transaction that holds the message, so an Undo at that moment either keeps it going or finds it ended.
- **Earlier versions** open with `expand` and the message's id, masked as for people, only where the agent may read the
  message. An edited message's line in the history and in `read_conversation` says so, with that id. Of a deleted one,
  `expand` says only that it is gone.
- A run started by a stranger's email is told nothing: those are the words of people here. An agent asked from outside
  the channel hears of its own thread alone, as that is all it reads.
- **What was passed on to it** (§8) and lost its original has no change of its own, so a row in `message_versions` with
  `meta.passedOn` and no words says that it lost some or got them back. With nothing left (`wordsGone`) the message is
  as deleted, for the agent too: the same note, naming who passed it on and not who deleted it, the same quiet end, and
  the original's Undo asks again. With a comment beside it, or words of another message left, it is told which went and
  what stands, and what was asked there still waits for its answer.
- A message sent to a run and deleted before the run read it is read when it comes back: the step says so
  (`steeredMessageIds`), so what it holds from outside counts and a later change to it is told.

## Consequences

- `message.deleted` is new: an app from before it keeps the message on screen until it reads the conversation again.
- A row that is there with `deleted_at` set can still be a conversation's root: `messageView` gives its place with no
  words, and `requireThread` takes it while it has a reply.
- An edit of an old message changes its line in the agents' history, so the cached prompt after it is read once more.
- What already left can't be taken back: a push on a locked phone, an outside chat, an agent's transcript and the
  steps of its run, a routine's own record of what it reported, the branch of a code session named by its request.
- Until a new title comes, a thread whose title went is called by its first message, after Undo too.
- A thread's summary covering an edited message goes whole. What only it knew (replies past the 400 a summary reads)
  is lost, except what an earlier version, from before that message, holds.
- An entity's profile from before this names no message: its lines stay.
- A profile written again while a message was deleted doesn't get its line back with Undo: the versions from before do.
- Memory from two messages keeps the words of a deleted one while the other is there, and so does memory from a message
  that passed it on with a comment.
- An app from before `forwarded.deleted` shows a forwarded message of nobody it knows, with nothing under it.
- A channel deleted whole takes no words out of what was passed on from it: nobody deleted those messages.
- Deleting a message passed on many times writes every copy in one transaction.
