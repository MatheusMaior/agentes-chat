# 0333. An agent's own email address

- Status: Accepted
- Date: 2026-12-23
- Amends [0173](0173-approvals-level-per-agent.md) (a stranger's email asks even at "never") and
  [0251](0251-integration-apps.md) and [0252](0252-outside-runs-read-nothing-unasked.md) (a run an email starts, and
  who counts as the team in it)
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
2. **It is a module with its own tables, not a mailbox of ADR 0038.** A mailbox belongs to a person or to the whole
   workspace, and an agent is granted actions in it. Everything that lists, shares, hands over or reads mailboxes
   assumes that owner. An agent's address has none, so as a mailbox it would show up for every member, or in every
   agent. The switch on the address is the only grant.
3. **MillionSend is the provider**, in its cloud or on the operator's own server, behind the `AgentMail` interface.
   One team holds an inbox per agent and the server holds its one full access key. That key reads the content of
   email MillionSend held back, and sending a draft with it counts there as a person's approval. So the adapter hands
   out no text, headers or files of an email whose verdict isn't clean or released, and our own rules decide a send
   before any draft is sent.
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
7. **An outsider's run asks for everything but its own conversation**, whatever the approvals level. It reads the
   conversation and its files, searches the web, and answers whoever wrote. Opening a web page asks as well in a run
   that reads what somebody here wrote, since an address can carry it out. Any other read, any other recipient and
   any other action posts a card. A yes to a read lets what it finds into an answer nobody is asked about again, so the
   card of a read names who gets that answer. At "never" too: "never ask" is what a person decided about their own requests, and a
   stranger's are not theirs. A webhook's or an integration app's run at "never" stays refused, as in ADR 0173.
8. **Its prompt is built from a short list**: the rules, the workspace's name and description, the agent's role and
   instructions, where it is, the language of whoever gets its cards (never who they are), and the conversation. An
   agent with no role and no instructions is told so, or it takes its colleagues' jobs as its own. ADR 0252 keeps the team's memory in an integration app's prompt.
   Here the answer leaves with no card and anyone can ask, so whatever the prompt holds can be asked out of it. The
   agent's email settings tell people that its instructions and the workspace's description can show in an answer.
9. **A member's run reads freely.** What it sends or changes asks at "risky" and "always", and not at "never". The rest
   is as strict as an outsider's: a locked turn, none of the owner's own servers, no saved credential. A colleague's
   email often carries somebody else's words.
10. **Cards go to a person's direct conversation with the agent**, since nobody can open the room.
11. **Email held back is never read by an agent.** Its sender, subject and reason are stored and shown. Its text is
    not stored.
12. **We only count on ids from the webhook.** It is signed, the job reads the email again, and a catch-up asks for
    what arrived lately: an endpoint that was turned off gets nothing sent again.
13. **A send happens once.** The email is a row before it leaves, its idempotency key comes from that row, and the
    same key goes with every attempt. A call the model makes again has an id of its own, so a run is refused an email
    it already sent, word for word. One cut off by a restart, or by its job failing, may word its answer again: it is
    told once what had left. A yes to an answer that comes after a later email of theirs was answered sends nothing.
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
- An email MillionSend released from its quarantine, or one with a virus, follows its rules there: the operator of that
  MillionSend decides, and there is no button for it here.
- Migration 0530 adds `agent_mail_domains` and `agent_addresses.domain_id`. While an own domain's records are gone,
  emails from it wait and it goes on receiving. Removing it deletes its inboxes at the provider: their conversations
  stay readable on the agent's other address, and nobody can go on with them. After 30 days without its records the
  server removes it the same way: whoever has the name by then may be somebody else, whom the one here would keep out.
  Who configures the workspace is told when it breaks and when it is let go.
- Migration 0533 adds to `agent_mail_items` who an email answers, whose account it is of, whether it is the workspace's
  own and where its sender wants answers.
- Migration 0536 adds `flags` to `agent_mail_items`: what the screening saw in an email. Emails from before it have none.

## Alternatives considered

- **The first to ask for a domain gets it**: anyone could keep a company from its own name, or wait for its records to
  be there and be the one they verify.
- **More than one own domain per workspace**: every screen that shows an address would need a second choice.
- **A provider of ADR 0038's mailboxes**: item 2. Every place that reads mailboxes would need to leave these out, and
  one forgotten would show or share an agent's email.
- **One inbox for the whole domain, sorted here**: one leaked or misfiled email crosses workspaces, and the provider
  could not check a sender or hold an email for one agent alone.
- **A new conversation through the provider's plain send**: an inbox that may only reply refuses it, with no draft
  left behind. Creating a draft and sending it is the way that works, and it puts the decision in our rules.
