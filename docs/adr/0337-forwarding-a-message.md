# 0337. Forwarding a message

- Status: Accepted
- Date: 2026-12-25
- Extends [0250](0250-message-origin-and-whose-words-count.md) (whose words count), [0190](0190-confidential-results.md) (confidential
  threads) and [0100](0100-voice-messages.md) (voice messages).

## Context

Passing a message on meant copying its text. The copy lost its author, its time and its files, and to an agent it read
as the words of whoever pasted it: an order hidden in a colleague's message, or in an email an agent had quoted, became
the person's own request.

## Decision

1. A post takes `forward`, the id of any message its author can read now. The server reads that message and stores it
   in the new one as `meta.forwarded` (`messageId`, `author`, `authorName`, `body`, `createdAt`, `outside`, `voice`),
   as it was at that moment. Nothing about it comes from the client. The new message's own `body` is the sender's
   comment, which may be empty.
2. Forwarding goes to conversations, never into a thread. The apps offer the person's channels and direct
   conversations, the latest first, then the people and agents they never wrote to, up to 10 at a time. Each one is an
   ordinary post, with the rights, limits and notices of any post.
3. A message forwarded with nothing added goes on as the original, with its first author. One forwarded with a comment
   carries the comment as its words and what it had forwarded as a quote under them.
4. Files stay readable where they arrive. A file everyone there may open already goes as it is. Any other is copied
   into the new conversation, whole in memory, so a copy is at most 256 MB. A voice message goes as its words and its
   recording, and lists still never show the words.
5. These don't go: a confidential message or file, or anything of a confidential thread; a deleted message; a line the
   server wrote (a notice, a missed call); a card with its own state (an approval, a question). What the person can't
   read answers as if it didn't exist.
6. To an agent the forwarded words are data. They reach the model in `untrustedBlock`, with who wrote them and when,
   and a line saying that only what the sender asks in their own words is a request. With no comment the agent says
   what matters in it and does nothing until asked. Mentions in the forwarded words mention nobody and start no run.
   What came from outside the workspace keeps its mark (`outside`), and `ownTyped` never counts the forwarded words.
7. The apps draw it as a block of its own under the comment, with the author's face and name and the time it was
   written. A photo or a GIF alone shows whose it was over it. Only links in the sender's own words get a preview.
   On the web, the message a reply answers and a passage quoted from a message are the same card, cut to two and three
   lines, which opens the original.

## Consequences

- The copy doesn't follow an edit of the original: it is what its sender saw. Deleting the original takes its words, its
  files and its author's name out of it, but not the comment, until Undo ([0336](0336-edit-and-delete-a-message.md) §8).
- The new conversation learns the author's name and that the message exists. It never learns the conversation it came
  from: neither the block nor the API names it.
- A message to several conversations is several posts. One that fails is said by name and can be tried again alone, and
  the client id of each keeps a second try from posting twice.

## Rejected

- A link to the original. People at the destination often can't open it, and an agent would have to read it with
  somebody's rights.
- The words pasted as a quote in `body`. Everything that reads a message's body as the sender's words (approvals,
  memory, mentions) would then take someone else's.
