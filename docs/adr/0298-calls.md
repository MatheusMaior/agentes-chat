# 0298. Calls with agents: the call domain, and a separate voice service

- Status: Proposed
- Date: 2026-12-12
- Code: `packages/engine/src/calls/` (`calls.ts` start, join, ring, agents, idle end; `recap.ts` recap card and its
  tasks; `bridge.ts` what the voice service reports and asks; `tools.ts` `read_call_transcript`), tables in
  `packages/db/src/schema/calls.ts`, the voice-service adapter `packages/adapters/src/voice-service.ts`, app routes
  `apps/server/src/routes/app/calls.ts`, the voice bridge `apps/server/src/voice-bridge/app.ts`

## Context

People want to talk to their agents and with each other, by voice and video, in a DM or in a channel made for it.
Carrying media, hearing speech and giving agents a voice take a media server and speech engines that need their own
machines and are too heavy to run in the server process. The rest (who may call whom, who is in a call, what an
agent does with what it heard, the recap afterwards) is the product's own and belongs here, with its permissions.

## Decision

**Two parts.** The server keeps the calls themselves: their rows, who may start, join or bring an agent, rings, the
idle end, the transcript, the recap and its tasks. A separate **voice service** hosts the media: one room per call,
join tokens for people, each agent as a participant with its own voice, hearing what is said, when an agent is
addressed, and how much voice a workspace has left. The server never holds a media secret; the service never holds
a model key.

**Off by default.** Calls exist only with `VOICE_SERVICE_URL`, `VOICE_SERVICE_TOKEN` and `VOICE_BRIDGE_TOKEN` set
(all three or none). Even then, a workspace may call only when the service's switch lists it (`GET /v1/config`, read
at most once a minute per process, its last answer kept while it is away) and it may work (`standingRefusal`).
Otherwise `GET /calls/available` answers false, the apps show no call button, and every call route answers 409
`call.unavailable`.

**Calls.** At most one live call per conversation (a partial unique index); starting one where a call is live joins
it. Regular channels and DMs only; a voice channel is a regular channel with `voice` set, whose page is its call. A
call is one more way of posting in a conversation: the person needs its access and `post`. A new call in a DM rings
its other people (`call.ringing` on their own topic, a `call_incoming` notification) for 45 s, then marks them
`missed` (`call_missed`); a person-to-person DM call whose other person declines or misses it ends. A DM with an agent
brings that agent in.

**Agents.** Bringing an agent into a call follows the rules of talking to it there: its audience, `talk_to_agents`,
and `dm_agents` in a DM. An agent that isn't in the channel joins it only for someone who may place it there (else
403 `call.agent_not_member`). The service answers whether the agent is in or will join in a moment (its machines'
live limit); the apps never say a call is full. Each agent gets one voice for every language, picked by the service
the first time it joins (`agents.voice_id`), and a look for its face (`agents.call_look`: calm, natural, expressive).
The server tells the service how the name reads (`voiceHint`: `feminine` or `masculine`, the same reading as the apps'
grammar, `isFeminineName`) and who picked the voice it has (`voiceSource`). The service picks a voice of that kind
while it has one free. A voice it picked (`agents.voice_source` `auto`, or null on older rows) that doesn't match the
name is picked again on the next join; one a person chose in the agent's settings (`chosen`) never changes. An older
service ignores both fields and answers the voice the agent has.
The voice list and a voice's sample are asked for the workspace (`X-Agentes-Org` on `GET /v1/voices` and its
`/preview`): a service may speak for some workspaces with another engine, and lists and plays that engine's voices for
them. When several of its voices sound the same there, it lists the first and names the others in `also`, and the
pickers (web and phone) show an agent with one of those under the listed voice.

**Talking.** When an agent is addressed, the service asks the server for its answer (`POST /api/voice/v1/reply`),
which goes through the Model Gateway on the workspace's small model, streamed back as NDJSON and recorded as usage
kind `voice` with the workspace and the agent; it never counts against the agent's budget. Real work asked out loud
is posted in the conversation as the person who said it, naming the agent (`/handoff`, `meta.spoken`), so the
agent's normal run takes it with its budget, tools and approvals. When that run ends, one read of its trigger message
queues `call.say`, and the service speaks its answer when the room is quiet. Short written answers go in as the
agent's own line (`/chat`).

**The calls' own model.** A workspace signed in with a plan instead of an API key has no small model to answer
with. `VOICE_REPLY_URL`, `VOICE_REPLY_API_KEY`, `VOICE_REPLY_MODEL` and `VOICE_REPLY_PRICES` (all four or none)
name an OpenAI-compatible endpoint of the server's own that spoken answers and the recap use ahead of the
workspace's models. Only the calls code holds it and hands it to `gateway.complete` per call (`OrgCall.server`), which
calls it through the workspace-endpoint adapter (ADR 0146) after the standing check, and records usage with the
workspace and the agent at its prices. Routing, summaries and agents' runs never see it, and no workspace is offered
it. Unset, calls use the workspace's own models. `VOICE_REPLY_STYLE` (`openai` by default, or `anthropic`) names the
endpoint's API, as for workspaces' endpoints; spoken answers ask for effort `none` on any model, the recap keeps its own.

**Hosted voices.** A service that speaks for a workspace with a hosted voice reports what that cost as `speech`
events (`POST /api/voice/v1/events`): per agent, call and model, the characters spoken and their cost at the
service's price. Each is one usage row of kind `voice` with the workspace and the agent (characters as input tokens,
billed to the workspace like the spoken answers, never against the agent's budget), keyed by the event's own UUID so a
resend writes it once.

**Voice time.** The service keeps each workspace's monthly voice time and its price; the server never sees either.
At the limit an agent stops speaking but keeps listening, taking notes and answering in the chat; the first time in
a call the right hand says so once in that conversation (`chat.body.call_voice_capped`, with the day voice comes
back). Nothing shows usage before that.

**Idle end.** A call ends at once when its last person presses Leave, and with one person who said nothing for five
minutes (their app asks "Still here?" a minute before). When the last person only dropped (the service reports them
gone, they never pressed Leave), the call stays live for two minutes (`REJOIN_GRACE_MS`, the apps' own reconnect
limit) so their app can rejoin it with a fresh token; the sweep ends it after that. Two or more people stay connected in silence. The apps' activity pings
(`POST /calls/{id}/activity`, 4 a minute), the service's `activity` events and joins move `last_activity_at`. One
`call.sweep` job a minute looks at every live call in one query; a call silent for 30 minutes whose room the service
no longer has (`GET /v1/calls/{id}` answers 404) also ends.

**Transcript and recap.** Only calls with an agent are heard. What was said is kept in `call_utterances` (a phrase
is keyed by its speaker and start, so a resend is a no-op), read by people through `GET /calls/{id}/transcript` and
by agents through `read_call_transcript`, both with the reader's access to the conversation. When such a call ends
with 40 words or more, the `call.recap` job (long lane, once per call) sums it up on the workspace's summary model
and the right hand posts one card in the conversation (`meta.callRecap`: action items with owners first, then
decisions and the call's parts). "Make tasks" makes one task per item in that conversation, its owner assigned,
decided once across devices. No audio is recorded.

**The bridge.** The service reaches back through `/api/voice/v1` on the operator API's listener, behind
`VOICE_BRIDGE_TOKEN`; no other token opens it and it opens nothing else. Every route is bounded, and its OpenAPI
document is a committed contract (`apps/server/test/voice-bridge-openapi.json`). Each call is logged with its method,
route and status, never its content.

**Realtime.** A call's roster goes only on its conversation's topic (`call.started`, `call.updated`, `call.ended`),
where every subscriber passed the access check; rings on the callee's own topic; and the sidebar's lists hear an
id-free `calls.changed`.

## Consequences

- A server without a voice service shows nothing of calls, and every route about them refuses.
- Deleting a conversation ends its live call and deletes its calls; deleting an account deletes what that person
  said in calls; deleting a workspace deletes everything.
- The adapter (`voice-service.ts`) and the bridge's OpenAPI document are the whole contract between the two parts: a
  voice service of one's own can be written against them.
