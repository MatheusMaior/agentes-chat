# 0172. Esperando você: one place for what waits on a person

- Status: Accepted
- Date: 2026-11-11
- Extends: the inbox (`packages/engine/src/notifications.ts`), an agent's open requests (`open-requests.ts`)

## Context

Several things stop until a person acts: an agent's question (`ask_user`), an approval, a secret, help on an agent's
screen, a proposal, a device asking to join. Each has its own card in its conversation, and people met them one by
one. Agents could not see each other's open requests, so one would ask something new while another's question to the
same person still waited, and the conversation filled with questions.

Each of these flows already writes a row in the person's inbox with `waiting: true` and resolves it when the wait
ends (answered, decided, given, expired, withdrawn). The inbox counts those rows, lists them first, pushes its counts
to the person's topic, and drops an approval the person may no longer decide.

## Decision

### 1. The inbox is the record

"Esperando você" is a view of the inbox's waiting rows, never a second list. `listWaiting` (`waiting.ts`) reads them
oldest first, at most 100, by the inbox's own rule (not done, not snoozed, an approval only while the person may
decide it), and leaves out what was asked in a conversation the person can no longer read. Two statements whatever
the number of items. `GET /api/app/organizations/{orgId}/waiting` returns them (`channelId` for one conversation).

A new kind of wait joins the list by writing its inbox row with `waiting: true`, as every existing one does. Nothing
else has to know about it.

### 2. No new realtime event

The list changes exactly when the inbox does, so the apps refetch it on the events the inbox already sends to the
person's topic: `notification.upserted` of a waiting row and `notification.removed`. The count is the `waiting` of
`notification.counts`.

### 3. Agents read what already waits on the person

On a turn where an agent could ask (the turns that read its own open requests) and a person wrote the message, its
prompt gets "# Already waiting on this person": what other agents asked that person and nobody answered, one
statement. Only what was asked in the same conversation is quoted. The rest is a count, because the people in this
conversation may not read where it was asked. With nothing waiting the block is absent. The agent's own requests
stay under "# Your open requests".

### 4. Where people see it

- Web: a sidebar tool, "Esperando você", in the list while its count is above zero (`auto`, like Aprovações), with a
  neutral count. It opens `/org/{orgId}/waiting`, the inbox page showing only what waits, each item as the card its
  conversation draws, answered in place.
- In a conversation: the line above the composer already says a request whose card is loaded and out of view. It now
  also counts what waits on the person there with no card loaded (older messages, a thread), and "Ver" goes to the
  oldest.
- Phone: Atividade's Esperando filter and its tab count, and the strip on Conversas, already read the same rows. The
  conversation's line gets the same count.

### 5. Aprovações stays

Aprovações keeps what only it has: history, rules, approving for someone else, proposals. An approval the person may
decide shows in "Esperando você" as its own card and is decided there or in Aprovações. Both counts can show at once.

## Consequences

- A person who snoozes or marks a waiting row done takes it out of the list and the count. The wait itself goes on
  until answered or expired.
- A question asked of "anyone here" waits on the person behind the run, as its inbox row does, not on every member.
- One more statement before the model call on turns with tools (`budget-queries.test.ts`).

## Addendum (2026-12-15): the line says what waits, and "See" opens it where it is

"1 waiting on you here" said nothing of what waited, and its "See" opened an approval on the Approvals page, away from
the work it belongs to.

- **Who asks what.** For an agent's approval, question, secret or browser request whose card isn't on screen, the line
  above the composer says it as for a card out of view ("Sol is waiting for your approval · Post the Reel", `+N` with
  more), from the waiting item (`waitingBarOf`, `@agenteschat/client/lib/waiting`). Anything else is still counted.
  A loaded card scrolled out of view keeps its line as it was, who asks and never what: the card says it, and "See"
  brings it back.
- **"See" opens the request.** In one of this conversation's threads the web opens that thread beside it at the card;
  anywhere else, and on the phone, a request whose card is a message opens at that message, in its thread or its
  conversation (`waitingOpen`), never on its kind's own page.

## Addendum (2026-12-18). Finding an agent's request from another conversation

An agent can keep working while a step waits for approval inside a thread. The request appears above the composer
in the agent's DM, channels the agent belongs to and other threads the agent takes part in.

- A loaded card keeps its own place. Other requests in this conversation come first, then requests from its agents.
  The reader can step through the cards. Several actions on one card share one place.
- Requests outside the loaded messages use the existing approval card over the composer. This works for requests
  made in a thread, a channel or a DM. The preference for keeping local requests in their messages still applies.
  When local cards are docked, both sets share the same stack, controls and fold.
- The card shows the action and the reason. Its title and “See details” open the review over the conversation.
  The usual decision controls keep their confirmation and hold requirements. A separate link names the source
  and opens at the message. Other kinds of requests keep their line above the composer.
- Only pending approvals the reader can decide get a card. The source must be a channel they belong to or one of
  their own DMs. The card uses the reader's approval data and never quotes another conversation's notification text.
- Personal requests come from the same inbox view. A reader who can decide a request addressed to someone else
  sees neutral wording and colours, following ADR 0084 §28. This adds no notification, unread count or message.
