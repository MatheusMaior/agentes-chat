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
   starts a run. What the agent writes in the room is not sent: only its email tools send.
6. **Two classes of sender.** The team: exactly one From, equal to a member's confirmed account email, on an email that
   passed authentication for that address, in a conversation nobody else ever took part in. Everybody else is an
   outsider, and a conversation an outsider joined stays theirs.
7. **An outsider's run asks for everything but its own conversation**, whatever the approvals level. It reads the
   conversation and its files, searches the web, and answers whoever wrote. Any other read, any other recipient and
   any other action posts a card. At "never" too: "never ask" is what a person decided about their own requests, and a
   stranger's are not theirs. A webhook's or an integration app's run at "never" stays refused, as in ADR 0173.
8. **Its prompt is built from a short list**: the rules, the workspace's name and description, the agent's role and
   instructions, where it is, and the conversation. ADR 0252 keeps the team's memory in an integration app's prompt.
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
    same key goes with every attempt.
14. **Limits are ours**: emails and new recipients a day, runs strangers start, answers in one conversation, and a pause
    of the workspace's sending, never of its receiving, when too large a share of its email bounces or is marked as
    spam. All the workspaces of a server share one team at the provider, and one of them must not stop the email of the
    others.

## Consequences

- Migration 0526 adds `mail_names`, `agent_addresses`, `agent_mail_threads` and `agent_mail_items`, and
  `mail_slug` and `mail_new_agents` on `organization_settings`. An older server ignores them.
- Turning an address off keeps it and its inbox. Email that arrives meanwhile is not brought in later.
- Resetting a workspace deletes its agents, so its assistant gets a new address: the old name can't be told apart from
  one given again.
- An email MillionSend released from its quarantine, or one with a virus, follows its rules there: the operator of that
  MillionSend decides, and there is no button for it here.

## Alternatives considered

- **A provider of ADR 0038's mailboxes**: item 2. Every place that reads mailboxes would need to leave these out, and
  one forgotten would show or share an agent's email.
- **One inbox for the whole domain, sorted here**: one leaked or misfiled email crosses workspaces, and the provider
  could not check a sender or hold an email for one agent alone.
- **A new conversation through the provider's plain send**: an inbox that may only reply refuses it, with no draft
  left behind. Creating a draft and sending it is the way that works, and it puts the decision in our rules.
