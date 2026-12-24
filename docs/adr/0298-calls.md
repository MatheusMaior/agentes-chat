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
theirs: the ring dialog and its sound on the web; in the desktop app a notification whose icon keeps calling until they
come; a push on Android's calls channel, and on an iPhone one whose buttons are Decline and Answer. A push sounds and
vibrates once, so phones get it again every 5 s (`RING_AGAIN_MS`), each replacing the last, until someone answers,
declines or the ring is over anywhere; a browser gets it once. It is kept for a device that is away only until the ring
ends (`ttlSeconds`, which the push relay passes on). The open phone app vibrates and sounds for as long as its ring
screen is up. Only someone who may be in the conversation rings: a DM's own people, a channel's members, or someone the
caller may add to the channel (its creator or an admin), who is added first (else 403 `call.person_not_member`). Someone
who declined or missed it can be rung again, each ring with its own 45 s. The phone's native call screens (the system's
incoming call UI and call list) are not used yet: they need a VoIP push token per device.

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
pronouns refer back; opening a standup is said to the people; "A, ask B" has both answer aloud, A first; a line to
any agent gets exactly one; "go on" right after an agent spoke gives it the floor; a request people make of each other
is theirs. Recorded as usage kind `router` with the workspace and the agent the service expected, within the
workspace's standing. The server waits 2.8 s, the service 3.5 s (a live call's judge took up to 2.5 s end to end); no
answer in time, or an error, means nobody answers that turn (logged). When the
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
name, and the run has its budget, tools and approvals. Its reply is one or two spoken sentences, said in the call and
kept out of its chat. What someone asked to have written there, or a link, a list or code, goes under a line of only
`---`: the lines before it are said and what is under it is the one message posted (`callAnswer`). A reply with a list
or a link and no such line is posted whole, its prose before them said; one the call can't say (it ended, the agent
left or may not speak) is posted whole, so nothing is lost. It is told not to post in other conversations unless asked,
and otherwise works as it would anywhere. When that run ends, fails, is stopped or stops on
a person (a question, an approval, a key or a decision; a park on its computer, its plan or an outage is told apart,
below), one read of its trigger message queues `call.say` (once per pause) with the agent's voice now: an
answer is spoken when the room is quiet, a question is said as asked with "you can answer in the chat", an approval, any
other wait or a failure is a short line in the language of who asked, and a stopped run says nothing. Each ends the
`working` state the agent shows from the handoff on.

Work that parks for long on its plan's limit, its budget, its computer or its provider (`longWaitOf`; not a line for
room, a computer just gone or waking, or anything over within 90 seconds) is told to the call too: `call.wait` says once
per ask and thing it waits on, in the person's language, what that is and when it goes on (their own time zone, else how
long). A wait nothing but a person ends (signed out, its AI switched off there) points to the chat instead. An ask
that joins a run parked so is told the same. The agent stops showing it works, a screen its work opened leaves the tile,
and both come back when the run goes on. Until then the talker's notes on each `/reply`, and `agent.workWaits` in the
context, say why and until when, so it promises nothing. An ask never joins a run parked for the chat or for another
call: its own run is answered in this one.

Told to stop, the service moves `stop_work` (`/control`), which stops the runs that call's asks started as the person who spoke
would from the app (`cancelRun`), and drops what they asked and the agent hadn't read. A run may call someone into the
call (`invite_to_call`), only as the person who asked for it in their own words and with their permissions; someone in
the call already is left as they are and said to be there. An agent in a live call changes its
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

**A stronger model for what is said.** `VOICE_TALK_MODEL` with `VOICE_TALK_PRICES` (both or none, on the same endpoint and
key) answers people out loud (`voiceReply`) and nothing else: who answers each turn and the recap run far more often, or
under a time limit, and stay on `VOICE_REPLY_MODEL`. A model that thinks before it speaks spends output tokens on that, so
its answers are capped at 800 (`VOICE_TALK_MAX_TOKENS`) whatever the service asks. Its usage is recorded and told to the
service as any spoken answer's, at its own prices, cache reads and writes included. Unset, nothing changes.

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
limit) so their app can rejoin it with a fresh token; the sweep ends it after that. A person core still has in the call but the
service's own list doesn't, a minute after they last took a seat, left too: every device's heartbeat brings that list
(`callMediaStep`), which a short drop stays on through the service's presence window. Two or more people stay connected in silence. The apps' activity pings
(`POST /calls/{id}/activity`, 4 a minute), the service's `activity` events and joins move `last_activity_at`. One
`call.sweep` job a minute looks at every live call in one query; a call silent for 30 minutes whose room the service
no longer has (`GET /v1/calls/{id}` answers 404) also ends.

**Microphone, camera and screen outside the room.** Only people in the room see its tracks, but a voice channel's
roster in the sidebar shows who is muted, sharing or on camera to everyone. Each device posts its own state on every
change (`POST /calls/{id}/media`, one request at a time, the newest state next), and the voice service reports an
agent's from its seat (a `media` event). Both land in `call_participants.mic_on`, `camera_on` and `screen_on` (null:
not said yet), cleared when the person or agent leaves, and travel in the call's view with `call.updated`.

**How long an agent's screen stays.** `call_participants.screen_by` says why it shows. One someone asked for
(`share_call_screen`, or a `media` event with `screenAsked`) stays until someone stops it, the agent does, or the call
ends. One its own work opened (`work`) leaves a minute after that work ends (`call.screen_off`). One someone asked off
(`stopped`: the same tool with `show: false`, or a `media` event with `screenAsked` and the screen off) stays off
whatever the agent works on, until someone asks for it again. A screen the voice service turned on by itself is not
core's to take down. The call's view tells the apps which screens someone asked for (`screenAsked`).

**Never an empty desktop.** Work shows a screen only once it left something to see there: a browser step that ran on
the desktop, or a window its computer reports (`desktop.session.status` with `windows`). Asked for a screen with
nothing on it, the agent's browser opens first; when it doesn't, the screen stays off (`empty`) and the agent reads why.

**What an agent is doing, for its voice.** The step and the page of the work asked in the call go to
`POST /v1/calls/{id}/agents/{agentId}/now` (`VoiceAgentNow`): only what changed, at most every 2 seconds, the page as
its title and host, never its address. A step says what the tool does and where ("Pressing keys in example.com"), sent as
the tool starts, never what is typed. `paused` names the person the work stopped on: someone in control of its computer
(their name only when they took it from this call), its question, an approval, or something else it asked for. It is read
anew whenever the work stops, goes on or ends (`pausedWork`), so a line told late is still true, and it is null once
nobody is waited on. The first line of `/reply` says whether the agent's screen can show now
(`screen`), since a person may have allowed it after the agent joined. An older service ignores both.

**Taking control in a call.** A person in the call who may control an agent's desktop (ADR 0058 §4, unchanged) takes it
with `callId` (`POST …/desktop/takeover`); `browser_handoffs.call_id` keeps it. Meanwhile the people in that call who may
already watch that desktop go on watching, and so does the call's recording (`seesControl`); everyone else's view closes
with 4409, as for a control taken outside a call, which stays private to the person even inside one. A person's own seat
of the right hand is never shared. Help the agent asked for in its browser, on that same window, is given from here too,
shared. The agent's tools wait as for any control, which the call is told in no line; its talker's notes and the other
agents' say who is in control (`controlNote`). Its screen stays on its tile (`call.screen_off` waits for the hand back),
and asked for meanwhile it shows as it is: no browser opens over what the person does there. The
control is handed back by itself when the person leaves, the agent leaves or the call ends; a dropped connection keeps it
for the 2 minutes of grace. The call's view names the person (`controlledBy`). Where they point travels as a `pointer`
text frame on their control stream (shares of the screen, at most one move and one click every 50 ms), which the server
never passes to the computer: the others watching get it as `call.desktop.pointer`. Apps send it only when the takeover's
answer carries `callId`: an older server closes the stream on a text frame.

On the web the shown desktop is driven on its own tile: Take control sits in the band under the picture and in the tile's
menu, one click, and Hand back takes its place. While a person drives, that tile holds the main place on their page and
every key is the computer's, Esc too (in full screen through the Keyboard Lock). The small window, the popped-out one and
the recording's view only watch. Everyone else sees who is in control on the tile and that person's named pointer. An app
offers it only when the call's view carries `controlledBy`, which an older server leaves out. The phone opens the
computer from the call with its `callId` and takes control there; its tiles name who is in control, with no pointer yet.

**What an agent needs to show its screen.** Its tile shows its desktop, so its browser has to run there. For an agent
in a live call `browser:use` is enough: `showsDesktop` puts its browser on its desktop and lets who may watch the
desktop do so, with no desktop tools for the agent and nobody's control of it; after the call its browser is out of
sight again at its next command. Without that permission, or with the desktop switched off on its computer,
`share_call_screen` says which one is missing and the run posts the card that turns it on (`request_permission`, or
the reply's `meta.toolOff`); the talker's notes say the same, so it hands the ask over as work instead of refusing.

**Long work asked in a call** never moves to the background while the agent is in the live call (`workEligible`): the
people there wait to hear it, and the move posts lines in the call's chat.

**Marks.** What a tile shows beyond its tracks (a raised hand; a person's weak connection; an agent quieted, showing its
computer's screen, its camera off or moved to another room) is one shape on every device, `CallMarks` in
`packages/client/src/lib/call-room.ts`. The voice service keeps them in the call's media list (`marks`, by
identity): a person's hand and weak connection from their own `state` step (also the heartbeat; late with it, the
service marks them weak itself), an agent's from its worker. A device also marks, for itself alone, a voice that
arrives broken while its own connection is fine (`weakVoicesStep`). A device that
joins late or rebuilds its connection reads them with the list. Faces, reactions, captions and an agent's activity are
moments, passed on as `call.room`: to each person in the call and, while it is filmed, to the recording's viewer
(`recorderTopic`), as the media list is, so the film has the captions and "thinking" everyone saw.

**Transcript and recap.** Only calls with an agent are heard. What was said is kept in `call_utterances` (a phrase
is keyed by its speaker and start, so a resend is a no-op), read by people through `GET /calls/{id}/transcript` and
by agents through `read_call_transcript`, both with the reader's access to the conversation. When such a call ends
with 40 words or more, the `call.recap` job (long lane, once per call) sums it up on the workspace's summary model
and the right hand posts one card in the conversation (`meta.callRecap`: action items with owners first, then
decisions and the call's parts). Each names the time of the line it comes from, as the transcript shows it: the server
turns it into that line's start for the parts, and drops an item or decision whose time is no line's. "Make tasks" makes one task per item in that conversation, its owner assigned,
decided once across devices. No audio is recorded.

**The bridge.** The service reaches back through `/api/voice/v1` on the operator API's listener, behind
`VOICE_BRIDGE_TOKEN`; no other token opens it and it opens nothing else. Every route is bounded, and its OpenAPI
document is a committed contract (`apps/server/test/voice-bridge-openapi.json`). Each call is logged with its method,
route and status, never its content.

**Live work on the stage.** When an agent in a call comes into a live file (a spreadsheet, a presentation, a canvas
or a document; its presence from `setAgentPresence` or an edit, ADR 0196 §5), the live files tell `callStageChanged`
and the call its work was asked for in puts that file on its stage (`calls.stage_agent_id`, `calls.stage_file_id`).
Only the call's own work does: a run whose chain leads back to that call's `call_ask` (a consult or a follow-up of that
work included). A file opened for another conversation, or by a run already at work on something else that only read the
ask, stays off: the call's people and its recording would see work that isn't theirs. The newest file wins, and that
work leaving the file, or the agent leaving the call, takes it off. The call's view carries it as
`work: {agentId, fileId, kind}` (only while that agent is in the call and the file is not in the trash). The apps
show the real file there, read-only and following the agent's cursor with the live files' island (Stop, then Follow
again), "Open the file" to edit it beside the conversation, and everyone in a strip of small tiles under it, on the
web as on the phone. A person who may not open the file keeps the tiles. The talker's notes say what is on the stage,
so the agent working in it can ask "are you seeing it?" as someone sharing a screen would. No screen is shared.
A recording of the call films the file too: its viewer has no person of its own, so its secret opens that one file,
read-only and only while the stage shows it (`callViewFile`: its reads under `/api/recorder/v1/files`, its socket
`/api/live`), and only when everyone who reads the conversation reads the file, since the video is posted there. It
sees the agents' cursors, never the people's, and nobody sees it in the file. Any other file is tiles in the film.

**Outside meetings.** Lodi can go to a Google Meet or Teams meeting whose link someone sends (`call_meetings`): a call of
its own in that conversation, with Lodi as one guest the meeting's host lets in, in a seat of the voice service, which
plays `/meeting/<id>` into it. Always Lodi, whichever agent was asked: outside, it has the name, look, role and voice
every workspace starts with, not the workspace's own (`outsideLodi`). Agentes Cloud alone sets `CallsEngine.meetings`; on
any other server, and wherever the voice service offers no platform (`meetings.guest` in its configuration), sending
Lodi answers 409 `meeting.off` and no tool is listed. Whoever sends it needs the role's `bring_agents_out`, on by default.

- **One yes.** A link the person typed is the yes, in a conversation (`join_meeting`) or in a routine of theirs. A link
  that came in a forwarded or quoted message, or from text outsiders write, waits for one.
- **A meeting is a crowd.** It is one member of the call (`u:meet_<id>`) that sends sound and hears agents. Nobody in it
  has any permission: no other agent joins, no control moves and no work starts by itself from what is said there,
  refused before anything is looked up, so the answer never tells who works here. People of the workspace only watch.
- **What Lodi knows there** is the first name of who sent it, their language, and the words and files named for that
  meeting (`outsideContext`): anyone there can ask for all it holds.
- **Silent by default.** It comes in with its microphone and camera off, writes one line in the meeting's own chat
  (`call.outside.hello`, in the sender's language: an AI, who sent it, that it hears and sums up, how to call it and send
  it away) and speaks only when someone there calls it. Its camera goes on when someone there asks for it, or its sender
  turns it on from the call; anyone else who watches only turns it off. Told to go (`agent_state` with
  `asked_to_leave`), it leaves the meeting, not only the call.
- **Asks.** What someone there wants that it can't answer from what it holds waits on the card for its sender alone
  (`seat_ask`, `call_meetings.asks`, the newest five). Their yes, once, starts a run of Lodi's as them, with the words
  marked as a stranger's: they teach it nothing and approve nothing. The meeting hears that run's answer, only while Lodi
  is in, and the conversation keeps it; what the run waits on, what stopped it short or why it failed stays in the
  conversation. Its talker reads none of the workspace's own state either (`voiceReply`): no step of that work, no limit it
  is at, nobody in control of a computer. On a linked chat app, its sender hears there what the work waits for. Words the sender types for it to say there are said (`say_in_meeting`). An ask only to see something
  already allowed (below) is done at once. Each is taken once (`ask_ids`), however often the voice service sends it. One over 200 characters takes no single press or word: its sender writes what
  they want done.
- **Invited on a calendar.** With `MEETING_CALENDAR_ADDRESS`, people also put Lodi on an event of their calendar
  (`meeting_invites`). The invitation only finds who to ask; what they answer on the card in their own chat with Lodi is the
  permission. The organizer is asked when that address is their confirmed one here (Google's word for who that is), else
  up to five guests who accepted the event. A yes holds for that person, workspace, event, organizer and link; an
  organizer's also for every date it repeats, or for all they organize (`always_meetings_at`), and a guest's for one date. Each minute one read of the
  calendar brings the cards up to date, ten minutes before a meeting a new line says Lodi is going, and at the start the
  event is read once more, every rule checked again, before `startMeeting` runs as that person. A failed read changes
  nothing, and one that finds more dates than it can take fails the job by name. Meetings that start are joined before
  the read, so a long read never holds them up. Anyone who knows the address can write events, so a stranger's cost is bounded: links are read only from events
  that name somebody here, a person is asked about five meetings a day they are a guest of (two of one organizer's)
  apart from the five they organize, and a guest whose meeting moves once Lodi went, or said it was about to, is asked
  again. The event's title and its organizer's address are a stranger's text: on the card alone, never in the message's
  text, which agents and pushes read, nor in a failed job's error.
- **From an outside chat.** Where a card can't show (the conversation is on a linked chat app), each change is a line
  there (`tellSurfaceMeeting`), a quoted ask marked as outside content, and the sender's own words answer it
  (`answer_meeting_ask`).
- **Shown.** The meeting sees one thing at a time on Lodi's shared window: a live file, or an agent's screen, watch only
  (`shown_file_id`, `shown_agent_id`). Someone who writes in the conversation shows it (`show_in_meeting`), a file only as
  who could give it a public link, a screen only as who may watch it, asked again every two seconds. The page's secret
  opens that one screen while it is shown. While the agent's work in a conversation that person doesn't read runs or waits on someone, or someone
  controls the screen, the window says so in place of it. Things named as Lodi was sent, or shown since, are in
  `may_show`: asked for aloud, one of them is shown with no new yes. Stopped in the conversation it leaves that list, even while such words are being weighed, and
  stopped aloud it only hides. A screen shows whatever is on it, its browser's other tabs hidden
  as in any call where its computer can hide them, and never an empty desktop: its browser opens first, or nothing is
  shown. The right hand's is its shared place when others read the conversation. The page is no person's view: it closes
  the moment anyone takes that control, from a call too. No run shows one by itself.
- **What is said there** stays in the transcript as that member's, and the recap is marked as outside content.
- **Limits.** One Lodi a meeting, across workspaces (the voice service compares the link's `key`), three meetings at once
  and twenty a day for a workspace. A Meet link Lodi was let into for one workspace is refused to every other for 90 days
  (`other_workspace_before`): its host's yes was not for them.
- **The address** is stored encrypted with the meeting, never in a card, an event, an error or a log, and erased at the
  end; after an end nobody decided (nobody answered, the connection dropped) it is kept an hour, for its sender to ask
  again. The message it was sent in and the stored request of a yes it waited for keep it as sent.

**Realtime.** A call's roster goes only on its conversation's topic (`call.started`, `call.updated`, `call.ended`),
where every subscriber passed the access check; rings on the callee's own topic; and the sidebar's lists hear an
id-free `calls.changed`.

## Consequences

- A server without a voice service shows nothing of calls, and every route about them refuses.
- Deleting a conversation ends its live call and deletes its calls; deleting an account deletes what that person
  said in calls; deleting a workspace deletes everything.
- The adapter (`voice-service.ts`) and the bridge's OpenAPI document are the whole contract between the two parts: a
  voice service of one's own can be written against them.
