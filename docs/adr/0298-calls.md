# 0298. Calls with agents: the call domain, and a separate voice service

- Status: Proposed
- Date: 2026-12-12
- Code: `packages/engine/src/calls/` (`calls.ts` start, join, ring, agents, idle end; `agent-rings.ts` an agent
  calling a person; `recap.ts` recap card and its tasks; `bridge.ts` what the voice service reports and asks; `tools.ts` `read_call_transcript`), tables in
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
theirs: the ring dialog and its sound on the web; in the desktop app its window in front too, without the keyboard
(ADR 0265), and a notification whose icon keeps calling until they come; a push on Android's calls channel, and on an iPhone one whose buttons are Decline and Answer. A push sounds and
vibrates once, so phones get it again every 5 s (`RING_AGAIN_MS`), each replacing the last, until someone answers,
declines or the ring is over anywhere; a browser gets it once. It is kept for a device that is away only until the ring
ends (`ttlSeconds`, which the push relay passes on). The open phone app vibrates and sounds for as long as its ring
screen is up. Only someone who may be in the conversation rings: a DM's own people, a channel's members, or someone the
caller may add to the channel (its creator or an admin), who is added first (else 403 `call.person_not_member`). Someone
who declined or missed it can be rung again, each ring with its own 45 s. An iPhone's native call screens (the system's
incoming call UI and call list) are not used yet: they need a VoIP push token per device.

**One ring, one id.** A ring is its `call_incoming` row: written first, then announced, and its push carries the same id.
It is said to the person, not to the workspace (`call.ring` on their own topic, with the names an app needs to draw it),
so it rings with another workspace open; `call.ringing`, in the call's workspace alone, stays for apps from before, which
would answer in the workspace on screen. Every end goes through `stopRinging`, which writes how it ended on the row once
and says `call.ring_over` only then, so a join that ends no ring says nothing. A call that ends stops its rings before the
recap and the voice service, which may take seconds; only a recording is stopped first. Someone taken out of the
workspace mid-ring hears no end, as their rows go with them: that ring stops at `endsAt`. An app that opened mid-ring, or
holds no socket, asks `GET /api/app/calls/ringing`, and with `?ring=` how that ring ended. A device starts a ring once
whichever way it hears of it first, and stops it by itself at `endsAt`.

**A call's pushes.** On a phone a ring, and that ring again, show under the ring's id (Android's `tag`, an iPhone's
`collapseId`), and its missed call takes the same place (`line` in its push's data), so "is calling" goes away on apps
already installed. The key is never the call's: released apps open each key once while they run, so Answer on a second
ring of a call would do nothing. What that leaves on them: a ring tapped and then missed opens nothing from its missed
call, which is still in Activity, and two misses of one call may show two lines. A missed call is pushed at once and
urgent, whether the person has the app open or is in another call, and once more behind a ring's push that was still on
its way. Missed again in that call, its one line in Activity is news again and is pushed again. An
Android app from `ANDROID_RINGS_ALONE_SINCE` on keeps ringing by itself: it gets the ring once, with `endsAt` in its
data (sent again only to a phone Firebase couldn't take it for), and when the ring ends early a push with no title nor
text, kind `call_ring_over`, whose `ringId` is the ring push's `notificationId`: it takes down that ring alone, never a
later one nor the missed call, and one that comes before its ring keeps that ring from starting. No release does this
yet, so the constant stands above them all. iPhones never get it. An app that joins calls and asks something marks the
person's phones registered as too old with the first version that joins calls, never its own: another phone would be
sent what only that version understands.

**An Android phone rings by itself** (`apps/mobile/modules/push-faces`: `RingBook` decides, `CallRings` does it). A
ring's push with `endsAt`, the app away, is one notification in the system's call style that Android itself keeps
sounding (`FLAG_INSISTENT`, on the `calls_ring` channel, whose sound is the phone's ringtone) and stops
(`setTimeoutAfter`): silent mode, Do Not Disturb, a normal call and the volume are Android's to follow, and it goes on
and stops with the app's process gone (Android 7 can't stop one by itself: there it sounds once). A volume key silences
it, as any notification from Android 11, and so does a call beginning on the phone (from Android 12). No Telecom, no
foreground service. `calls_ring` is made at the first such ring and takes over what the person chose on `calls` (off,
quieter, no sound, their own sound, no vibration). What they chose to hide on a locked phone an app can't copy, so each
ring reads it: hidden there, it never shows in full. `calls` stays, for servers that push again and again. In front, the
app's ring screen sounds instead, and each side gives the ring to the other as the app comes and goes. Decline ends it
on the phone at once, then runs the app's code with no screen, on the push's own server and account, until the server
takes it or the ring's time is up; an Answer on a locked phone is tried again as long, and one given up before its call
began is told by the same task: a seat it asked for is given back, a ring still going is declined. Over the lock screen go two
activities alone: the ring's, and `LockedCallActivity`, a root with the answered call and nothing else. The app's own
activity never does, so Android keeps the rest behind the lock. React Native isn't told of the locked call's activity,
so the app behind it stays in the background: it marks nothing read, opens no socket, shows no dialog there, and loses
none of its open sheets as the call ends. The ring over the lock screen is the open app's ring screen (`RingPage`) drawn
again in Android's views (`RingScene`), as none of the app's code runs yet: the same sky, face, sizes and icons. What it
can't work out there the app saves ahead beside the push faces: an agent's drawings, as numbers for the drawer the app's
faces use, the app's own light or dark, and its words in its language. Why an agent calls shows there only where the
phone lets notifications show what they say on the lock screen. The answered call keeps that sky, face and name, and the
app's code draws only what is under them: what happens to the call, or its clock, or that the caller speaks or thinks,
the workspace and how many are in it, never who. Once the phone is unlocked with that page in front, and the call
connected, the app's own page of the call takes over. The swipe that unlocks a phone puts that page away first, and
Android lets no app out of sight open a screen, nor one still in view once its launcher has said the person goes home
(`stopAppSwitches`, which One UI's does on that swipe and the Home button everywhere). What the system itself opens is
never refused: so as the page is swiped away on a locked phone, a notification with no sound asks for it full screen
(`CallRings.comeBack`), and it waits behind the lock for 15 s, in front if the phone is unlocked by then. Left for
longer, or by Back or the Home button, nothing comes up. Where Android may not open it (no full screen for the app, that
notification's channel turned down, Do Not Disturb) the page starts itself as well, which some phones allow. Where they
don't, the way back is the call's ongoing notification, as in any calling app. The open app is told that a call records
on its connection, which the lock closes: there the call is asked every 10 s. Full screen needs
`USE_FULL_SCREEN_INTENT`, which Google Play wants declared: `RINGS_FULL_SCREEN` in `app.config.ts` gives it to the
preview app only. Android throws at a call style from an app that doesn't ask for it, so there the ring is a plain
notification with the same two buttons. The release that brings this sets `ANDROID_RINGS_ALONE_SINCE` to its own Android
version (`apps/mobile/versions.json`), in the server released with it.

**The phone's call is its own, not a screen's** (`apps/mobile/src/features/calls/session.ts`). It carries the server and
account it was joined as, its workspace and its name; its requests go there with that session, and it has a live
connection of its own for as long as it lasts, whatever the app has on screen or in the background. Opened from anywhere
(its notification, Android's chip, its bar over the pages), the app first goes to the call's workspace, account or
server; until it is there, and where something not saved keeps the person, a small page shows what the call itself knows.
Signing out of its account leaves it first. On Android a foreground service (`modules/call-service`) keeps the
microphone, and a task of the app's code beside it keeps the timers: React Native stops them as the app's screen goes,
and the heartbeat with them. Those timers fire on Android's frames, and Samsung's One UI gives an app none from 4 s
after its last window went away, whatever services it runs. So React Native gets its frames from `CallClock`, given to
it as the application starts: Android's own, and a stand-in for one that hasn't come in 100 ms, only while the call's
service runs, or its page over the lock screen or a Decline is at work. The preview app's frames stop the same way on an
emulator, where the walk of a call sees it go on. Its notification has Mute and Hang up on the locked phone too, unless
the person hid calls there. The service also keeps the processor awake, which a muted call would not. "Still here?" is a notification with a
sound where the call's page isn't in front, and pressing it is the answer. A call that couldn't reconnect ends by itself
a minute later, or then as the app goes behind, and says so: on Android alone, as an iPhone stops the app once the call's
sound is closed. Its clock counts from this phone's connection, or from the pick-up of a call it placed.

**The call's page and its bar on the phone** (`CallScreen.tsx`, `CallBar.tsx`). While a call is on, a green bar stands
over every page with the call's name, its clock, the microphone and Leave; a tap opens the call. The pages are laid
out under it, native bars too, as under a taller status bar (`CallTop`): once around the workspace's own pages, and
once around the whole app for the sign-in, the first run, an invitation or a suspended workspace. A sheet, the call's
page among them, comes over it, and slides shown or a computer lying down have the screen to themselves
(`useNoCallBar`). There is one call page at most (`page.ts`): every way to a call, a link or a notification too, finds
the one that is up, or on its way, and shows the call in it, and a second ring waits for the first. One on its way out
takes no call: the next one opens a page of its own. The app has no screens yet as a call's link starts it: another call
asked for then shows in the page they bring, or opens once they are up. One other person or agent fills the page, their
face, name and state where the ring had them (`RingPage`, `RingScene`), so answering or unlocking the phone moves
nothing. An agent's room isn't drawn there, as a phone held upright has no place for it; from two others on everybody
has a tile, agents in their rooms. A person's camera is the whole page. The screen stays on only with a camera or a
shared screen to watch. A call that ends keeps that page: the same sky and face where they were, why under the name, and
Close, Try again, Call again or Join here where its controls stood. An ordinary end closes by itself after 3 seconds.

**On the web and in the desktop app** a browser is one device: a ring answered, declined or silenced in one tab ends in
all of them and never starts again there, a reload included (`call-rings.ts` in `packages/client`, `ringsOver` in
localStorage), and one tab sounds it (a Web Lock). Esc and a press outside only silence it; only Decline declines. Its
notification is closed by the service worker, which asks for the ring every 2 s: the server never pushes an end to a
browser, as a push that shows nothing ends Safari's subscription. Safari also gives that work 10 s at most, so there it
asks for 8 s and the notification otherwise stays until a click, a page of the app, or the missed call's notice.

**A missed call's line.** A direct call that ends with the person it rang never having come in leaves one line in the
conversation (`missed-line.ts`): "Missed call" and Call back for who missed it, "No answer" and Call again for who
called, two readings of one message. It is written in the transaction that ends the call, not at the miss: between two
people the miss ends the call, and where an agent or a guest keeps it going, someone who answers later in it never has a
line to take back. It still stands where the ring was missed (its `createdAt`), before what was written since. None for
a declined ring, a channel's call or a guest, whose conversation it isn't. It is stored as the caller's but is nobody's
words: a quiet notice (`call_missed`), so no unread, preview, search, notification or push comes of it (Activity's own
`call_missed` says it), nobody quotes, answers or reacts to it, and agents read the bare fact (`missedCallText`), except
one speaking in a call there, whose chat notes hold only what people typed. That notice has no `text`, so an app from
before it shows the message's body, in the language of who missed the call.

**An agent calls a person** (`agent-rings.ts`). One ring, no retry, always in their own direct conversation, kept on the
call (`calls.agent_ring`), which `started_by_agent_id` names.

- **On what ground.** They asked, in words of theirs the server finds: typed to that agent there or in their direct
  conversation in the last 7 days (`ownTyped`, never a forwarded, relayed or deleted message), said to it in a call here,
  or written in the routine that runs. Whole sentences only (`quotesWhole`): part of one may say the opposite. With no
  such words it is urgent, and says so. Whom: the person the work is for; someone else only in a message of that person's
  that names them, told who asked; for a routine whoever made it; for work nobody asked for the agent's owner. Never who
  may not talk to the agent, nor from what an outside app, an email, a message a program relayed in a person's name or a
  confidential thread started.
- **Text from outside.** The server finds that the words exist, not that they ask for a call, so such text could have the
  agent quote any line. Once the work read some, only words of that work count (the message it began with, or one written
  into it), and a routine its webhook or mailbox feeds needs a sentence of its own instructions. Even so a call to the
  person the work is for, or to a routine's maker, also one on a schedule that read a page, or from what a routine's
  report woke (it may tell of a page), is held as one nobody asked for: under the switches, the three a day and the one a
  night, though not said to be urgent. Unless what the person wrote, that message or the routine's instructions, asks for
  a call by itself: the server's judge reads it alone (`asksForCall`), only what they typed or said (`wordsOf`: no quoted line,
  and no button, block or pick in words an agent wrote), so an agent
  that reads somebody's email all day still calls when they ask, at any hour. No judge, or an unsure one, leaves the
  limits. A firing that read nothing itself is held the same when it began with such words
  (`firingGivenOutside`): the record of a last firing that read some, or was given some, and what was said where it
  reports. So a routine's firings hand this on for as long as they hand on the words.
- **The tool** is `call_person`, for every agent: two cases to call in, else it writes. It answers what happened and
  whether its words are left, so nothing is sent twice. An agent that always asks has a card first (ADR 0173). With
  `stop`, who the work is for turns off the calls they didn't ask for, at once and for themselves alone.
- **Asked means called.** A piece of work and a call with its result are two asks, and a small model at low effort takes the
  answer it wrote for both. So a run that has the tool holds it from its first round, on Claude Code too (`upFront`, never behind
  its tool search); reads one line on it (`CALL_WHEN_ASKED_LINE`, with the conversation, outside the text agents share, told again to a session already going when it comes or goes):
  the work, then the ring, what is written being no call, and what it sets for later (a follow-up's note, a routine's
  prompt) saying who asked, in their words; and the judgment at its turn's end reads whether a call is due and wasn't
  made (`uncalled`, ADR 0097). No list of phrases anywhere: the model and the judge read any language.
- **The switches.** A person's (`agentCalls`, with their notifications in that workspace) and an agent's
  (`callPeople`, with its brakes, ADR 0131), both on. Off, a call the person asked for still rings, unless the work read
  something from outside, and anything else is left as a message. The agent's leaves alone what somebody asked for
  someone else, the person's doesn't.
- **Where.** The workspaces the voice service's configuration lists in `agentCallOrgs` (`all`, or their ids), of those
  whose agents speak on their own AI. Unlisted, or with a service from before the list, no agent has the tool and
  `GET /calls/available` says `agentCalls: false`. It is read at most once a minute, so it changes with no deploy here.
  Listed only once every server runs this, and unlisted before going back: one from before it loses the first words, and
  leaves no message when it ends such a call.
- **How often.** Once for each matter, by any agent and whatever came of it: the message the work began with and the one
  asked in, either of which rung before closes it. A routine's is each firing, three a day, and a decline closes that day.
  Three a day they didn't ask for themselves and ten in all, for each person across agents and workspaces, under one
  lock. From 22:00 to 8:00 on their clock, one urgent ring and none for somebody else. Only what rang counts. One run
  calls and writes to five people at most (`dmsSpent`), and the same agent trying the same matter again is told so, its
  words not written a second time.
- **"Don't call me for this"** (`closeAgentCall`, `PUT /calls/{callId}/agent-call`), pressed by the person called on what
  the call left in the conversation, closes the matter for good, for any agent. Its message or its routine never rings
  again, whatever is quoted: only their own Undo there opens it, asking the agent doesn't, and the agent is told so with
  the day of that call. The same reason (`signatureOf`) come up in other work isn't rung for either, unless they ask for
  a call then. The server knows a reason again only in the same words, numbers aside ("Invoice 12 is overdue" closes
  invoice 13 too), so `call_person` also lists the agent what whoever it works for closed of its own calls, never to call
  about in other words: only in their own conversation with it, and never for work asked in an outside meeting, whose
  answer others hear. Whoever else asks it to call them is told only that it can't be now. What it calls to say is left as
  a message.
  `meta.agentCall` (whom, why, closed or not) is on that message, on the recap of a call they answered, or, where too
  little was said for a recap, on one quiet line of that call's own (`call_answered`, `writeAnsweredLine`), nobody's
  words as a missed call's. `agent_call.updated` tells their other devices.
- **The agent comes in first**, and the ring starts after that, so an answer never meets silence. Before it no app lists
  the call. It speaks on its own AI alone: with none for that person now, or no voice time left, or not in within 30 s, or
  nothing of theirs that can ring, it doesn't ring, and what it had to say is left as a message, told as any it sends.
  The same when, by the time it is in, they left the workspace, turned such calls off or are in another call.
- **Its first words** are the message it called with, given to the voice service once, by a `call.say` job queued as the
  person's device takes the agent's voice (its media `answer`: at `open` it hears nothing yet), or as the agent comes in
  to someone who is there. What is under a line of `---` is written instead, and all of it if the call can't say it. The
  job may run again after a restart: words the service may have had are never given again, only written, and once.
- **The end.** Its people alone keep such a call going, and an agent gone before its first words, or out of voice time
  while it rings, ends it. Missed or declined, it ends and leaves one ordinary message of the agent's with those words
  and `meta.callMissed` (`from` the agent, `how`, `reason`, their own `words`), so an app from before it shows what the
  agent wanted. It notifies nobody: a missed call has its notice, and a decline was seen.
- **Who calls** is an agent in `call.ring`, `call.ringing`, `GET /calls/ringing`, the pushes and the missed call. `reason`
  is optional there, in the person's language, written for a locked screen, and is those pushes' text.

**Being called.** Nobody looks in a call before they can hear it. Someone called and not in yet, a person or an agent,
rings on every device in it: their tile, their line in the people list, and nowhere counted. `callSeats`
(`packages/client/src/lib/call-seat.ts`) decides it once for the web and the phone, from the call's participants and who
the media room has: `calling`, `connecting` (an agent that placed the call itself), `back` (was in, its connection
coming back: Reconnecting, never ringing) or `in`. `joinedAt` is when someone was first in it, kept over a new
connection and cleared when they are called anew; `startedBy` is who placed the call. A direct call says Ringing where
its clock goes, and its clock runs from the first pickup; a channel's runs from its start. An agent the service gives up
on before it was ever in is `missed`, and a direct call left with nobody to answer ends there. One the service says
nothing more of is given up on by the calls' sweep after `AGENT_RING_MS`, so nobody rings for ever. A call that
ends as nobody answered says who didn't pick up, with Call again (`whoDidNotPickUp`). A guest of a direct call (below) is
called, counted and starts its clock as anyone, and is named there when their silence ended the call; one taken out while
they rang isn't. An agent whose connection is made again as a guest comes in is `back`, and keeps its `joinedAt`.

**Agents.** Bringing an agent into a call follows the rules of talking to it there: its audience, `talk_to_agents`,
and `dm_agents` in a DM. An agent that isn't in the channel joins it only for someone who may place it there (else
403 `call.agent_not_member`). The service answers whether the agent is in or on its way (its machines'
live limit); the apps show it ringing, never a full call. Each agent gets one voice for every language, picked by the service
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
(`POST /api/voice/v1/who`): the turn, the last lines said, the agents (name, role) and the people.
The agents' own AI decides (below). Where the switch leaves the workspace out, `VOICE_WHO_MODEL`
picks the model: `reply` (the default), the calls' reply model (the server's own, else the workspace's small model)
asked for a short JSON list of agents, with no structured output and the least thinking the model allows (a model that
can't turn thinking off gets room to think before the JSON), the instructions and the call's agents and people first
as a cached prefix and the turn after it; or `router`, opt-in, the router's calibrated judge as one choice, which needs
a calibrated router on the server. Both read the same
rules and examples (`calls/who.ts`): a follow-up goes to the agent that just spoke when it doubts, corrects, decides,
approves or answers it; misheard names, nicknames and roles count as names; a line naming a person is for that person;
pronouns refer back; opening a standup is said to the people; "A, ask B" has both answer aloud, A first; a line to
any agent gets exactly one; "go on" right after an agent spoke gives it the floor; a request people make of each other
is theirs; a line that names an agent of the call and gives it something to do is for that agent, also when it sounds
like an aside; a line said to a name that isn't in the call is for nobody. Recorded as usage kind `router` with the workspace and the agent the service expected, within the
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
which the agent's own AI writes (below), streamed back as NDJSON and recorded as usage kind `voice` with the workspace
and the agent. In a call the agent is the whole agent, as a thread of its conversation: what it can't answer from what
it sees, it hands to its own run.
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
other wait or a failure is a short line in the language of who asked, and a stopped run says nothing. The last thing a
run wrote as it stopped on a person comes before that line, so the call hears why. A run that waits only for a person
to hand back its desktop needs nothing from them, and says no such line. Each ends the
`working` state the agent shows from the handoff on.

Work that parks for long on its plan's limit, its budget, its computer or its provider (`longWaitOf`; not a line for
room, a computer just gone or waking, or anything over within 90 seconds) is told to the call too: `call.wait` says once
per ask and thing it waits on, in the person's language, what that is and when it goes on (their own time zone, else how
long). A wait nothing but a person ends (signed out, its AI switched off there) points to the chat instead. An ask
that joins a run parked so is told the same. The agent stops showing it works, a screen its work opened leaves the tile,
and both come back when the run goes on. Until then the talker's notes on each `/reply`, and `agent.workWaits` in the
context, say why and until when, so it promises nothing. An ask never joins a run parked for the chat or for another
call: its own run is answered in this one.

**One piece of work at a time.** An agent has one browser, on a screen the call watches, so its runs for one call never
work side by side. An ask of the person a run already works for joins it, handed to its turn live as a message sent to
it. An ask of anyone else never does, for each run acts with its asker's rights: it waits for that run's end
(`afterMessageIds`), the call hears so in the language of who asked (`call.spoken.inTurn`), and it then gets a run of
its own. A run parked on a question or for long lets it go at once, and goes on later only once the agent's other run
for the call is over. "Stop" drops what the person asked and still waits, never someone else's work.

**Work that goes on through other agents.** An agent that asks a colleague ends its run and is woken by the reply. That
run still speaks in the call while the agent is in it (`callAskBehind` follows the reply back to the ask, in the same
conversation), and in an outside meeting only for the member who asked it there. An answer
already kept out of the chat for the call is posted when the call ends first.

**The call's chat, for the voice.** The service gets the last messages as it brings an agent in (`recentChat`). What is
written after that rides, with who wrote it and when, in the notes the server adds to each spoken answer: at most 10
messages of 500 characters, one query per answer and none per line heard. They start a minute before the agent joined,
for the service reads `recentChat` while it is still connecting. An app's post is in neither: anyone outside may have
written it. The service needs to know nothing of the notes.

Told to stop, the service moves `stop_work` (`/control`), which stops the runs that call's asks started as the person who spoke
would from the app (`cancelRun`), and drops what they asked and the agent hadn't read. A run may call someone into the
call (`invite_to_call`), only as the person who asked for it in their own words and with their permissions; someone in
the call already is left as they are and said to be there. An agent in a live call changes its
own voice when asked (`set_call_voice`, saved as chosen), and its answer comes in the new voice. It is saved for every
call, so only when whoever asked may change the agent. Short written answers go in as the agent's own line (`/chat`).

**Its own AI.** An agent speaks on the AI a message of the same person would get (`voiceAi`, `calls/voice-ai.ts`): the
plan it thinks with, through its CLI on its computer, or the workspace's key. It never runs on the server's key, and a
plan never leaves its computer.

- **Whose plan.** `resolveBrain` with the speaker as its person. A line with no speaker is from who brought the agent,
  one of an outside meeting from who sent it. A plan that doesn't answer the speaker gives way to the next account that
  does, for them only. At its limit, signed out or on hold the next account takes the same line and keeps the call, then
  the workspace's key where it chose that. Someone outside the agent's audience is not answered.
- **Which model.** The one chosen, else the everyday one, never a judge's pick, at the lowest effort.
- **On a computer** (`VOICE_BRAIN_PROTOCOL`): a `brain.turn` with `voice` and `permissions.mode: "chat"`, so with no
  tools, straight through `hub.call`: a voice can't wait for a computer that dropped. Claude Code keeps one process per
  call, agent and account, opened by `POST /warm` once the service has the prompt and closed by the same with `end`.
  The other CLIs start at each answer.
- **On a key:** `gateway.stream` with `ownKeyOnly`, so the platform's key is never used. The agent's budget and the
  person's limit hold, as for its runs.
- **Deadlines** are the server's: 5 seconds to the first word on an open process, 8 on one that starts, 15 for a CLI that
  starts each time, 3 between words, 2,400 characters. Before a word there is one more try at most, the first one
  stopped before it. After one, nothing else goes on with that answer.
- **When it can't answer**, `/reply` refuses before any word with 409 `call.ai`: why (`ai`), the line to say (`say`) and
  whether it is for the speaker alone (`forYou`). `call_participants.ai` shows it to the call, with `people` when only
  some can't be answered. It is looked at as an agent or a person joins, at a refusal and every 15 seconds while
  something is wrong (`call.ai` job). No word in time shows only after two in a row, until the next good answer. In a
  meeting held elsewhere the line gives no reason: who sent the agent hears it. A computer this server runs
  (`managed`, `host`) whose program is too old for calls updates itself: it is getting ready, looked at every 5 seconds
  for its first 3 minutes. `/who` leaves out an agent that can't
  answer the speaker unless the line names it.
- **The recap** is written the same way (`writeOnOwnAi`): on the AI of the call's agents in turn, for who brought each,
  then for whom it answered, then for whoever was there with it. The right hand skips the last: it thinks on each
  person's own plan, and someone who never asked it anything doesn't pay for its recap. On a computer it is one locked turn with
  `voice` in a process of its own, closed after, and its JSON is checked here and asked for once more when it isn't the
  card's. A CLI that takes its prompt as one argument (Cursor, Antigravity, Grok) reads a long call in parts, a turn
  each, and the card holds what every part gave. A limit that resets, a computer away or getting ready is waited for up
  to 6 hours, looked at every tenth of the wait so far (`BusyJobError`), whatever another agent's AI did meanwhile. When
  nobody's AI can, the card is `failed` with `ai`, and the apps say why and offer to connect one while there is none.
  Usage is kind `voice`.
- **Who answers next** is decided the same way (`decideOnOwnAi`), on the first agent to have joined whose AI answers at
  once: the workspace's key, on its small model, or a plan whose CLI's process stays open, on its everyday model, in a
  process apart from those that speak and only where the plan serves who brought that agent. When none can now, as when
  the processes that speak take all the room there is, or the one asked refuses, a rule picks: the agent the line names,
  else the one whose words came last, else the only one there, else nobody. The agent's seat shows nothing of it. Usage
  is kind `voice`. Any process of the server may be asked, and each remembers only what it opened itself. So the one told
  that an agent left tells the others (`shareCallAgents`), and closes the session that decides by its id too, in case
  whoever opened it stopped since. That id is found from the AI the agent has as it leaves: where that changed since, as
  when its account was signed out, the computer's 10 idle minutes close it. And the computer, which alone knows of all of
  them, never closes a process that speaks for one that decides (`yields`): it refuses that one, and the rule picks. When
  one that speaks needs a place, the one that decides goes first, in the middle of a decision too. A computer whose
  program is from before that (`VOICE_YIELDS_PROTOCOL`) is never asked to decide. Workers leave the `call.ai` job to the
  app.
- **Never the server's key.** With the switch on, no answer an agent says in a call, nor its recap, nor who answers next,
  uses `VOICE_REPLY_*`,
  `VOICE_TALK_MODEL` or a platform credential, after an error either. An agent with no AI says so. The same holds for the
  run that work asked for out loud starts (`call_ask`), whose answer is spoken: its model calls get `ownKeysOnly`, for
  the brain's choice, its fallback and the answer, while any other run of the agent keeps the chat's rules.
- **The switch.** Where the voice service's configuration has `ownAiOrgs` and it leaves a workspace out, or has no such
  list, its agents answer, and who answers is decided, on the calls' own model or the workspace's small one,
  as below, never against their budget. One
  that couldn't be read since the server started puts everyone on their own AI. A recap waits for it to be read instead,
  up to the same 6 hours: what it finds then is for good.

**The calls' own model.** For who answers each turn, the recap and the spoken answers of a workspace the switch
leaves out. A workspace signed in with a plan instead of an API key has no small model to answer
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
(`callMediaStep`), which a short drop stays on through the service's presence window (30 s with nothing heard of a
device). A device let go that way, because it slept or its app was paused, learns it from its next step and joins anew
by itself, its microphone as it was. Core tells it which it is, as silence alone says nothing: the seat's `dropped` is
set only by the service's word, never by a Leave or a removal, and answers `call.media_gone` where those answer
`call.not_in`, which ends the call there. The seat also keeps its device's session (`media_sessions`): a device whose
seat another one took while it was silent is told `call.media_replaced`, even once the person left on that other one. So
only one nobody took out, left or replaced comes back. After a pause longer than a reconnect goes on for (two
minutes) it says "Couldn't reconnect" and the person chooses: no microphone opens by itself that long after. Core holds
to that for an app from before all this, which joins anew at any `call.media_gone`: past that time it answers
`call.not_in`, with `dropped` in its details for the app that knows it. Closing
that leaves a seat their other device holds alone. While a device gives its seat up or asks for one, the lists of calls
still have the person the other way: every answer passes `my-seat.ts` (`packages/client/src/calls`) on its way into the
web's and the phone's caches, which leaves that seat out until the server answers, so nothing reads it as another
device's. A leave with no answer is told again for up to two minutes, by when the server has dropped the seat by itself,
with how long ago the person left (`ago`): a seat a device of theirs took since stays. On the phone a join whose answer was
lost gives back the seat the server may have kept for it the same way. A server from before `ago` takes it as a plain leave.
Two or more people stay connected in silence. The apps' activity pings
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

**Who sees an agent's shared screen.** Everyone in the call, a guest too. With no right to that computer, a person
watches its desktop exactly while they are `in` a live call where the agent is `in` with `screen_on` (`watchesInCall`,
asked by `streamAccess` and the desktop's status, so older apps get it as they are). Watch only: control, the terminal,
the files, the pictures and the browser's own view stay refused, and the status says `viaCall`, so the apps offer no way
into the computer. The server closes the open stream within about two seconds of any of it ending
(`STREAM_LIMITS.callRecheckMs`), and the tile goes back to the face. While the agent has work under way in a confidential
thread on that screen, they see the face; work of other conversations hides nothing. Of the right hand they see only the
place its work in that conversation is on: a guest of someone's own conversation with it sees neither. The recording
sees what the call's people see, its stricter rules below unchanged. An outside meeting's call gives nobody anything,
and the screen shown to one still needs the right of the person who allowed it. A desktop takes 50 viewers at once
(`STREAM_LIMITS.viewersPerDesktop`, 12 on a computer not updated since). Past that, someone who watches only through the
call gives their place to the recording and to whoever has a right to that computer, and their tile tries again by itself.
Who has the agent's browser but not its whole computer keeps it: their status stays `browser_only`, with `available`
for the tile.

**Taking control in a call.** A person in the call who may control an agent's desktop (ADR 0058 §4, unchanged) takes it
with `callId` (`POST …/desktop/takeover`); `browser_handoffs.call_id` keeps it. Meanwhile the people in that call who watch
that desktop go on watching, and so does the call's recording (`seesControl`); everyone else's view closes
with 4409, as for a control taken outside a call, which stays private to the person even inside one. A person's own seat
of the right hand is never shared. Help the agent asked for in its browser, on that same window, is given from here too,
shared. The agent's tools wait as for any control, which the call is told in no line; its talker's notes and the other
agents' say who is in control (`controlNote`). Its screen stays on its tile (`call.screen_off` waits for the hand back),
and asked for meanwhile it shows as it is: no browser opens over what the person does there. While
one person has it, someone else in the call who may control that desktop takes it over from them with `from`, the person
it is taken from: the same handoff changes hands in one step, so there is never a second one and the agent goes on
waiting. Anyone else, or a `from` who no longer has it, gets the 409 of a control in use. Whoever had it is told who
has it now. The control is handed back by itself when the person leaves, the agent leaves or the call ends; a dropped connection keeps it
for the 2 minutes of grace. The call's view names the person (`controlledBy`). Where they point travels as a `pointer`
text frame on their control stream (shares of the screen, at most one move and one click every 50 ms), which the server
never passes to the computer: the others watching get it as `call.desktop.pointer`. Apps send it only when the takeover's
answer carries `callId`: an older server closes the stream on a text frame.

On the web the shown desktop is driven on its own tile: Take control sits in the band under the picture and in the tile's
menu, one click, and Hand back takes its place. While a person drives, that tile holds the main place on their page and
every key is the computer's, Esc too (in full screen through the Keyboard Lock). The small window, the popped-out one and
the recording's view only watch. Everyone else sees who is in control on the tile and that person's named pointer (on a
small tile, that person's face and an arrow with no name). An app
offers it only when the call's view carries `controlledBy`, which an older server leaves out. The phone opens the
computer from the call with its `callId` and takes control there, from another person in the call too, by its button
alone (a tap on the screen never takes it from someone); its tiles show who is in control, with no pointer yet.

**Taking an agent's screen off the call.** Anyone in the call may, from its tile's menu (`DELETE
…/calls/{callId}/agents/{agentId}/screen`), as its camera: the seat keeps `screen_by = stopped`, so its work going on
doesn't bring it back and only someone asking to see it does. A control taken there is handed back. Nothing asks the
computer, so a frozen one is no obstacle.

**What takes the main place.** A person's shared screen at once; an agent's only once its picture is up, waiting on its
own tile until then (the phone's tiles draw no screen: there it opens out of sight). The recording films a screen or a
live file at the page's whole height, with the call's name, the people and the captions in a column beside it, and only
captions that fit whole. It leaves an agent's screen out, its face in its place, while the agent has work under way
that is neither this conversation's nor asked in the call, or any in a confidential thread: the video goes to everyone
who reads the conversation. That is checked every two seconds, and the screen comes back once such work ends.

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
with 40 words or more, the `call.recap` job (quick lane, once per call) sums it up on an agent's own AI, or on the
workspace's summary model where the switch leaves it out, and the right hand posts one card in the conversation
(`meta.callRecap`: action items with owners first, then decisions and the call's parts). Each names the time of the line it comes from, as the transcript shows it: the server
turns it into that line's start for the parts, and drops an item or decision whose time is no line's. Something said and taken back, or said as a joke, is neither. "Make tasks" makes one task per item in that conversation, its owner assigned,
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
- **Who is ours.** A meeting is one member of the call (`u:meet_<id>`) that sends sound and hears agents; the people in
  it are its tiles (`seat_people`, `call_meetings.people`), and a line names the one that was lit (`by`). A tile is a
  member's only when Google says so (`MeetingProof`). A name is no proof, typed, shown, said or written in the meeting's
  chat, nor is an account's picture: anyone can have them, and they stop nobody either. Nobody is asked who they are.
- **How Google says it.** On Google Meet a tile's own id ends in a number (`session`), and so does the name of one of the
  device sessions Google's Meet API lists under a participant, each with the id of its Google account.
  `readAccounts` (`meeting-google.ts`) lists who is signed in there (`google-meet.ts`, as `MEETING_GOOGLE_ADDRESS`
  through `MEETING_GOOGLE_KEY`), asks for the devices only of accounts that are a member's of that workspace, and joins
  the two by the number. An account two of its members have is nobody's. Google is asked as a tile with a number comes,
  after 1, 3 and 8 seconds while one has no answer, and once more, at most every 3 seconds, as somebody unknown asks for
  something of the workspace: that ask waits up to 2 seconds, so a member never asks twice. The log has counts and
  Google's status, never an id, a name, an address or Google's words.
- **How long it holds.** While the tile stays: a number is never given again, so who comes back is asked of Google anew. It
  ends in the transaction that ends its reason (`unproveInMeetings`: the account unlinked, the membership over, the
  person blocked, a new password), and a reading under way reads whose the account is again under the same lock; what
  they had shown there goes and the work they asked for there stops (`meeting.unproven`). A reading that fails gives
  nothing and takes nothing. It needs a voice service that never gives a tile's key again and leaves out `by` on a line
  two people spoke in (`fresh` in its list). On Teams, with a voice service that sends no number, or without the key,
  nobody is recognised.
- **Which account.** The one they sign in with, or one they connect once for all their workspaces (`/me/meeting-google`,
  `google-link.ts`): any Google account, kept on `users` as its id and address, with no token. It is never a way to sign
  in and never a row of `accounts`. It is refused when somebody they share a workspace with signs in with it or
  connected it. Its sign-in uses the server's own Google app, whose one return address for this is the connectors'
  callback, with a state for one use by who started it; the "linked" email undoes it for 7 days, whichever account was
  connected in its place since.
- **After it.** When somebody nobody recognised was refused something of the workspace in a Google Meet, aloud or in its
  chat, one yes is kept, on their tile where there is one (`told`, `people.asked`), never what or how often. For a week
  the card it left (its recap, else its own) offers to connect Google to each member who reads it, may ask Lodi and isn't
  known to it, unless whoever was refused was recognised later there. Only the server says to whom and on which card
  (`/me/meeting-google/offer`), and connecting opens nothing of a meeting that is over. On Teams everyone hears that
  nobody can be told apart there, and the card says so until it ends.
- **Each speaker's own rights.** A member gets there what they would in the app: they hear the workspace's own context
  (`memberPart`), and the conversation Lodi was sent from only when they read it. What they ask starts work as them, with
  the lines said before it and the voice's own reading of the ask, both as other people's words: a stranger's may be in
  them. When they don't read that conversation, the work goes to their own chat with Lodi, in a thread for that meeting
  (`askPlace`), and its run reads that thread alone (`refs.apart`), since everyone there hears its answer.
- **Everyone else has nothing.** A stranger, a colleague nothing proves yet and whoever has a colleague's name are
  treated alike. A line of theirs that asks for work, a screen, a file or a camera is refused with the same words
  (`refuseOutsider`) before anything is looked up, so the answer never tells whether there is any, nor whether that name
  is one of ours. Where Google can say who people are, a tile's first refusal adds how a colleague is known. Nobody else
  is told, and no one is asked to allow it. A line with no tile (typed in the meeting's chat, or said by someone who
  left as it was heard) is nobody's, even with one member alone there. Said aloud, whoever it was is asked to say it
  again, twice in a row at most, then hears the same refusal (`asksAgain`). A member's turn and everyone else's never
  share a process: one remembers what it was told (`VoiceStanding`). What everyone may hear is the first name of who
  sent Lodi, their language, and the words and files named for that meeting (`outsideContext`).
- **Silent by default.** It comes in with its microphone and camera off, writes one line in the meeting's own chat
  (`call.outside.hello`, in the sender's language: an AI, who sent it, that it hears and sums up, how to call it and send
  it away) and speaks only when someone there calls it. Its camera goes on when a member there asks for it, or
  someone who watches turns it on from the call. Told to go (`agent_state` with
  `asked_to_leave`), it leaves the meeting, not only the call.
- **What comes back.** The meeting hears the answer of work asked there, only while Lodi is in and the tile of who
  asked is still there and theirs, and the conversation it ran in keeps it. An answer that holds what only the member
  may see is not said (`inApp`), nor is what the work waits on, what stopped it or why it failed: that stays with who
  asked, where they asked from or in their own chat. An approval waits there as any other: a yes said aloud is none.
  Words the sender types for Lodi to say there are said (`say_in_meeting`), and an agent working for someone there may
  write in the meeting's own chat (`write_in_meeting`), as itself. Work that goes on from an ask in a later run acts on
  no meeting: nobody there hears it.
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
- **On the workspace's own calendar.** An event is held as a call in a channel (`calendar_events.call`), or in an outside
  meeting when its place holds a Meet or Teams link. The guest list is the permission: Lodi, a guest of an event with
  such a link, goes to it at each start, and the agents who are guests of a call come once a person is in it, from five
  minutes before the event until its end. Both go with the rights of who invited them, or last changed where the event is
  held (`calendar_attendees.added_by_id`), through `startMeeting` and `inviteAgent`, so nothing is allowed that this
  person asking would be refused. Nothing is scheduled ahead: each minute (`calendar.joins`), and when a person comes
  into a channel's call that has such an event, the calendar is read as it is then. A moved, deleted or repeating event
  needs no care of its own, and a server that was down joins what still runs. `joined_at` is taken before Lodi goes, so it
  goes once a date; in a call, any trace of the agent is its turn taken. An agent never adds itself: a proposal brings
  only the agents its card names, and the card shows the platform, never the link.
- **From an outside chat.** Where a card can't show (the conversation is on a linked chat app), each change is a line
  there (`tellSurfaceMeeting`).
- **Shown.** The meeting sees one thing at a time on Lodi's shared window: a live file, or an agent's screen, watch only
  (`shown_file_id`, `shown_agent_id`). Someone who writes in the conversation shows it (`show_in_meeting`), or a member
  there asks for it, each with their own rights (`may_show`): a file only as who could give it a public link, a screen
  only as who may watch it, asked again every two seconds. What a member asked for there goes as soon as no tile is
  theirs. The page's secret opens that one screen while it is shown.
  While the agent's work in a conversation that person doesn't read runs or waits on someone, or someone controls the
  screen, the window says so in place of it. A screen shows whatever is on it, its browser's other tabs hidden as in any
  call where its computer can hide them, and never an empty desktop: its browser opens first, or nothing is shown. The
  right hand's is the one of the place it works in for who asked. The page is no person's view: it closes the moment
  anyone takes that control, from a call too.
- **What is said there** stays in the transcript under the name of its tile (`call_utterances.speaker_name`), a member's
  under their own name here, and the recap names who else was there and is marked as outside content. An agent working
  for someone who asked there reads that call's transcript (`read_call_transcript`), whichever conversation the work is
  in.
- **Limits.** One Lodi a meeting, across workspaces (the voice service compares the link's `key`), three meetings at once
  and twenty a day for a workspace. A Meet link Lodi was let into for one workspace is refused to every other for 90 days
  (`other_workspace_before`): its host's yes was not for them.
- **The address** is stored encrypted with the meeting, never in a card, an event, an error or a log, and erased at the
  end; after an end nobody decided (nobody answered, the connection dropped) it is kept an hour, for its sender to ask
  again. The message it was sent in and the stored request of a yes it waited for keep it as sent.

**Guests of a direct call.** Anyone of the workspace who may post can be rung into a DM's live call by the people of that
DM, and joins as its guest (`call_participants.guest`). They get the call itself and nothing of the conversation, then or
after: `callFor` stays the rule of whoever reads the conversation, so a route nobody thought of refuses them, and only what
the call needs takes `callHere`. They never subscribe to the conversation: the call's events reach them on their own topic,
as a view with no file they can't open and nobody who didn't come or left (`startedBy` included). Bringing people or agents, removing an agent and
recording stay with the conversation's people, any of whom takes a guest out. One taken out stays a guest until the media
server has let them go, and is there as before if it couldn't. Whoever is taken out, guest or not, is told on their own
topic (`call.ring_ended`, `removed`): the call answers a guest without a seat the same as after its end. Whoever has no right
to a seat any more gets none from a late event of the media server: their session is let go.

An agent can't be asked to be discreet, so it isn't given what it shouldn't say. As a guest comes in, `calls.fresh_at` is
set and the voice service makes every agent there forget what it knew, before the join is answered; one that can't
(`guests` absent from its config) takes no guests. One back within two minutes of a drop finds them as they were; one who
pressed Leave, or never arrived, makes them forget again. While a guest is there, the agent's context and notes hold no
chat, title or parked work. What a guest asks runs in their own DM with that agent, by the rules of writing to it there, and so with
their reach. Work asked before they came answers in the conversation, and the call hears only that it did.

**Pace.** `agents.call_pace` (slower, normal, faster) is how fast an agent speaks, changed by whoever edits it, on its page or
by asking it. Asked by someone who may not, it holds for that call alone.

**Where a call sounds on a phone** (`apps/mobile/src/features/calls/audio-route.ts`, its rules in `sound-rules.ts`).
What is connected comes first, and the sound follows what is connected or taken away during the call. The call library
alone chooses the output (its audio session owns the phone's audio mode), and `modules/call-audio` reads back where the
sound really is: a button shows that, never what was pressed. The app's own short sounds play as part of the call on
Android, so at the ear they stay there.

With nothing connected, a ring answered or a person called starts at the ear, a channel's call (joined from its page, the
phone in the hand) and any call on a tablet on the loudspeaker. My camera or something opened full size takes it from the
ear to the loudspeaker, unless the person chose where it sounds. At the ear the screen goes dark while something is close
to it. A call that drops keeps its audio session until it is back or gives up, so the sound never leaves the ear, nor
does the person's music start, in between.

A phone call answered in the middle puts this one on hold (`CallSession.onHold`): my microphone is off for everyone and
no voice or sound of this call plays, until the phone call ends and all is as it was. Android's own audio mode says it
(asked every second before version 12, which tells nobody of a change). An iPhone says only that something took the
audio, so there a ringing phone, an alarm or Siri holds the call too, for as long as they sound.

**Realtime.** A call's roster goes only on its conversation's topic (`call.started`, `call.updated`, `call.ended`),
where every subscriber passed the access check; rings on the callee's own topics; and the sidebar's lists hear an
id-free `calls.changed`.

## Consequences

- A server without a voice service shows nothing of calls, and every route about them refuses.
- Deleting a conversation ends its live call and deletes its calls; deleting an account deletes what that person
  said in calls; deleting a workspace deletes everything.
- The adapter (`voice-service.ts`) and the bridge's OpenAPI document are the whole contract between the two parts: a
  voice service of one's own can be written against them.
