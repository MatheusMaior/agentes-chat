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
a join for each person's device, each agent as a participant with its own voice, hearing what is said, when an agent
is addressed, and how much voice a workspace has left. The server never holds a media secret; the service never holds
a model key.

**Media.** A device joins through the service's forwarding unit with standard WebRTC: the join (from starting or
joining a call, or `POST …/calls/{id}/token`) is `{kind: "sfu", iceServers, expiresAt}`, short-lived ICE servers for
its peer connection, and each offer and answer goes through `POST …/calls/{id}/media/steps`, which the server checks
and passes on. The first version also let the service host a room that devices joined with a media library's own
client and a token; that path is gone, and a join of any other kind from the service is refused as the service being
down (503 `call.service_down`).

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

**Inviting people.** Invite in a call (`POST …/calls/{id}/people`) rings a person the same way, on every device of
theirs: the ring dialog and its sound on the web; in the desktop app a notification whose icon keeps calling until
they come; a push on Android's calls channel, and on an iPhone one whose buttons are Decline and Answer. Only someone
who may be in the conversation rings: a DM's own people, a channel's members, or someone the caller may add to the
channel (its creator or an admin), who is added first (else 403 `call.person_not_member`). Someone who declined or
missed it can be rung again, each ring with its own 45 s. The phone's native call screens (the system's incoming
call UI and call list) are not used yet: they need a VoIP push token per device.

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

**Who answers.** For each person's turn while agents are in the call, the service asks the server who answers it
(`POST /api/voice/v1/who`): the turn, the last lines said, the agents (name, role) and the people. `VOICE_WHO_MODEL`
picks the model: `reply` (the default), the calls' reply model (the server's own, else the workspace's small model)
asked for a short JSON list of agents, with no structured output and the least thinking the model allows (a model that
can't turn thinking off gets room to think before the JSON), the instructions and the call's agents and people first
as a cached prefix and the turn after it; or `router`, opt-in, the router's calibrated judge as one choice, which needs
a calibrated router on the server. Both read the same
rules and examples (`calls/who.ts`): a follow-up goes to the agent that just spoke when it doubts, corrects, decides,
approves or answers it; misheard names, nicknames and roles count as names; a line naming a person is for that person;
pronouns refer back; opening a standup is said to the people; "A, ask B" has both answer aloud, A first. Recorded as
usage kind `router` with the workspace and the agent the service expected, within the workspace's standing. The server
waits 1.4 s, the service 1.5 s; no answer in time, or an error, means nobody answers that turn (logged). When the
service hangs up on the request, the model call stops with it. The service decides alone only for the app's "talk to"
pick and one person alone with one agent. It asks early, at the first pause inside a turn, and once more at a later
pause only after about six more words of speech; it uses that answer when the turn ends with the same words and
nothing was said in the call meanwhile. It starts the likely agent's answer while it waits only when an agent's name
is heard in a longer line (a name said alone waits for the rest of the sentence), holding its voice until the answer
agrees.

**Cameras.** An agent's camera is on in every call: one of 56 pixel rooms (`CAMERA_SCENES`, packages/ui
`camera/catalog.ts`) with its own face in it, drawn by each device (one canvas per tile, about 15 frames a second,
paused off screen, hidden or with reduced motion; the phone draws the room still and the face live). The room is
`agents.camera_scene`, set from Settings › Camera by whoever edits the agent; null is its default, picked by
`defaultCameraScenes` over every agent the workspace ever made, in order: a place nobody before it has, one that suits
its role where one does, by a hash of its id, so it never changes on its own. The service gets the room's name and line
and the room list in the agent's context. Anyone in the call turns an agent's camera off or on (a media step of its
own, `agent_camera`), and the agent does it itself, or moves rooms for the call, when asked; the service holds both
as the agent's marks (`camera`, `scene`, see Marks). Reactions are face events (`{k: "react", r}`,
`CAMERA_REACTIONS`) the service sends from what is said, within its budgets.

**Talking.** When an agent is addressed, the service asks the server for its answer (`POST /api/voice/v1/reply`),
which goes through the Model Gateway on the workspace's small model, streamed back as NDJSON and recorded as usage
kind `voice` with the workspace and the agent; it never counts against the agent's budget. In a call the agent is
the whole agent, as a thread of its conversation: what it can't answer from what it sees, it hands to its own run.
Real work asked out loud (`/handoff`: the person's words and what the voice took them to mean) wakes the agent's
normal run in the call's conversation through a `call_ask` notice only the agent reads, on behalf of the person who
said it (`refs.personId`), with their words, the call's last lines and how to answer. Nothing is posted in anyone's
name, and the run has its budget, tools and approvals. Its reply's spoken part (its prose before any list, table or
code, without bare links) is said in the call, details staying in the chat; it is told not to post in other
conversations unless asked, and otherwise works as it would anywhere. When that run ends, fails, is stopped or stops on
a person (a question, an approval, a key or a decision; not a park on its computer, its plan or an outage, where it is
still at its work), one read of its trigger message queues `call.say` (once per pause) with the agent's voice now: an
answer is spoken when the room is quiet, a question is said as asked with "you can answer in the chat", an approval, any
other wait or a failure is a short line in the language of who asked, and a stopped run says nothing. Each ends the
`working` state the agent shows from the handoff on. An agent in a live call changes its
own voice when asked (`set_call_voice`, saved as chosen), and its answer comes in the new voice. Short written
answers go in as the agent's own line (`/chat`).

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
minutes (their app asks "Still here?" a minute before). An agent in the call speaking, thinking or at work on a job
handed over in the call counts as that person's activity: their app pings for it, so neither the prompt nor the end
comes while they wait on it. When the last person only dropped (the service reports them
gone, they never pressed Leave), the call stays live for two minutes (`REJOIN_GRACE_MS`, the apps' own reconnect
limit) so their app can rejoin it with a fresh token; the sweep ends it after that. Two or more people stay connected in silence. The apps' activity pings
(`POST /calls/{id}/activity`, 4 a minute), the service's `activity` events and joins move `last_activity_at`. One
`call.sweep` job a minute looks at every live call in one query; a call silent for 30 minutes whose room the service
no longer has (`GET /v1/calls/{id}` answers 404) also ends.

**Microphone, camera and screen outside the room.** Only people in the room see its tracks, but a voice channel's
roster in the sidebar shows who is muted, sharing or on camera to everyone. Each device posts its own state on every
change (`POST /calls/{id}/media`, one request at a time, the newest state next), and the voice service reports an
agent's from its seat (a `media` event). Both land in `call_participants.mic_on`, `camera_on` and `screen_on` (null:
not said yet), cleared when the person or agent leaves, and travel in the call's view with `call.updated`.

**Marks.** What a tile shows beyond its tracks (a raised hand; an agent quieted, showing its computer's screen, its
camera off or moved to another room) is one shape on every device, `CallMarks` in
`packages/client/src/lib/call-room.ts`. The voice service keeps them in the call's media list (`marks`, by
identity): a person's hand from their own `state` step (also the heartbeat), an agent's from its worker. A device that
joins late or rebuilds its connection reads them with the list. Faces, reactions, captions and an agent's activity are
moments, passed on as `call.room`.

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

**Live work on the stage.** When an agent in a call comes into a live file (a spreadsheet, a presentation, a canvas
or a document; its presence from `setAgentPresence` or an edit, ADR 0196 §5), the live files tell `callStageChanged`
and every live call the agent is in puts that file on its stage (`calls.stage_agent_id`, `calls.stage_file_id`):
the newest file wins, and the agent leaving that file or the call takes it off. The call's view carries it as
`work: {agentId, fileId, kind}` (only while that agent is in the call and the file is not in the trash). The apps
show the real file there, read-only and following the agent's cursor with the live files' island (Stop, then Follow
again), "Open the file" to edit it beside the conversation, and everyone in a strip of small tiles under it, on the
web as on the phone. A person who may not open the file keeps the tiles. The talker's notes say what is on the stage,
so the agent working in it can ask "are you seeing it?" as someone sharing a screen would. No screen is shared and
nothing is recorded.

**Realtime.** A call's roster goes only on its conversation's topic (`call.started`, `call.updated`, `call.ended`),
where every subscriber passed the access check; rings on the callee's own topic; and the sidebar's lists hear an
id-free `calls.changed`.

## Consequences

- A server without a voice service shows nothing of calls, and every route about them refuses.
- Deleting a conversation ends its live call and deletes its calls; deleting an account deletes what that person
  said in calls; deleting a workspace deletes everything.
- The adapter (`voice-service.ts`) and the bridge's OpenAPI document are the whole contract between the two parts: a
  voice service of one's own can be written against them.
