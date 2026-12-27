# 0273. Requests read by what matters to decide, and nothing counts down on them

- Status: Accepted. Amended 2026-12-02: no card or list shows the values a request runs with (addendum). Amended
  2026-12-03: a request in a conversation is its message's card, with one time, and folds once decided (addendum).
  Amended 2026-12-13: in a conversation a request is one more of the agent's messages, one width, no sky or face
  (addendum). Amended 2026-12-14: one anatomy for every request, its decision side by side (addendum), and its second
  round: a request reads its title first and is the agent's bubble itself in Bubbles, its decision halves of the card,
  what a message is and the work behind it quiet on the name's line (addendum).
- Date: 2026-12-01
- Code: client `lib/approval-words.ts` (`approvalTitle`, `approvalDoing`, GitHub titles), `lib/approval-review.ts`
  (`approvalPlace`, `whereOnCard`, `approvalDetail`, `approvalChange`, `approvalWarning`), `lib/approval-kind.ts`
  (`approvalTraits`), `lib/agent-computer.ts`;
  web `components/RequestCard.tsx` (`heading`, `notice`, "See all"), `ApprovalAsk.tsx`, `ApprovalRead.tsx`,
  `RightHandApprovalsCard.tsx`, `ChatCards.tsx` (`SecretCard`), `request-card.css`, `over-pages.css` (cards as
  bubbles), `vault/VaultSave.tsx`, `ActionCard.tsx`, `browser/BrowserHandoffCard.tsx`, `pages/NotificationsPage.tsx`,
  `pages/ApprovalsPage.tsx`, `pages/ChannelPage.tsx` (`RequestHeadContext`); ui `components/Message.tsx` (`cardHead`);
  phone
  `features/chat/asks.tsx` (`AskCard`), `chat/cards.tsx`, `chat/SecretCard.tsx`, `approvals/ApprovalSheet.tsx`,
  `approvals/RequestScreens.tsx` (routes `approval-details/[id]`, `approval-text/[id]`), `activity/ActivityScreen.tsx`,
  `shared/WaitingCard.tsx`, `ai/OfferApprovals.tsx`, `task-manager/TaskScreen.tsx`; tests
  `apps/web/test/approval-cards.test.tsx`, `vault.test.tsx`, `agent-proposal.test.tsx`, `apps/mobile/test/features/approval-review-phone.test.ts`,
  `approval-card-fold.test.ts`, `packages/client/test/approval-review.test.ts`

## Context

An approval card led with who asked and the kind of request, and the action came as the tool's words with its
repository ("Alterar PR em agentes-chat/agentes-chat"). What the agent would write, the one thing worth reading before
deciding, was behind "Ver …". A "Goes to production" chip could be wrong: any value that contained "prod", the PR's own
text included, set it. Every request (approvals, secrets, a proposed agent, help in the agent's browser) carried a
fuse burning down to its expiry and "23 h to decide", amber on the phone, on the card, its screen and the inbox's rows:
pressure where the person only needs to read and decide. The secret request's card said the value was encrypted, where
it would travel, and offered Personal/Team, the agents that may use it and the username, on a card whose agent is the
one that asked.

## Decision

1. **An approval reads in the order it is decided**: what it does with its object as the title ("Update the
   description of PR #128", "Comment on issue #45", "Merge PR #42"), where it acts (the service's mark and the place,
   "Open in GitHub" for a PR), the agent's why in three lines at most, the one warning that is true (it goes to
   production, it leaves the company or goes to someone else, it can't be undone or only with a revert, it stays in
   drafts), the text it will write when it writes one, then Approve and Refuse. "Refuse" replaces "Not now" on the web.
2. **Production comes from the action or an environment value**, never from words in a text the request carries.
3. **The rest is a step away**: on the web "See all" opens the values in the card and the inbox reads the request on
   its own layout (`ApprovalRead`); on the phone "See the whole request" pushes the request's screen, and from it
   "Request details" (the values, the exact call, where it came from, who decides, until when) and the whole text are
   screens of their own.
4. **Decided, a card shrinks** to its title and who decided, and when.
5. **Nothing counts down on any request**: no fuse, no time left, no urgent color, on a card, a request's screen, the
   inbox, Home or Activity rows, the agent's computer banner or status. A row says when the request came; a request's
   details say until when it is valid ("Valid until 13:41"); one that ran out still reads as expired. The server's
   expiry doesn't change.
6. **A secret request's card says only what the person needs**: what is asked as the title, where only when it is a
   place the person knows (a site), the field, and one line "Save to the Vault for <agent>", checked by default: the
   agent that asked is the one that will use it. It is kept as the person's own, for that agent, with the username the
   agent gave; sharing it with the team or with other agents, or fixing the username, is done on the Vault. No note on
   encryption or on where the value travels.
7. **Activity and inbox rows say what the agent wants to do**: the agent's name, then "Wants to update …".

## Consequences

- A request is decided from its card without opening anything in the common case, and the card is shorter than before
  for every kind.
- A team copy of a secret can no longer be chosen on its card; it is one step on the Vault afterwards.
- The countdown's pieces are gone (`ExpiryFuse` in the design system, `ExpiryLine` and the time-left helpers); a later
  need for urgency has to come from the request itself, not from its clock.

## Addendum (2026-12-02): no card or list shows the values a request runs with

Where a request is listed with others (a card of several requests, the right hand's digest, a task's screen on the
phone), the line under its title says where it acts by the card's own rule (`whereOnCard`): a connector's place in
words that the title doesn't already say ("acme/loja"), else its service's name; an email, to whom and its subject.
One helper writes that line for the web and the phone (`approvalDetail`). It never lists the values the request runs
with, neither labeled ("Owner: acme · Repo: loja · Pull number: 131") nor as a call kept after its connection went
wrote them (`owner=acme`): only a request's details show them, whole. Two requests for one tool with different values
read alike on a card of several until one is opened; its details, a tap away, tell them apart.

## Addendum (2026-12-03): a request in a conversation is its message's card, with one time, and folds once decided

The approval card in a conversation reads the same on the phone and the web:

1. **No kind line.** "Asks for your approval" and its shield leave the card of one request and the card of several:
   the title says what is asked. Where it acts follows the title only for a connector, its mark at the text's size
   (no tile or plate) before the place, or the service's name when it has no mark; a mailbox's "from" line leaves the
   card (the request's details keep it).
2. **One time.** While a request waits, the card says when it was asked; once decided, only when it was decided
   ("Approved by you · 10:30", the clock alone on the day it was asked). An expired request is dated by its deadline,
   one approved ahead that never ran by when it was due (`approvalEndedAt`). A message that is only a request dates
   itself on its card, so its name line keeps no time of its own.
3. **Decided, it keeps what it did and folds away what asked.** The title, where it acts, what it changes (the email
   as it went, the text it wrote) and "See …" stay, so what was approved or refused can still be read on the card;
   the agent's why, the warning and the buttons leave. One result line in its state's color takes the buttons'
   place: green approved, red refused, quiet canceled or expired, with the reason under it and what can still be done
   about it. A request decided on a card of several folds to its title and that line (its own "See" is its words).
   A first version folded the card of one request to its title and the result line alone; a decided email then said
   only "Send an email to …", and what had been approved was nowhere to read.
4. **Who else decides is said where the buttons would be** ("Waiting for Rui"), not on the card's top line.
5. **No hairline over the decision.**
6. **In the bubbles look the card is its message's bubble**: the bubble's color, corners and width, the agent's name
   inside it (where the look shows names) with the asked time at the line's end, and no name line over it. A message
   that is only a request hides its row's head; one with words keeps them above the card.

Why the web drew the card outside the bubble: the bubbles look's card rules lived in the app's base layer
(`chat/looks.css`, `@layer base`), and a component's own sheet (`request-card.css`) is unlayered, so it won whatever
the selectors' weight, and the rules never applied to a request's card or an agent's reply card. They now live in
`over-pages.css`, the unlayered sheet for app rules that must win over a component's.

## Addendum (2026-12-13): in a conversation a request is one more of the agent's messages

An agent that asked for three things in a row left three different cards in the conversation. Each repeated the
agent's sky and face under a message that already said who it was, each was as wide as its own words (an approval
640, a question 511, a secret 355), its words started 16 from its edge where a bubble's start 14 from theirs, a
question's choices lay on wells darker than the card, and its 18 corners broke the turn's bubbles around it. In a
conversation a request now reads as one more of the agent's messages, on the web and the phone:

1. **No sky and no face in a conversation.** The message's row already says who asks. While the request waits for the
   viewer, its first line starts with the mark the bar over the composer and the divider show (`WaitMark`). Away from
   a conversation (the inbox, the phone's request sheet) the sky and the face still lead it, since nothing else there
   says whose it is. The web tells by `MessageLookContext`, the phone by `RowPartContext`.
2. **One width.** In a message every request is as wide as a card (`--msg-card-w`), or the column when that is
   narrower. In the bubbles look it is as wide as the widest bubble may be (`--bubble-w`), so an approval, a question
   and a secret in a row end on one edge, the agent's longest words' edge. On a narrow window they take the row with the
   bubbles. The rule that made an ask or an offer as wide as its words is gone. The phone's cards already took the
   row's width.
3. **The bubbles' rhythm.** In the bubbles look a request's words start where a bubble's do (`--bubble-x`), 12 above
   and under them, and its corners join the turn as a bubble's: 6 where it meets the words over it or the turn's
   messages before and after it, 18 at the turn's ends.
4. **A question's choices lie on the card's plate** (`--plate`, no shadow), in both themes.
5. **A suggested code session (ADR 0215 §11, §20) reads as a request**: its title and repository as the card's heading,
   the code mark before the repository at the text's size and no tile, "Open session" in the agent's tone and "Do it
   here" as its words.
6. **Who else decides shows again on a card with a heading.** A card that waited on someone else gave its footer to
   its buttons even when the viewer had none, so "Waiting for João" (§4 of the addendum of 2026-12-03) never showed.

This amends ADR 0277's consequence on the cards' shared look: the sky and the face lead a request away from a
conversation only.

Every card in a message now sits in one frame (`.ac-msgcard`, the kit's `--msg-card-*`): a request's face, edge and
width are the frame's, never the bubble's gray, and the card draws no sky of its own anywhere (the inbox's open item
keeps the one its page draws over it); away from a conversation the face still leads its first line. In the bubbles look its corners are the bubbles' tokens
(`--bubble-r`, joined `--bubble-r-joined`), and an approval in its own conversation opens on what it asks for, with no
first line.

Code: web `components/RequestCard.tsx`, `request-card.css`, `over-pages.css`, `chat/looks.css`,
`code/CodeSuggestionCard.tsx`; phone `features/chat/asks.tsx` (`AskCard`, `AskWell`'s `mark`),
`features/coding/SuggestionCard.tsx`; tests `apps/web/test/request-card.test.tsx`, `code-suggestion.test.tsx`.

## Addendum (2026-12-14): one anatomy for every request, its decision side by side

Seen in the catalog on the web: a merge's card said "Merge" at the size of its why, its main action was a capsule
("✓ Approve merge") that wrapped at 390, "Refuse" was bare words, and "Details" stood alone at the far end of a wide
empty strip. A code session's card had no step between its four lines and showed its code mark twice. The amber
"Waiting for you" chip, with the wait mark's square, said over the card what its buttons already said. An event an
agent proposed was another shape again: a one-line capsule with the square and two kinds of buttons. The chat's
prototype (its direction A) reads every request one way, on the web and the phone:

1. **A first line says what it is**: its kind's mark at 14 and its name as a noun (`ask.card`: "Pedido de aprovação",
   "Pergunta", "Sessão de código", "Proposta de evento"), faint and at a medium weight. This brings back the kind line
   that §1 of the addendum of 2026-12-03 took away, as the card's quietest line rather than a sentence of what it asks:
   the title still says that. An approval in its own conversation has it too.
2. **Nothing says it waits for the viewer**: its buttons ask. The wait mark leaves a request's first line in a
   conversation (§1 of the addendum of 2026-12-13), and no chip takes its place.
3. **Who else decides is a neutral chip at the first line's end** ("Esperando João"), on a card with no buttons. This
   replaces §4 of the addendum of 2026-12-03.
4. **Four steps of type.** What it is, faint. Its title at 16 on 22, weight 600, the card's strongest words. Where it
   acts and the agent's why, muted, the why at a message's size and two lines at most. "Detalhes" in ink at 13 with a
   muted chevron, under the why and over the decision, never at the decision's end. A code session's repository loses
   the code mark its first line already shows.
5. **The decision side by side**, 8 from the card's edges and 8 apart, as wide as each other, 40 tall with the card's
   18 corner less those 8. The main action comes last, on the right, in the agent's deep tone. The others are flat
   plates of the card's well (the kit's `well` variant, which `ButtonTint` gives a decision's other buttons). Every
   button is its words alone: an icon made "✓ Aprovar merge" wrap first. When a button's words don't fit on one line
   at half the width, each takes a row of its own, the main one on top, as a phone's alert stacks them. A question's
   choices, a secret's field and Skip stand on the same edges.
6. **An agent's event proposal is a request** (kind `event`): the event's title, when it is and who goes under it,
   the agent's note, then "Outro horário" beside "Confirmar e convidar". Decided, one line says how it ended, as
   before.
7. **In the bubbles look the request is a card inside the agent's bubble**, as a chat app holds a poll or a link. The
   agent's words (its why) are on the bubble's gray as any bubble's, and under them, on the page's color, the card
   holds the first line, the title, "Detalhes" and the decision, 4 from the bubble's sides and foot, its corners the
   bubble's less those 4. What were the card's wells (a second choice, a field, the details) take the bubble's gray.
   The bubble is named over it as any message is, so the card's first line has no name. It squares off the corner it
   shares with the words over it, the card's corner following, and its foot stays round: the decision ends the turn.
   In that look this replaces §3 of the addendum of 2026-12-13, where the request's words started on `--bubble-x`
   inside a card cut to the bubble's corners.
8. **The agent's work comes before its words.** Where a workspace shows the agents' work (`showActivity`, off for a
   new account), "O que ela fez" sat between an agent's words and the request after them, breaking the reading. It
   now comes first, as the work that led to the words, the same place live, kept and saved, its words on the edge of
   the message's words. The compact look keeps the words on the name's line, so there it follows them and their
   cards.

Code: ui `components/Button.tsx` (`ButtonTint`, the `well` variant), `components/Message.tsx`,
`styles/components.css` (`.ac-btn--tint`, `.ac-btn--well`, a message's closed `.ac-tools`); web
`components/RequestCard.tsx` (`KIND_ICON`, `ASKS`, the first line, `rq--bubble` and `RequestAloneContext`),
`request-card.css`, `over-pages.css`, `pages/ChannelPage.tsx` (`workFirst`), `ApprovalAsk.tsx`,
`code/CodeSuggestionCard.tsx`, `calendar/ProposalCard.tsx`; words `ask.card`; tests
`apps/web/test/chat-looks.test.tsx`, `chat-cards.test.tsx`, `approve-always.test.tsx`, `cards-worst-cases.test.tsx`,
`action-card.test.tsx`, `secret-card.test.tsx`, `packages/ui/test/components.test.tsx`.

## Addendum (2026-12-14, the second round): title first, halves of the card, the name's line says the rest

The first round, seen on phones next to iMessage and WhatsApp, still read as a card inside a bubble: a mark at the
first line's start that stood off the words' edge, a kind line over the title, a capsule in the agent's tone beside a
plate of the well, a head of its own over a routine's words, and "Ver tudo" before a voice message's words. The second
round, prototyped and approved, reads every request and every message one way, on the web and the phone:

1. **The title comes first, with no mark.** A request's first words are its title, in the words' size on a line two
   points tighter (16 on 21 at the default), its one strong type; what it is (`ask.card`) follows it quietly only where
   it adds something, and no kind's mark stands before it at any width, so every line of the card starts on one edge.
   This replaces §1 of the first round.
2. **In Bubbles a request is the agent's bubble itself**, its name over it and its face at its foot as any bubble's,
   never a card inside one. In the looks without bubbles it is a white card with the kit's ring. This replaces §7 of
   the first round.
3. **The decision is halves of the card.** The main action is the kit's ink, never the agent's tone, and every other
   choice is a key of the card's well; another answer is the choices' last line; a choice card closes from the × at
   its title; versions that disagree are keys of one weight, "the rule for every agent" the main action. On the web
   the buttons are the kit's small (32), on a phone 40. This replaces the tone of §5 of the first round.
4. **What a message is says itself on its name's line, quiet.** A done reply's work is one line there ("O que ela fez
   ›", or a lone call's own line, "Criou uma tarefa"), faint and regular: right after the name in Bubbles, after the
   time in the other looks, on a line of its own where a row has no name's line, after the words and their cards in
   Compact. Opened, its lines are a card under that line, before the words. A routine a message answers is "Resumo das
   9h · Ver relatório" there and a reminder "Lembrete · Para você", in place of a head over the words; every note on
   that line (an app, who asked, a fast reply) loses its plate for the same faint, regular words on the name's
   baseline. This replaces §8 of the first round.
5. **Compact keeps the name on its words**, the receipt at their end, 8 after them, on the capitals' middle.
6. **Decided, a request stays its card.** Its title, the agent's why and "Details" stay, and how it ended takes the
   buttons' place in one quiet line ("Aprovado por você · 16:25"). The result, reason and remaining actions
   start at the same edge as the title. A leading check or cross would indent those lines, so only cards outside
   the conversation keep that icon. This also applies to each request in a group. In Bubbles the request
   stays in the agent's bubble. A decided request no longer folds to one line in the stream. What "Details" opens says an
   agent's own request (`request_approval`, ADR 0126) by its words alone, never as a tool's values, and the why once
   when the line under the title already shows it whole. The decision stands 8 under what "Details" opened, as from
   the card's sides.

Code: client `lib/work.ts` (`savedOneLine`, `quietWork`); ui `components/ToolBlock.tsx` (`quiet`, the work's line),
`components/Message.tsx` (`WorkPlace`), `styles/components.css`; web `components/RequestCard.tsx`, `request-card.css`,
`ChatNotices.tsx` (`RoutineVia`, `ReminderVia`), `pages/ChannelPage.tsx`, `ChangeLine.tsx`; phone
`apps/mobile/src/ui/Decision.tsx`, `features/chat/asks.tsx` (`AskCard`), `cards.tsx`, `RuleChoiceCard.tsx`,
`ToolCalls.tsx` (`WorkViaLine`, `savedWorkVia`, `keptWorkVia`), `MessageRow.tsx` (`RoutineNote`, `ReminderNote`),
`logic.ts` (`workPlaceOf`, `askTitleOf`); the decided card web `components/ApprovalAsk.tsx` (`ApprovalDecided`),
`pages/ApprovalsPage.tsx` (`ExactAction`), phone `features/chat/cards.tsx` (`ApprovalAsk`), client
`lib/approval-words.ts` (`ownRequestWords`); tests `apps/mobile/test/features/chat-cards.test.ts`,
`routine-head.test.ts`, `rows-come-back.test.ts`, `approval-card-fold.test.ts`, `apps/web/test/chat-looks.test.tsx`,
`channel.test.tsx`.

## Addendum (2026-12-14) on long names in the conversation

A request can name several people. Sharing the first line with them could leave room for only a few letters of
the title, especially beside the Details button with the keyboard up. In a conversation, on both clients, the
title now shares its line only with the controls that open or close the request. If someone else decides, a
quiet line under the explanation gives their names in full. The buttons already tell the person when they can
decide. The outcome stays in that same bubble. This replaces the previous placement of the waiting chip in chat.

On the phone the jump bars use the same neutral text. The card and the bar read the same approval from the
workspace list. When a request leaves that list, the phone and web keep the visible card in place while fetching
the request and the other requests on its message. The temporary copy belongs to that workspace and request
and is discarded when the read finishes, including on failure. A group observes its next deadline and updates
as each request expires. An explanation can use three lines when Details has the rest. Without Details the
whole explanation stays visible.

## Addendum (2026-12-15): plain words, the risk on the card, details that close again

1. **A command says what it does, not how.** `run_code` reads "Run a command" ("Ada wants to run a command"), and
   `run_skill_script` "Use the X skill". Its risk line says "Can change files on the computer it works on": the
   request doesn't say whether that computer is the agent's own or a person's paired one, so the words never claim whose.
2. **The one warning is on the card's face**, under the agent's why, on the web and the phone (it was only in the
   details and on the phone's sheet). A request with nothing to warn of still says nothing: a read gets no line, its
   details keep "Only reads".
3. **"See details" closes again.** In a web conversation the chevron stays beside the title. It turns and its
   accessible label changes to "Hide details" while open. A grouped request or inbox view changes the visible
   label too. The full reason expands where the summary was, and the values omit it (`approvalSaidKeys`).
   On the phone the chevron opens the request sheet. A decision replaces the buttons and clears the warning.
4. **A command is one block of code** under "Command in bash", never "Language" and "Code" rows in body text; the
   tool's id stays in the technical details. The app's own tools draw no "agentes.chat tool" line over their values.
5. **Inbox and Activity rows** carry the agent's why under what it wants; the server's title only stands in for one
   that gave no why.
6. **"I didn't repeat" lines** (ADR 0064) start where the message's words start, and one where the agent only found
   its own earlier action is not shown to people.

Code: `packages/client/src/lib/approval-review.ts` (`approvalWarning`, `approvalCommand`, `approvalSaidKeys`),
`team-checks.ts`; web `ApprovalAsk.tsx`, `ApprovalRead.tsx`, `RequestCard.tsx`, `pages/ApprovalsPage.tsx`
(`ExactAction`); phone `chat/cards.tsx`, `approvals/RequestScreens.tsx`, `activity/ActivityScreen.tsx`.

## Addendum (2026-12-15, second): the warning back in the details, the ⋯ beside the decision, what led to it

1. **No warning on the card's face.** Item 2 of the addendum above is reversed: a risk line on every card made it
   busier without helping the decision. The one warning is said first in the details, on the web card, the inbox read
   and the phone's sheet. Production and what leaves the company still say so on the approve button's tip.
2. **"Approve always" and "Change when it asks" are in a ⋯ after Approve and Refuse**, on a card of one, on each
   request of a card of several and in the inbox read alike: never quiet buttons at the foot of the details.
3. **What led to it.** `GET /approvals/:id` carries `trigger`: the message the request's run answers (its start,
   who wrote it, when, where), only for whoever reads that conversation. The details quote it ("In reply to Ana ·
   today 10:32") with "Open in conversation" at that message; the inbox read shows it on its face, the phone's sheet
   as a row that opens it. A list or a page of messages never reads it, so the client asks for it on its own.

Code: `packages/engine/src/approvals.ts` (`approvalTrigger`), `useApprovalTrigger` in `packages/client`, web
`ApprovalAsk.tsx` (`ApprovalTriggerQuote`), `ApprovalRead.tsx`, `ApprovalItem.tsx` (`ApprovalMore`), phone
`approvals/ApprovalSheet.tsx`, `chat/cards.tsx`.

## Addendum (2026-12-16): the ⋯ on every card, and "Approve always" faint with why

The ⋯ of the addendum above showed only where "Approve always" was offered or the person could change when the agent
asks: a member who could decide a request often saw no ⋯ at all, a card of several had none at its foot, the phone had
none on any card, and where the server refuses approving for good (a person deciding as someone's cover, a request
that names who decides, an agent handed to someone else since it asked) the choice showed anyway and failed once
picked. Prototyped and approved:

1. **Every card a person can decide has its ⋯**, after its buttons: the card of one, a card of several's foot after
   "Approve all" and "Refuse all", the one left to decide on it, the inbox read, on the web and the phone. On the phone
   it is a key of the card before Refuse, in the other choice's half (`DecisionMore`, `DecisionRow`'s `more`), so the
   halves stay halves.
2. **On a card of several, one "Approve always: <request>" per kind** offered there. It approves that kind's requests
   on the card and the agent's next ones, and says how many under its name ("Approves these 2 and the next ones, with
   any values"). The card's other kinds keep waiting. Each request's own ⋯ in its details stays as it is.
3. **Off for this person, it shows faint with why, never hidden**, in one line under its name: the agent always asks,
   a mailbox's action, a run a webhook or an integrated app fed, a request the agent made on purpose, this time only,
   deciding while covering someone, a request that names who decides, an agent that changed hands since it asked.
4. **The server says why, per reader.** When the Tool Gateway asks without offering a kind it stores its reason on the
   request (`approvals.approve_always_off`: `level`, `mail`, `outside`, `asked`, `once`, from `alwaysOffAt`). Each
   reader's view adds what `decideApproval` would refuse them (`cover`, `named`, `owner`) and `level` when the agent
   now always asks (`alwaysOffOf`), in `GET /approvals` and in the reader's own `approval.*` event. A channel's event
   says nothing of its reader, so the apps keep their own reason until their own event or read replaces it.
5. **A change of when the agent asks moves its waiting cards at once.** Set to "Always ask" (from the card's own ⋯,
   the agent's page or the workspace's level), its waiting cards show "Approve always" faint with `level` before they
   are read again, and offer it again on Undo (`alwaysOffAtLevel`); a change of level or owner reads them again, in
   every other tab and for everyone else too (`agents.changed`). A card read before the change still sends it:
   `decideApproval` keeps no rule for an agent that always asks now, a 409 `approval.always_unavailable` like the
   others, the decision goes back, and the card reads why. A rule kept then would cover nothing while the agent asks
   for everything, and the toast would say it no longer asks.

Code: `packages/engine/src/tools/gateway.ts` (`alwaysOffAt`), `approval-rules.ts` (`APPROVE_ALWAYS_OFF`), `approvals.ts`
(`alwaysOffOf`, `askedOf`), `local-mcp.ts`; client `lib/approval-kind.ts` (`approveAlwaysOffered`, `alwaysOffAtLevel`),
`lib/approval-words.ts` (`approveAlwaysOffWhy`, `approveAlwaysSeveralHint`), `lib/approval-card.ts`
(`approveAlwaysKinds`), `api/queries.ts` (`keepOwnRights`, `showLevels`); web `ApprovalItem.tsx` (`ApprovalMore`,
`ApprovalGroupMore`), `ApprovalAsk.tsx`; phone `ui/DecisionMore.tsx`, `ui/Decision.tsx`,
`features/approvals/ApprovalDecision.tsx`, `logic.ts` (`approveAlwaysEntry`, `approveAlwaysGroupEntries`),
`ApprovalSheet.tsx`, `chat/cards.tsx`, `shared/parts.tsx` (an off action row's reason stays readable); tests
`packages/engine/test/approve-always.test.ts`, `approval-covers.test.ts`, `apps/server/test/approve-always.test.ts`,
`packages/client/test/when-asks-save.test.ts`, `apps/web/test/approve-always.test.tsx`,
`apps/mobile/test/features/approvals-missions.test.ts`.

## Addendum (2026-12-16, second): an event that invites nobody only confirms

An agent proposed an event for the person alone and its card still said "Confirmar e convidar", with a "·" and nothing
after the time. The main button of §6 of the addendum of 2026-12-14 says "Confirmar e convidar" only when the proposal
names someone besides who confirms it, who makes the event and is never invited to it; otherwise it says "Confirmar",
and once confirmed the card and the toast say "Evento criado." with no invitations. Under the title, a proposal that
names nobody shows its time alone. The same on the web, the phone and an outside chat's buttons.

Code: `packages/client/src/lib/calendar.ts` (`proposalDetail`, `proposalConfirmText`, `proposalConfirmedText`), web
`components/calendar/ProposalCard.tsx`, `pages/CalendarPage.tsx`, phone `features/ai/OfferCard.tsx`,
`features/calendar/CalendarScreen.tsx`, `packages/engine/src/surfaces/questions.ts`; tests
`packages/client/test/calendar-lib.test.ts`, `apps/web/test/action-card.test.tsx`,
`packages/engine/test/surfaces-questions.test.ts`.

## Addendum (2026-12-18): on the phone the dock is a sheet as wide as the screen

Seven approvals waited over a phone's composer, in dark: the tray was darker than the page (dark's `sunken` tone), so
it read as a hole and not as a request, its decision scrolled away with the list, and narrower than the field, the card
was cramped. On the phone the requests over the message field now read:

1. **Wider than the field.** The dock runs from the screen's sides (the fold's, ADR 0212) and on down behind the field
   to the box's foot (`AskDock`'s `foot`, measured in `ChatDock`): a sheet the field stands in, its top corners the
   field's, no corner of it showing beside the field. The web's dock keeps the composer's width.
2. **Its fill.** In light a step under the field's (`sunken`), in dark the field's own (`raised`, `dockFill`). Its other
   choices a step over it, with a ring.
3. **What stays in sight.** Its first line and its decision stay, and only the words between them scroll, as the web's
   foot sticks. The first line is one line: the face, the words wrapping beside it, never under it, and the fold at its
   end. A stack's steps keep their bar over it.

Code: phone `features/chat/AskDock.tsx`, `ask-dock-parts.tsx` (`dockFill`), `asks.tsx` (`AskCard` in the dock),
`screen/ChatDock.tsx`.

## Addendum 2026-12-19 — read the reason before deciding

A pending approval shows the agent's full explanation under the action on the web and the phone, including above
the composer. On a shared card each pending action carries its own explanation before the group decision. Opening
details shows the exact action without repeating the explanation. The routine digest groups requests only when
the agent, title and explanation match. Its existing control still reveals any further rows.

An access request (`request_permission`) gives the agent a permission until it is revoked. The card and review
say so independently of the agent's explanation of the first use. A connector grant covers all its tools under the
existing approval rules. The hint for a one-time action does not apply.

In a conversation the compact line pointing to the request above the composer keeps the action and its link
together when they fit. When a live approval arrives before its message, the message takes over the same request.
A slot belongs to that particular registration so a late detach cannot clear its replacement.

## Addendum (2026-12-22): on the phone, one shape for a request and one card over the field

On phones the card's decision had grown to three buttons in two rows of different widths (the main one on top, then
the ⋯ and the other one), all small for the only thing the card asks. The requests over the message field were a dark
sheet from side to side, with a bar of its own, that covered the conversation and could not be put away with a finger.
Prototyped beside ChatGPT, Claude, Slack and the system's own alerts, filmed and approved, the phone reads:

1. **Two buttons, always side by side.** The other choice, a key of the card, then the main action at the end, in ink:
   44 tall with round ends, 8 from the card's edges and 8 apart. They are even halves while their words are short
   (`evenHalves`: 13 letters, a Chinese, Japanese or Korean one counting as two). With longer words ("Segure para
   aprovar") each is as wide as its words and the two share what is left. Each takes a line of its own only when both
   don't fit one row at all (the largest text on a narrow phone). This replaces the sizes of §3 of the second round of
   2026-12-14.
2. **The card rounds with its buttons.** Its corner is theirs and the 8 between them (22 + 8 = 30, `REQUEST_RADIUS`),
   its words 20 from its sides and 16 from its top (in Bubbles 14 and 12, the edge its bubbles' words share), and in a
   run of bubbles the corner that joins its neighbour stays tight. A request's two buttons are the one place in the app
   where a button is a capsule, since they are the conversation's one decision. Every other control keeps a corner of
   30% of its height.
3. **The ⋯ is at the end of the title's line**, on every card the person can decide, with the same entries, faint ones
   included ("Aprovar sempre"), and the request's details last. This replaces its place in §1 of the addendum of
   2026-12-16, which between two buttons made three. A touch on the card's words opens the details, so the chevron
   that said so leaves where there is a ⋯.
4. **The button says how it went.** The one pressed grows across the row and says it ("✓ Aprovado", "× Recusado") for
   0.8 s, then the card's own line ("Aprovado por você · 16:25") takes its place with no change of height. No toast
   repeats it, except for "Aprovar sempre", whose rule stays, and a failure. The touch is felt at the press, not when
   the server answers. A decision that has to be held shakes its button once when the finger lifts too soon. The
   result's check or cross is back before its line in the conversation too, on the words' edge, only the check in
   color: this amends §6 of the second round of 2026-12-14.
5. **Over the field a request is one floating card**, as wide as the field opens to, in the field's own material, 8
   above it. It replaces the sheet of the addendum of 2026-12-18: no tray, no bar over a stack. In a room of several
   agents the asking agent's face stands on its title's line. With more waiting, "1 de 2" is at that line's end and the
   edge of the next card shows behind it, which comes forward once the first is answered. The answered one stays 0.9 s
   to say how it went (`DOCK_STAYS`).
6. **It can be put away.** Pulled down by its grabber (or by its words while nothing scrolls under the finger) it folds
   to a round pill over the field with the agents' faces and the count, and a touch opens it again. Its words scroll
   between the grabber and the decision, which stays in sight, up to 45% of what the keyboard leaves of the screen.
7. **It follows the look of the conversation**: on a page the title is 17 on 23 and the quiet lines 15 on 21, in Bubbles
   16 on 21 and 15 on 20, growing with the size the person picked.
8. **Only the title's line gives up room.** What ends it (the ⋯, "1 de 2") stands on that line alone, and the lines under
   it, where it acts and why, run the card's whole width.
9. **A question reads the same way.** Its why stands right under it, as a request's does. Its choices are the answer, so
   its last line holds what isn't one, both in quiet words: "Outra resposta" where the choices' words start and "Pular"
   at the end. With no choices "Responder" is the main action and "Pular" the key beside it.
10. **What a docked request leaves in the conversation is one quiet line**, what kind it is and what it asks with an
    arrow down to it. Its icon, its two weights and its "Visualizar" made it louder than the message it is in.

Web: the card there keeps the kit's small buttons with the ⋯ after them, and the dock over its composer. A pointer
needs neither the size nor the gesture, and a small "Pular" is already quiet there.

Code: phone `src/ui/button-sizes.ts` (`ask`, `evenHalves`), `ui/Decision.tsx` (`DecisionRow`, `useDecisionMade`),
`ui/decision-context.ts`, `ui/HoldButton.tsx`, `ui/rhythm.ts` (`REQUEST_EDGES`), `features/shared/bubble-part.ts`
(`REQUEST_RADIUS`, `requestCorners`), `features/chat/asks.tsx` (`AskCard`), `cards.tsx` (`WaitingGroup`,
`DecidedGroup`), `AskDock.tsx`, `dock-motion.ts`, `ask-store.ts` (`DOCK_STAYS`), `features/approvals/ApprovalDecision.tsx`
(`decisionMenu`), `parts.tsx` (`decisionHaptic`); tests `test/rhythm.test.ts`, `test/features/asks.test.ts`,
`dock-motion.test.ts`, `approval-card-fold.test.ts`, `chat-bubble-cards.test.ts`, `chat-cards.test.ts`.

## Addendum 2026-12-23: one width and one row of actions for every card in a conversation

1. **One width.** A card in a message is at most `--msgcard-w` (tokens.css) wide, whatever it holds: requests,
   proposals, packages, GitHub events, background work, missions. The dock over the composer kept that width until the
   addendum of 2026-12-25. Content an agent made (a file, a chart, a table) keeps its own, `--msg-card-w`.
2. **One row of actions.** `RequestFoot` holds the main action, one other, the rest behind the card's ⋯ and, last and
   quiet, what puts the card away. The main one ends the row. The phone's cards say the same actions in the same order.
3. **Two words for no.** "Refuse" answers a request for permission, "Not now" puts an offer away. "Skip" stays for a
   question.
4. **The name's line** reads the name, the time and then the tags, so the time keeps its place whatever tags a message
   has.

Code: `packages/ui` `styles/tokens.css`, `styles/components.css` (`.ac-msgcard`), `components/Message.tsx`; web
`components/RequestCard.tsx` (`RequestFoot`), `request-card.css`, `request-dock.css`; phone `features/chat/asks.tsx`.

## Addendum 2026-12-25: the web's dock follows the field, not a message's card

The dock had taken the message cards' 440 (addendum of 2026-12-23, item 1). Under a wider composer it hung from the
field's start, a box of its own with an empty half beside it.

1. **Its width is the field's, less `--composer-side` on each side**, at every window size. A card in a message keeps
   `--msgcard-w`.
2. **What stands for a request elsewhere (its stub, the bar over the composer) reads without Markdown's marks**, on the
   web and the phone, when it says the agent's own words.

Code: web `components/request-dock.css`, `components/RequestCard.tsx`; phone `features/chat/asks.tsx`.
