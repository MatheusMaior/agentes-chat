# 0333. An agent's own email address

- Status: Accepted
- Date: 2026-12-23
- Amends [0173](0173-approvals-level-per-agent.md) (a stranger's email asks even at "never") and
  [0251](0251-integration-apps.md) and [0252](0252-outside-runs-read-nothing-unasked.md) (a run an email starts, who
  counts as the team in it, and what it reads unasked)
- Code: schema `packages/db/src/schema/agent-mail.ts`; adapter `packages/adapters/src/agent-mail.ts`, with
  `agent-mail-fake.ts` for tests; engine `packages/engine/src/agent-mail/`

## Context

Agents can work in a person's mailbox (ADR 0038). They have none of their own, so an agent can't sign up for a
service, can't be put in copy, and nobody outside the workspace can write to it.

An address anyone can write to brings the whole risk of ADR 0252 at once: text a stranger wrote, an agent that reaches
into the workspace, and an answer that leaves by itself. An integration app is connected on purpose by an admin. An
address is on for every agent.

## Decision

1. **Every agent gets an address**: `<agent>@<workspace>.<domain>`, such as `ada@acme.agents.example.com`. The domain is
   verified once at the provider, which takes inboxes on it and one label under it, and a wildcard MX record brings
   their email in. The server gives addresses when its operator sets `AGENT_MAIL_API_KEY`, `AGENT_MAIL_API_URL`,
   `AGENT_MAIL_WEBHOOK_SECRET` and `AGENT_MAIL_DOMAIN`, all four or none. Without them there is no address, tool, job
   or screen of it. `AGENT_MAIL_ONLY_ORGS` starts with some workspaces.
   `AGENT_MAIL_NEW_ADDRESSES=off` stops giving them and touches nothing there is: taking a workspace off the list leaves
   whoever wrote to its agents with no answer. Meanwhile a copy of an agent, and one whose senders somebody sets, are
   stored as off and stay so once addresses are given again, until a person turns them on.
2. **It is a module with its own tables, not a mailbox of ADR 0038.** A mailbox belongs to a person or to the whole
   workspace, and an agent is granted actions in it. Everything that lists, shares, hands over or reads mailboxes
   assumes that owner. An agent's address has none, so as a mailbox it would show up for every member, or in every
   agent. The switch on the address is the only grant.
3. **MillionSend is the provider**, in its cloud or on the operator's own server, behind the `AgentMail` interface.
   One team holds an inbox per agent and the server holds its one full access key. That key reads the content of
   email MillionSend held back, and sending a draft with it counts there as a person's approval. So the adapter hands
   out no text, headers or files of an email whose verdict isn't clean or released, unless a person asked to see it or
   lets it out (item 20), and our own rules decide a send before any draft is sent.
4. **A name is given once.** `mail_names` keeps a hash of every address and workspace name ever given, without
   `org_id`, so it outlives the agent and the workspace. Mail meant for one that is gone never reaches the next to
   take its name. Renaming an agent or a workspace leaves the address as it is.
5. **A conversation by email is a hidden room**, as a routine has (ADR 0053). An email becomes a message there and
   starts a run. What the agent writes in the room is not sent: only its email tools send. The provider threads by
   headers anybody can quote, so its thread is not the conversation: only who takes part in one goes on with it, on an
   email that proves who wrote it, and only the first conversation of a thread takes in the others an email names. Who
   got a blind copy, and an email that proves nothing, get a conversation of their own.
6. **Two classes of sender.** The team: exactly one From, equal to a member's confirmed account email, on an email that
   passed authentication for that address and was written to the agent's, in a conversation nobody else ever took part
   in. A signed email can be sent on unchanged by whoever got it, hence its recipients count. Everybody else is an
   outsider, an outside collaborator (ADR 0191) too, and a conversation an outsider joined stays theirs. The workspace's
   own words in it never reach them: what its members and agents wrote, and what the agent answered them. So its members
   and agents have a run of their own there, which sees the whole conversation and has an outsider's limits, and each
   collaborator has one that sees what was said with them. A colleague agent alone makes no conversation an outsider's.
   Who takes part, and whether the member is still one, is read again each time a run acts, so a follow-up or a run at
   work changes class when somebody outside comes in. An agent's address on a domain without its records proves nothing:
   somebody else may have the name by now.
7. **An outsider's run looks first, and a person reads the answer.** By itself it reads its own conversation and its
   files, the web, and what every member of the workspace may read: wiki pages open to all, files shared with everyone or
   in a public channel, tasks for everyone, the team's memory, and the public channels the agent is in. Each of those
   tools leaves out the rest by itself or decides call by call (`everyMember`), told by the rows and never by the search
   index alone, so what was deleted and a file closed to the agent stay out too. Any narrower read, any other recipient
   and any other action posts a card, whatever the approvals level. Opening a web page asks as well in a run that reads
   what somebody here wrote, since an address can carry it out. At "never" too: "never ask" is what a person decided
   about their own requests, and a stranger's are not theirs. A webhook's or an integration app's run at "never" stays refused, as in ADR 0173.
   Once an outsider's run holds anything from inside, nothing leaves without a person who was shown all of it: its
   answer opens a card with the finished email, and a web page or a search asks too. Such a request can't be approved
   together with others, from an outside chat's page or through an AI app. An answer that used nothing from inside
   leaves by itself, except at "always". A run holds something from inside unless everything it was given is proven not
   to be: a tool added later counts as inside until it is put on the list. An email of the workspace's counts unless
   everybody outside who takes part in the conversation got it: what one of them told the agent to do could lead out
   what another was told, or what a member wrote to the agent alone. The workspace's are a member's or a colleague
   agent's, in a run for one of them also an outside collaborator's, and what the agent wrote after a yes or in a run
   that isn't proven to be an outsider's, in every conversation of the provider's thread, which is deleted as one.
   Whether the run read it is not asked, but for the workspace's own words in an outsider's run, which is never given
   them. So a conversation where everybody is on every email is answered by itself.
8. **Its prompt is built from a short list**: the rules, the workspace's name and description, the agent's role and
   instructions, where it is, the language of whoever gets its cards (never who they are), and the conversation. An
   agent with no role and no instructions is told so, or it takes its colleagues' jobs as its own. ADR 0252 keeps the team's memory in an integration app's prompt.
   Here a plain answer leaves with no card and anyone can ask, so whatever the prompt holds can be asked out of it. The
   agent's email settings tell people that its instructions and the workspace's description can show in an answer.
   What the agent wrote in the room is not in it, nor what its cards ask for, and no other run's computer session is
   taken up. It is told which earlier emails of the writer have no answer and whether that waits, was refused or ran
   out. That one bit for each email is accepted.
   What it doesn't know but someone here would (opening hours, a price), it asks a person: left to itself a model tells
   the outsider that it passed the question on, or to contact the team they just wrote to, and nobody here hears of it.
9. **A member's run reads freely.** What it sends or changes asks at "risky" and "always", and not at "never". The rest
   is as strict as an outsider's: a locked turn, none of the owner's own servers, no saved credential. A colleague's
   email often carries somebody else's words.
10. **Cards go to a person's direct conversation with the agent**, since nobody can open the room. The card of an email
    shows all of it and the email it answers, and waits 72 hours in an outsider's run.
11. **Email held back is never read by an agent.** Its sender, subject and reason are stored and shown. Its text is
    not stored, but for one a person here put in Spam (item 20).
12. **We only count on ids from the webhook.** It is signed, the job reads the email again, and a catch-up asks for
    what arrived lately: an endpoint that was turned off gets nothing sent again.
13. **A send happens once.** The email is a row before it leaves, its idempotency key comes from that row, and the
    same key goes with every attempt. A call the model makes again has an id of its own, so a run is refused an email
    it already sent, word for word. One cut off by a restart, or by its job failing, may word its answer again: it is
    told once what had left. A yes to an answer sends nothing when a later email of theirs got an answer since: any
    answer in a member's run, and in an outsider's one that may say something from inside, because a person approved it
    or another run than the one given that email sent it.
14. **Limits are ours**: emails and new recipients a day, runs outsiders start (outside collaborators too, each email on
    the day it arrived), answers in one conversation, and a pause
    of the workspace's sending, never of its receiving, when too large a share of its email bounces or is marked as
    spam. All the workspaces of a server share one team at the provider, and one of them must not stop the email of the
    others. An answer nobody asked for that bounces is not counted, or a stranger could stop a workspace's email with
    addresses made up for it: its domain gets no more answers instead.
15. **A workspace may bring its own domain, and DNS says whose it is.** Asking for one gives no right to it and keeps
    nobody out. It becomes the workspace's when its DNS has every record the provider asks for and its email goes to
    the provider and nowhere else, not even in a tie. Once a second workspace has ever asked for the same name, each
    one also has to publish a code only it was shown (`TXT _agentes.<domain>`): the other records are the same for all
    of them, and may be left over from one that gave up. The decision is one transaction, with the name locked. One
    that another workspace has is refused without saying whose it is, and a domain the provider has that no row of ours
    asked for is never taken over or deleted. On its own domain names are the workspace's, so `mail_names` doesn't
    count there: an agent made again gets its address back, once the old inbox is gone.
16. **An agent has one address it writes from and may have others that receive.** Moving to another domain makes a new
    inbox first and writes from it only then. Conversations go on from the address they began at. The switch and who may
    write hold for all of them. An email that reaches several of them is one email, and starts one run.

17. **An agent is told of its own email by the server, in the server's words.** Its address stands in the part of a prompt
    that each run reads anew and in the answer of `mail_own_search`, never in a tool's description or the text a session
    starts with: a Claude Code or Codex kept open goes on with those after the address has changed. An address whose
    domain broke is not to be given, nor one in a run that can't read its email, such as a mission's. What the checks of an
    email found (whether its sender is proven, and what the provider's screening saw in it) stands above the block that
    holds the email, since inside it an email could say the same of itself. The screening's codes become our words, and one
    we don't know says nothing. Its scores are not told: at 50 of 100 an email is set aside, and under that a number
    would not change what the agent should do. "Proven" is said of the address alone, as a sender's name may be written
    as another address, and an email whose To doesn't name the agent says so: a signed one can be sent on unchanged, a
    code or a link for someone else's account in it, and a signature may leave Cc out, so only a member's counts. A stranger's run is told to keep all of it to itself.
18. **An agent knows that email was set aside.** A search or a read says when, from which address and why, so the agent can
    tell the person who waits for a code. Never the sender's name, the subject or the text, nor whether they match what was
    searched. An address may match, and comes first, so others sent after it can't push it out of the list. A run somebody
    outside feeds (a stranger's email, a webhook, a connector's event) is told nothing of it: a webhook's or an event's
    learns, in the same words whether there is any or not, that it can't say nothing came.
19. **People see an agent's email as a mailbox: Inbox, Sent and Spam.** A conversation can be in several, and its line is of
    its newest email in the folder that is open. Read and unread are each person's own: one row per person and
    conversation says up to when they read it. An email is new to them when it was stored later, by the database's clock and
    under the lock that files email, so what came in between a look and its mark stays unread. Marking one read is one
    statement that locks nothing a run needs. Emails from before this, and from before a person joined, are read by them.
20. **A person decides what is Spam, both ways.** Moving a conversation there holds what came in it and later email from who
    wrote it, before any run. Only from a sender the email proved and who isn't of the workspace: a forged From would
    otherwise have somebody else's email held. What such an email says leaves the columns that hold email text and is kept
    in one of its own (`set_aside`), so no reader of emails can show it because it forgot to leave held ones out. Its message
    leaves the room its runs read and the search index, the room's summaries are emptied, and later runs there aren't shown
    what an earlier one found in a search or a summary. A kept computer session of that room isn't picked up again. What
    the agent itself wrote stays, in the room and elsewhere, also where it quotes the email, and so does a file it saved
    from it. A chat, or another conversation of the agent's, in which it opened the email keeps what it read there, its
    computer session too.
    The move decides which runs it ends, in its own transaction: every one at work on the conversation, begun or not,
    waiting for a person or woken by a follow-up, a colleague's it had asked, and one that is over with emails it never
    read. It marks them (`mail_set_aside` on the run, which nothing else writes), and what they had asked a person is off.
    A marked run ends at its next turn, whether or not the email is back by then, and until it does it sends nothing, asks
    nobody and takes in no other email. One woken while the email is in Spam is marked as it ends. An answer the provider
    hasn't taken yet waits with its email, and goes out as the one answer once that is back within a day.
    Which emails lost their work is written on them as their run is marked: those with no answer, those with one more that
    waited for a yes, and, when all were answered and the run was still at work, the last one. Back, either way, each goes
    to a run of its own, which is told what was sent before: nobody else would go on with it. What the ended runs had set
    to come back to is over then, and while nothing took their place it still comes.
    Undone, all the rest is as it was, but for a sender whom another conversation that a person moved holds too, which
    "Not spam" leaves held as well. "Not spam" lets one email out: from MillionSend's quarantine first, where that is what holds it,
    and only then is it taken in, with the limits of any other email of its sender's. One MillionSend has deleted by then is
    taken in from what we keep of it, if anything, and not answered. Only a person in the app reads a held email's text,
    asked for each time and on record in the audit log: no tool, prompt, search or notification of an agent's has it, nor a
    program connected over `/mcp`.
21. **Files of the Drive go on an email only by a person's yes**, unless the agent never asks. `file_ids` on
    `mail_own_send` and `mail_own_reply` takes up to 10, 10 MB in all, each read as the agent; a document goes in the
    format its id ends with (ADR 0200). No rule about who the email is for lets one go by itself, and in a stranger's run
    it always asks, on a card to read whole: whether the run holds something from inside is read from its words
    (`holdsInside`), which say nothing of what a file holds. So does an email with files that run sends from a connected
    mailbox, whose card then has all of its text. That run hears nothing of a file it may not have on its own address,
    not even why. The card names each file with its size, and its line there keeps the version it names: a yes sends that
    version under that name, and a document changed or renamed since is not sent. The email's row keeps the file ids,
    never the bytes, so one that waits for the provider reads them again and leaves with the same ones or not at all.
    A yes counts only from a place that names the files (`files` on the decision): an app older than them is refused
    with `approval.read_first`, and the watch sends the person to the phone.
22. **A file of an email that came in opens for a person in the app, and is never kept here.** Each press asks MillionSend for it
    again (10 MB at most) and hands it on as a download with no type, under its name without hidden characters. None of an
    email that is held opens, by us or by MillionSend, also when it is put in Spam while the file is on its way.
23. **In Sent, a conversation whose last sent email didn't arrive says so before anything else.** Its line has one mark. A
    request that waits for the reader is in the inbox too, and held email in Spam, while this is said nowhere else. A
    new email that never left has a conversation of its own there, which nobody can answer in.
24. **An email's run can ask a person for words, with `ask_user`.** A fact only somebody here has (an opening hour, a
    price) fits no yes or no, and an agent that can't ask for it tells the outsider that it passed the question on. A
    stranger's run is told to search first what every member may read, so nobody is asked what is written down. The
    question goes where the run's cards go (item 10), for that one person: a stranger's and a member's email alike, and
    a teammate the run asked in its own conversation with them, also when it works in a channel. The rest that speaks in
    a conversation stays refused.
    Its card, its notification and an outside chat carry the server's line with the email's sender and subject, as an
    approval's does. No address on it is a link and each of the agent's texts is one line, so none passes for the
    server's: the agent wrote them while it read a stranger's email. The card is marked `readOutside` (ADR 0117), so the
    person's other work in that conversation doesn't take it for a proposal of the agent's or learn from it.
    What the person answers is from inside the workspace. From the moment they do, `holdsInside` counts the question
    itself, so what an outsider's run sends waits on the card a person reads whole (item 7), and it sets no follow-up:
    a computer brain may still be in the turn it asked in. Asked again there, it hears that it was answered, never the
    words, as that step is marked as holding nothing. The answer changes nothing else: who is behind the run and what the
    run may do stay as they were. A question that ends with no words (24 hours, skipped, withdrawn) holds nothing, and
    the run is told to go on with what it knows.
    An email's run asks one thing at a time, so one that lists many rings a person once. With the outsiders' runs of a
    day (item 14) that is as many questions as there may be cards. A run that waits for an answer takes in no other
    email: the next one has a run of its own, as beside an approval.
    The check that holds a question for what the agent could find counts, in an outsider's run, only what the web has:
    each look inside asks a person too. One that asks for a password, a key or a code is refused, with no other way to
    ask for it.
    Moving the conversation to Spam or deleting the agent closes the question with the approvals. When whoever it waits
    for leaves the workspace it ends at once, as nobody else opens their conversation with the agent. Turning the
    agent's email off leaves it open, like an approval, and nothing is sent after it.
    It comes unasked, amid whatever that person and the agent talk about, so only the card's own Answer, a reply to the
    card or one of its options answers it, as with a job's question. What else they write there is a message as ever.
25. **The mailbox says at its top why somebody outside may get no answer, one line, what stops the most first**: work here
    is paused, the agent's AI plan answers only some people, or the agent itself does (its audience, ADR 0085). The last
    one is said while others than the team may write to it, names whom the agent answers, and leads whoever may change that
    to where it is set. It changes nothing by itself: a wider audience can take from the agent the mailboxes others gave it.
    How the agent is set asks for nothing, so a warning about bounces or complaints comes before that last one. The email
    settings say whom it answers beside who may write, so "Anyone" there promises no answer, and what somebody outside can
    expect only where the server's notice leaves it open: not with a plan that answers none of them, nor when the agent
    answers nobody. An app that doesn't know a notice shows none.
26. **An agent that answers only some people answers who it wrote to first.** Asked by one of them it writes to somebody
    outside, and would then leave the answer lying. So it answers there too: in a conversation whose first email is its
    own, whoever it wrote to in To or Cc of an email of its own there as somebody from outside, on an email that proves who
    wrote it and names the agent's address. That run is any outsider's: its limits, its cards and its share of the day. A
    cold email stays unanswered, and so does one in a conversation somebody outside began, also where a person had the agent
    answer it once. The provider's thread proves nothing here either (item 5): who only quotes it has a conversation of
    their own, which began with their email, and so does who got a blind copy. Whom a participant names in Cc takes part
    and is answered once the agent itself has written to them. In a thread of several agents each goes by its own emails.
    Of whoever has an account here, an outside collaborator too, and of a colleague agent the audience decides alone, copied
    in such a conversation or not. Whom it takes is answered beside somebody outside too, with a stranger's limits. An email the agent sends keeps which of its recipients were from outside as it left
    (`flags`), so a colleague copied there gains nothing by leaving the workspace, nor by the old address of an account whose
    email changed. One sent before this says nothing of it, and opens nothing.
    It holds while the agent answers the person it wrote that first email for: who asked, in the app or by email, a
    routine's creator, or, with nobody behind the run, who approved the email. When they have left or the audience was
    narrowed past them, or nobody can be named, nobody outside is answered. An answer would go on in the name of somebody
    the agent no longer works for, and a conversation someone else here wants to keep is begun again by them. It holds too
    only while the agent's AI plan answers people outside, as a run it refuses would answer nobody. All of it is asked for
    each email as it comes in, also for one that comes back from Spam. What was left unanswered before stays so.
27. **An email the agent's AI plan would refuse starts no run, and says it was the plan** (`plan`). The run would only fail,
    which reads as something broken, and take a place of the day. A colleague's email and a colleague agent's are the
    same. It is refused only where nothing else would think for it: not where another account of the agent's computer
    answers its writer, nor where an API key stands in for the right hand's plan. The right hand's run of an email thinks
    for the member who wrote it, as in the app: with an AI of their own if they chose one, and on a plan that answers only
    its owner for that owner alone. So another member's email in the same thread gets a run of its own there, never a
    place in the first one's. Somebody outside is nobody there. An app that doesn't know the reason says none.
28. **Who decides for the agent is told of email from outside that it leaves without an answer**, since whoever wrote
    hears nothing and the agent works as it was set. It is one line in the inbox for each agent (`mail_unanswered`), of
    whom a stranger's cards go to (item 10), if they may read its email: how many conversations with somebody outside
    wait because of whom the agent, or its plan, answers. It gives no reason, so it is still true once the agent answers
    everyone, and holds nothing the sender wrote, not even the subject. It opens the only conversation, or the agent's
    Email. Automatic email, what is in Spam, a sender nothing proves and somebody who may not write are never counted, nor
    are colleagues, who have the app.
    It is quiet: no push, no email, no sound, nothing raised on a screen as it comes or changes, and all that comes in
    within a minute is one look. It is read from the emails each time, never kept as a count of its own, and written in
    a transaction apart from the one that files them, so nothing that files or sends an email waits for it. It goes as
    that person reads the conversations, as an answer leaves, with Spam, with the agent's email and with the agent. Who
    decides, and who may read, changes in places that know nothing of it, so every open line is also looked at every
    five minutes. An administrator who reads the mailbox reads for themselves alone (item 19): the line stays until who
    decides did, or an answer left.
    It never comes back for the same email: a new line needs one that came in after all the last one counted, and one let
    out of Spam by itself, new again on the Email page, is counted no more. What was left unanswered before this isn't
    marked (`left_out` in `flags`), and is told to nobody.
    From the conversation, "Ask about this" starts the person's own run in their conversation with the agent, which a
    plan that answers only them serves. It names the address and the date, by which the agent finds the email, and its
    answer asks as any of a run that read a stranger's words.

## Consequences

- Migration 0526 adds `mail_names`, `agent_addresses`, `agent_mail_threads` and `agent_mail_items`, and
  `mail_slug` and `mail_new_agents` on `organization_settings`. An older server ignores them.
- An agent is made without waiting for the provider: its address is reserved with it, and a job makes the inbox. Agents
  there before get theirs from a sweep, a few a minute, workspaces at work first.
- The provider makes only so many inboxes an hour for the whole server, so the sweep takes one turn a minute however many
  processes run, and a workspace on hold has its new agents' names kept and their inboxes made once it is open.
- Deleting an agent deletes its email, its rooms and its inbox. What it sent in the last 7 days stays as rows with no
  words, names or recipients, so that deleting an agent doesn't clear the workspace's bounces.
- A server where the feature is turned off later still deletes the email it has in its time.
- Turning an address off keeps it and its inbox. Email that arrives meanwhile is not brought in later.
- Resetting a workspace deletes its agents, so its assistant gets a new address: the old name can't be told apart from
  one given again.
- An email somebody let out of MillionSend's quarantine there is taken in here by the next look at it, but for one a person
  here put in Spam. One with a virus is let out by nobody here.
- Letting out an email whose sender nothing proves files it for the agent to read, and starts no answer: it could go to
  somebody who never wrote.
- Migration 0530 adds `agent_mail_domains` and `agent_addresses.domain_id`. While an own domain's records are gone,
  emails from it wait and it goes on receiving. Removing it deletes its inboxes at the provider: their conversations
  stay readable on the agent's other address, and nobody can go on with them. After 30 days without its records the
  server removes it the same way: whoever has the name by then may be somebody else, whom the one here would keep out.
  Who configures the workspace is told when it breaks and when it is let go.
- In a conversation with two outsiders, an email to one of them makes later answers to the other ask when a person
  approved it, or when a chat, a member's email or a follow-up had the agent write it: those runs may read the
  workspace, and what they sent carries no mark of it. A plain answer to one leaves the other's as they were. One sent
  before a run's steps said whether they hold something from inside counts as if it did, until it is deleted.
- After looking inside, an outsider's run can't set a follow-up.
- A phone app from before this can refuse such a request but not approve it. Its "Approve all" leaves one waiting, and
  hides it over the message field as if it were decided: its card in the conversation and the inbox still show it. The
  watch offers no decision on one: it says to answer on the iPhone.
- Reads that ask nobody ship only after the version that holds the answers is the only one running: an older process
  would let the answer go.
- The agent's own memory is not every member's to read, so such a run finds only the team's. A summary, a call's
  transcript, the notebook and a skill still ask: each needs its own proof of who may read it.
- Migration 0533 adds to `agent_mail_items` who an email answers, whose account it is of, whether it is the workspace's
  own and where its sender wants answers.
- Migration 0536 adds `flags` to `agent_mail_items`: what the screening saw in an email. Emails from before it have none.
- Migration 0538 adds `agent_mail_reads` and `agent_mail_spam_senders`, `stored_at` and `set_aside` on `agent_mail_items`,
  `mail_set_aside` on `agent_runs`, and `name_servers` on `agent_mail_domains`: who hosts the DNS of a workspace's domain,
  so its records are shown the way that host takes them. Every app of the workspace hears that some email of an agent's changed, never whose.
- A request's title names every file its email carries (`approvalTitle`): on the phone's cards, in the email of what
  waits and on an outside chat; a push says as much of it as fits. The web lists them under the title instead. A phone
  app built before that can't approve an email with files, only refuse it.
- With one question open in a person's conversation with the agent, their next words there answer it, as with any
  question of the agent's. With questions of two emails open, plain words answer neither: a reply to a card, or the card
  itself, says which.
- A question stays with whoever decided for the agent when it was asked. Given another owner within its 24 hours, the
  agent still waits for that person, while an approval goes by who may decide now. What a stranger's run sends after the
  answer is such an approval.
- An app from before `mail_unanswered` shows the server's sentence in `latest.text`, the phone the agent's name too, and
  opens nothing.
- The mailbox's list has `waits` beside `asks`: an app from before questions opens a request by its id, so `asks` goes on
  counting approvals alone. Such an app still shows the clock on a conversation that waits for an answer.

## Alternatives considered

- **The first to ask for a domain gets it**: anyone could keep a company from its own name, or wait for its records to
  be there and be the one they verify.
- **More than one own domain per workspace**: every screen that shows an address would need a second choice.
- **A provider of ADR 0038's mailboxes**: item 2. Every place that reads mailboxes would need to leave these out, and
  one forgotten would show or share an agent's email.
- **One inbox for the whole domain, sorted here**: one leaked or misfiled email crosses workspaces, and the provider
  could not check a sender or hold an email for one agent alone.
- **A mark on the conversation once something from inside was read**: simpler to check, but every later plain answer in
  it would ask.
- **A notification for each email nobody answered**: a stranger could fill somebody's inbox by writing.
- **Asking who decides to approve each answer**: a card for every cold email, on an agent they set to answer only them.
- **A new conversation through the provider's plain send**: an inbox that may only reply refuses it, with no draft
  left behind. Creating a draft and sending it is the way that works, and it puts the decision in our rules.
