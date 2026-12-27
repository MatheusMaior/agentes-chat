# 0338. A post the person asked for goes out without asking again

- Status: Accepted
- Date: 2026-12-25
- Amends [0015](0015-tool-gateway-and-approvals.md) (which calls ask, and what is approved ahead),
  [0053](0053-routines-unattended-work.md) (an action set for a routine's run),
  [0170](0170-social-and-ads-connectors-of-our-own.md) (the links a network fetches files from) and
  [0302](0302-public-drive-access.md) (the approval of a public link an agent makes).

## Context

At the level that asks only for what is risky, one Instagram post could open three cards or more: a public link for
each file, the step that prepares the post, and the step that publishes it when it was set for later. The person had
already said all of it in the conversation: which text, which picture, when. Each card stopped the agent until someone
tapped, and one tapped late missed its hour.

Publishing itself has asked nobody since posts became plain writes. What asked was everything around it.

One judge deciding for every action of every app would have to know what each of them does. A narrow question about one
kind of action can be tested whole, and is where this starts.

## Decision

If they asked for it, it gets done. A card opens only for what they didn't say.

1. **Files by their id.** The steps that hold a post (`ComposioWay.posts`) take a Drive file's id where the network
   wants an address. The server signs a link good for an hour, to the version the file has then, when the call runs. No
   public link is made or replaced, and the agent, the conversation and the record never hold the address: it is taken
   out of what the network answers. An argument is replaced only when it is an id and nothing else. A file that can't be
   posted, or a server the internet can't reach, is said before anyone is asked.
2. **Rules in code** (`context/asked-to-do.ts`). The first that doesn't hold opens the card, and no model is asked:
   - the agent asks only for what is risky, and nobody set this step to ask on the connection;
   - a person typed the request to this agent, decides its approvals, and nobody else wrote into the run. Not work
     passed on by another agent, a relayed message, a confidential thread or an outside meeting;
   - every message of the request is in that person's own words (see "What counts as typed");
   - they typed something, or picked an answer: a picture, a quoted line or a recording with no words orders nothing;
   - nobody refused or took back a card for this app over the same order, and no card of it holds a post. The order is
     its messages, so a card of another run they were written into, or that the agent's own message started, counts;
   - one order is one post, on whatever account: the request that freed one asks for the next, and so does another run
     the same message was written into, unless the call did nothing. An order more than a day old frees none;
   - every file was put here by that person or made by this agent. An uploaded file is always marked untrusted, so
     where it came from is read in what the server wrote of it: a file the agent saved from an email, a site or an app,
     and one with the same bytes as anyone else's, isn't theirs;
   - nothing in the call but its words, the files, where it goes and what readers never see: a tagged account or a
     place asks. The account's id isn't compared: a sign-in reaches one account, and its network gives it two ids;
   - a text they neither typed nor saw holds no link, handle, email or phone they didn't type, compared whole.
3. **One question to the judge** (`ASKED_TO_POST`): did they ask for this post to go out? It reads their words in
   order, what they typed the day before, the questions they answered, the agent's last messages (told apart, so an
   "ok" to the last one is no yes to an older one), the files' names and the post: its text, its picture's
   description, its sound's name, feed or story. Never a page, a tool's result, the
   agent's reason or anyone else's words. It passes at 0.8. No answer in 5 seconds, an error, no model, or more than
   8,000 characters of words (never cut: a "wait" could be in the part left out) opens the card.
   A step that asked nobody before, a carousel's, asks the same way once it takes the workspace's files, whatever level
   it was saved at. Only a person who sets the step to ask changes that, and it asks every time. So does one made of
   posts already prepared (`ComposioWay.parts`): their ids say nothing of what they hold, and it brings its own text.
   Where a saved yes covers it, their order goes on under the carousel's own id. With neither in it, a carousel of public
   addresses asks nobody, as before this decision, and so nobody is asked when
   the step that publishes it is set for later: what it shows is on the internet already, and its post can be undone
   until its time.
4. **The question sits on the step that shows the post**, not on the one that publishes it, which carries only an id.
   So where a card is needed there is one, and it shows the text and the files.
5. **Setting a post for later asks only where posting it now would** (`SCHEDULED_POSTS`), and only when the person who
   asked decides the agent's approvals: otherwise its run would ask at that time and miss it. The level, the tool and
   that right are read again then, and so is why nobody was asked, kept with the action (`approvals.unasked_for`): their
   order, while the files are still theirs or the agent's; a saved yes, while it still covers the call; an agent that
   never asks, while it still never does. When that is gone a card opens, for the step that only publishes too. An hour already past that day is asked about, never moved to the next. On a routine
   that was there before, it keeps its card. Every other action set for later does too, an ad's budget included, even
   one a call now would do without asking.
6. **One line with Undo** says what was set, in the reply, until it goes out. Undo takes back the stored action, and its
   one-off with it. Moved, changed or canceled anywhere, the line closes. Its run always tells how it went, a failure
   too: no card is left to hold that.
7. **A later "wait" always counts.** Whatever the person wrote after the order, wherever the agent takes part, goes to a
   second question: every conversation it is in, their direct one, its tasks' comments, a thread it worked in, a message
   that woke it or that it was given at work, wherever they named it, and the comments of the post's files, of those
   attached to the order and of those it made (a reply to a picture goes to its comments). The question
   (`POST_TAKEN_BACK`): may it hold, stop or change this post? One word alone does, in any language, whatever else that
   word can mean. It is asked when the post is prepared, when it is
   published (any run of the agent may do that), when it is set for later, and again at its time. Under 0.8 that it may
   go, with no judge, or with any of it in a confidential thread, a card opens then: a post set for later doesn't go out
   on a "don't post it" its agent never acted on, and can be approved from that card. Nothing written since asks nobody
   anything. This question can only stop, so here everything under their name counts, whoever worded it. What others
   worded is read apart, so it never lets go of a post the person held.
   A no pressed on a button counts the same, with no question: a card refused, or a set post undone or canceled, over
   the same order or the same prepared post, opens a card whichever run asks again. One the agent moved or changed
   itself (`replaces`) is no refusal.
8. **For a day too far for a prepared post** (it waits a day at most), the step that prepares it is what is set for
   later, whole: the same call, judged the same way, and its run publishes it. Setting the publishing step for later
   than that is refused.
9. **An agent never lets a routine prepare posts by itself** (`own_actions`): that is a standing yes to any text and any
   file, and the judge gives none. A person gives it, on the first run's card or the routine's page. Then its files must
   still be that person's or the agent's; its text is what they let it write.
10. **A saved "always approve" covers the action, never anyone's files.** A rule covers a call with files only when
   each is the agent's or of who the run works for; else it asks, with nothing to keep for good.
11. **All of it waits for `ASKED_MEANS_APPROVED`, off by default**, so an upgrade changes nobody's cards. Off, a link
   opens its card and a post's steps are tools like any other: they ask as they did, now and for later, a file's id is a
   plain text in them, a saved yes covers them, a routine keeps the actions it was given, and what agents read of all
   this is what they read before. A post set while it was on opens its card at its time. The apps learn it from
   `GET /api/app/auth-config` (`askedMeansApproved`), and say that posts and links asked for go out without asking only
   where they do (`approvalsLevelText`).

## Public links

`request_public_link` works the same way, with its own questions. It opened a card even at the level that never asks,
even to a person who had just typed what the card then asked. It is made at once, at both levels that don't always ask,
when all of this holds:

- a person typed the request to this agent, all of it within the last day, and nobody else wrote into the run. What
  counts as typed is the same as for a post (below). With nobody behind it, the call is refused, as before;
- that person may share the file, by the same check the card makes. Whether they decide the agent's other approvals
  doesn't matter: a link's card is theirs alone;
- it can only be the file they mean (`fileTheyMean`), since the judge reads names and a name says nothing of which file
  has it. One they attached or linked, when they did. Else no other file they can see is called the same, its ending
  and a copy's number aside. And its name and content are from before they asked, unless they changed it themselves, or
  this agent made it for them and its bytes are nobody else's;
- the file has no public link: a new one ends the old address, which may be in someone's hands;
- the order had no card for a link yet, whatever became of it, and no card for the file waits;
- one order is one link, as with posts: each message of it counts once, whatever runs it was written into;
- the judge says at 0.8 that they asked for this file's public link, and that it lasts what they said
  (`linkQuestions`). It also reads the name a renamed file came with, and those of up to 10 other files they can see that
  are called much the same: "the contract" with two contracts there asks. With nothing said the link lasts 24 hours. Any
  other length needs their words for it, and a vague one ("a few days") asks. No end has a question of its own: only
  words that say so count, never a long or open time;
- nothing they wrote since, anywhere the agent takes part or in the file's comments, may stop or change it
  (`LINK_TAKEN_BACK`, as a post's).

Only Jev is asked. The workspace's small model answers with full certainty whatever it thinks, so its number is no bar,
and these questions were never tried on one: without Jev the card opens.

What is made is what was judged: the file's saved version, at the address links have (`DRIVE_PUBLIC_URL`). The agent
gives the link in its reply, with when it ends and that it can be turned off in Share. The cases are in
`packages/engine/eval/asked-for-link.ts`.

## Silent measuring

Every other action of a connected app keeps its card. Which kind comes next is chosen by numbers, not by a guess: with
`ASKED_MEASURE` on, a card that opens for such an action, on a person's own run at the level that asks only for what is
risky, is also read by Jev (`context/asked-measure.ts`).

- The card is open before anything is asked, and never waits. A judge that fails or is slow leaves no trace.
- Three wide questions (`ASKED_FOR_ACTION`): did their words ask for this, what harm the action itself does, and whether
  it differs from what they named. They decide nothing. A kind is freed only with a narrow question of its own, tested.
- Kept, in the audit row the card already writes (`details.measured`): the probabilities, and the first rule in code that
  would have kept the card anyway (`AskedRule`). No word of anyone's. A workspace's audit log leaves them out.
- Nothing in a confidential thread, and nothing asked where a rule leaves no words to read: nobody typed it, not all of
  it is in their own words, someone else wrote into the run, the words or the call are too long to read whole, or a
  credential is anywhere in what would be sent, their own words included.
- At most five questions a minute per workspace; a card a rule keeps with no question takes none of them. Only Jev is
  asked: the workspace's small model gives no real probabilities.
- The count is the server's, and so is its cost: recorded as billed to `server`, with no agent or run
  (`JudgeRequest.forServer`), it is outside the workspace's platform AI for the month and every report of its usage. A
  workspace past that month's platform AI isn't measured.
- Off by default: a self-hosted server's key would pay for a count it may not want.
- An action set for later isn't measured: its card is `schedule_action`'s. What they wrote after the order isn't read
  here, so what would have gone is an upper bound.
- `bun run report:asked` counts, by the verb in the action's name, how many would have gone without a card, which rules
  kept the others, and what people pressed. A card counts as measured only where Jev answered. What they pressed proves little: most cards are approved, asked for or not.

## What the judge can't do

The judge lifts one card, once. It can't lift a refusal, change a level or keep a rule. Each call that went without its
card is in the audit log with who asked and how sure the judge was.

## What counts as typed

One rule, `wordsOf` in `message-origin.ts`, for every message under a person's name in a request:

| Message | Their words |
| --- | --- |
| Typed in our apps, in their linked outside chat, or sent through a connection holding `manage` | All of it |
| Recorded | What they said, and what they typed beside it; never our line for a recording with no words made out |
| With quoted lines | The rest; the quoted lines only tell what it points to, as what the agent showed does |
| An option picked on a card or a question | Told to the judge as an option the agent wrote, which answers its question alone. Its links aren't theirs |
| Written on a card instead of picking | All they wrote |
| A card, or a question's option, written after its agent read outside | None: the card opens |
| A block's proposal sent back | None: the card opens |
| Someone else's message passed on | Their comment, but what it is about is unknown: the card opens |
| A ready answer, a button's request, a card's draft, a retry, the words that open a suggested code session (`meta.untyped`) | None: the card opens |
| A task's comment through a connection without `manage`, a word to a coding app | None: the card opens |
| Relayed (a script, an AI app that only sends, a forwarded outside chat) | None: the card opens |
| Written by the server in their name (a routine's text, a task's start, a thread's title, "joined") | None, and no later word either |
| Where they are, shared from its card | Nothing: that point is for the agent alone, and no judge reads it |

What fills the composer (a skill picked with `/`, by its name alone; a first task) is theirs once they send it. A
message counts as it reads now ([0336](0336-edit-and-delete-a-message.md)), and a deleted one counts for nothing. An
order edited after they had said more, or edited or deleted once a post was freed by it, opens the card: what it says is
not what was judged. A later message that was edited is read once more alone, since its new words may be the last.

## Why not

- **A list of words that mean yes**: people order in any language, with typos, in two messages, about "the second one".
- **Trusting the agent's own reading of the request**: it is the one a page or a file can talk into it.
- **A session-long permission to post**: the next post is another one.
- **The outside mark on the run**: an agent reads a page or a file on the way to most posts, and that says nothing of
  who asked for this one. What matters is whose words did, and the judge sees only those.

## Consequences

- The apps say when a button sends words nobody typed (`untyped`). An app from before that sends them as typed.
- What a person says out loud in a call with the agent is no order and no hold here.
- A message to a colleague that sounds like a hold can open a card for nothing, and so can one about other work in any
  conversation the agent is in.
- After an Undo, the same prepared post asks even when the person then orders it again.
- A request for several posts, or several links, asks from the second on, and so does a carousel whose pictures are
  prepared one by one.
- "Update the menu and give me its public link" asks: they never saw what the link would show.
- With no Jev key, a public link's card stays. With no small model either, so does one card per post; the cards of the
  links a network fetched files from and the scheduling card still go away.
- A server the internet can't reach can't hand files to Instagram, and says so.
- A picture the agent downloaded with a command on its own computer and then uploaded reads as made by it.
- The post question's cases live in `packages/engine/eval/asked-to-post.ts`: any change to its words runs them again. They
  are made up, so they bound its mistakes and don't measure them in use.
- Other apps for posting, and a Composio server a workspace connected by its own address, ask as before.
