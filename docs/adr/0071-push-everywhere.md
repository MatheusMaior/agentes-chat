# 0071. Push in browsers: Web Push with the server's own key

- Status: Proposed
- Date: 2026-10-27
- Code: `packages/adapters/src/web-push.ts`, `packages/engine/src/push.ts`, `packages/engine/src/web-push.ts`, `apps/server/src/routes/app/push.ts`, `apps/server/src/start.ts` (`webPushSender`), `apps/web/public/sw.js`, `apps/web/src/lib/web-push.ts`, `apps/web/src/lib/push-open.ts`; the island (§9): `packages/client/src/lib/island.ts`, `apps/web/src/components/NoticeIsland.tsx`, `apps/mobile/src/features/island/NoticeIsland.tsx`
- Extends: ADR 0035 §4

## Context

ADR 0035 gave the phone app push through the Expo Push API. Browsers get nothing while the tab is closed. The desktop app already shows its own notifications through its realtime connection while it runs, even with its window closed (ADR 0066), so it doesn't need push. The self-hosted server must keep working with nothing but Postgres and no account anywhere.

Phone push changes (sending straight to Firebase and Apple, a push relay for self-hosted servers, sealed phone pushes, taking phone notifications down when read elsewhere) are left for a later revision of this record.

## Decision

1. **Browsers use Web Push (RFC 8030) with VAPID (RFC 8292).** The server makes its own P-256 key pair the first time it needs one and keeps it in `instance_push`, the private key sealed with the installation's key. `WEB_PUSH_VAPID_PUBLIC_KEY` and `WEB_PUSH_VAPID_PRIVATE_KEY` pin a pair (the server refuses to start with halves of two pairs); `WEB_PUSH=off` turns it off. No account with any push service is needed: Chrome, Firefox, Edge and Safari accept this standard as it is. The payload is encrypted to the browser (RFC 8291), so the browser's push service sees only ciphertext; browsers always get the full text.
   - **The contact is one push services take.** The JWT's `sub` is `PUBLIC_URL` when it is https on a public name, else `mailto:` the `EMAIL_FROM` address when its domain is public, else the project's site: never `http:` or a local name (`localhost`, a LAN name), which push services refuse, so a server tried on one computer or reached over Tailscale still gets its pushes through.
   - **A stored key is replaced only when it can never be opened** (another `AGENTES_SECRET`: the local key fails to authenticate it). A key service that doesn't answer, or a key wrapper the process lacks, is an error to retry; a pair another server made in the last 10 minutes is never replaced either, so two servers with different secrets can't take turns wiping every subscription. Each process re-reads the row every minute, so all of them sign with the same pair.
2. **A browser is a push device like a phone.** `push_devices.platform` gains `web`; the subscription's endpoint is the `token` and its keys go in `web_keys`. The same route registers it, `POST /api/app/push/devices/forget` forgets it (the endpoint in the body: its encoded slashes in a path don't survive every proxy), and the same rule (`PUSH_KINDS`, `pushWorthy`, once per group) decides what pushes. A 404 or 410 from the push service deletes the subscription. A 401 or 403 (the signature refused) keeps it: a subscription made for a replaced key answers so, but so does every subscription when the server's own key or contact is wrong, and deleting on it would wipe every browser over a setting; the server logs it, and the page subscribes again with a new key on its next load. Endpoints on our own network are refused and dropped, as for every address a person gives the server; DNS that doesn't answer is a failure to retry, never a reason to drop one. The page's service worker (`/sw.js`) only shows notifications and opens them; it caches nothing.
3. **The page asks once, on a click.** "Notifications in this browser" is a switch in the account menu, next to the theme, the language and the sounds. Since nobody finds a switch they aren't looking for, a dialog of ours comes first, as the phone app's sheet does (`WebPushAsk`, rules shared in `@agenteschat/client/lib/push-offer`): three example notifications, "Ativar avisos" (the browser's prompt, from that click) and "Agora não", opened by itself once when the workspace has agents and once more at the first request waiting on the person, never over someone typing nor in a focused flow (the web's home is a channel); using the switch ends it. A prompt the browser keeps quiet (Chrome's crossed-out bell) says where to allow it. Never the browser's prompt on load, never inside the desktop app (it has its own), and not in Safari on iPhone or iPad unless the site is installed (the phone app exists). The page refreshes its subscription on each load, so the server keeps it and moves it to whoever is signed in.
   - **A browser belongs to the session that turned it on** (`push_devices.session_id`, deleted with the session). Signing out there or everywhere, a password reset or the session running out stops its pushes, which matters on a computer people share; signing in there again subscribes it anew. Phones keep ADR 0035's rule until its revision.
4. **A click opens the notification itself.** The push carries the notification's id and its deep link data; a click opens it where the inbox would (`useNotificationOpener`), in an open tab of the app when there is one, else in a new one at the inbox.
5. **No push for what the person is looking at.** A push that isn't waiting on the person waits 45 seconds while they have the app open somewhere, and then goes only if it is still unread. What waits on them (an approval, a question) goes at once. This applies to phones too. While a window of the app is focused, the service worker shows the notification silently and closes it at once: a push that shows nothing makes Safari end the subscription and Chrome show its own notice.
6. **Read in the app, gone from the browser.** What is read, done or snoozed in an open tab closes the browser notifications it still shows for it; a page coming back to the foreground asks `POST /api/app/push/stale` with the ids it shows and takes down what it returns. The phone does the same with its tray for the server and account it is on; with the app closed, a notification stays until the app is opened. Nothing else empties the tray: the icon's number going to 0 takes down the number alone, since it counts one workspace, and a video closing takes down its own notification (`patches/expo-notifications`, `patches/expo-video`).
7. **An agent's answer tells the person who asked.** Asking an agent and closing the tab is the common case, and nothing told them it was done: its replies in a DM were "the conversation itself", and in a channel or thread nobody heard them. Now an agent's message to the person behind its run (`humanBehindRun`; not a routine's, not one they stopped, not when it mentions them) is an `agent_reply` notification, one per conversation (`agentReplyGroup`) that later answers merge into, so it pushes once until read, on phones, browsers and the desktop app. Reading the conversation resolves it (`markChannelRead`), and the web marks a conversation read only while its tab is in view, so an answer arriving in a background tab still pushes.
8. **Each person chooses what notifies them.** Notification kinds come in eight categories a person reads (`notice-prefs.ts`: waiting on you, agents' replies, mentions and DMs, threads, tasks, routines and missions, computers, reactions), each on or off per person in each workspace (`organization_members.notice_prefs`, only the categories changed are stored; the defaults are what pushed before: threads, tasks and reactions off). They decide the pushes to phones and browsers (`pushWorthy`) and the desktop app's banners (the realtime event's `alert`); the inbox keeps everything either way. Anything waiting on the person is `waiting`, whatever its kind. The web shows them in Configurações › Notificações, a "Você" group above the workspace's own sections, with where they arrive (this browser's switch, whether a phone gets them, the Mac app); the phone app in Você › Notificações, under its own switch (dimmed while it is off: they still decide the other devices); `GET`/`PUT /api/app/organizations/{orgId}/notification-prefs`.
9. **While the app is open, notifications show in the island.** Push is for when the app is away; in front of it the web showed only a toast for the budget, and the phone the system's banner, with nothing to do in it. Now what reaches the person (a `notification.upserted` they keep on, `alert`, point 8) shows in one dark pill at the top of the screen: over the work area on the web and in the desktop app, growing out of the camera's island on iPhones that have one (dropping from the top elsewhere). It has the face of whoever called and the line; resting the pointer on it or a tap opens it with the whole text and the answer right there: reply (`useNotificationReply`), an agent's suggested answers, "Revisar" for an approval (its dialog on the web, its sheet on the phone, where approving keeps its hold), "Abrir". What isn't waiting on the person leaves after 6.5 seconds (time stops while it is looked at or an answer is typed); what is (an approval, a question, a browser) shrinks and stays until decided. Swiping it up, or Esc, puts it away. The rules live in one place, `@agenteschat/client/lib/island` (`raisesIsland`, `createIsland`); each app draws it its own way.
   - **Nothing for the conversation on screen**, whether a channel, a DM or one of its threads (the web's `holdOnScreen`, the phone's `holdOpenConversation`): its message already shows there. On the web only a tab in view shows it; a tab in the background has the browser's notification (points 4 and 5).
   - **Whatever leaves the island stays in the inbox**, unread unless it was answered or opened there. What is read, done or snoozed elsewhere leaves it.
   - **On the phone it replaces the banner while the socket is live** (`setIslandOrg`, for the workspace on screen), so nothing shows twice; with the socket down the system's banner is still there.

## Consequences

- Browser push works on any self-hosted server with no setup and no third party besides the browser's own push service, which can't read it. That service sees the server's public key and its contact (point 1).
- Changing `AGENTES_SECRET` (or the pinned pair) makes a new key: push services refuse the old subscriptions until each page subscribes again on its next load; those never opened again go when their session ends.
- A browser where nobody opens the app while its session lasts (a week unused, Better Auth's default) stops getting pushes until someone signs in there again.
- A browser's notifications aren't taken down while no tab of the app is open; they are the next time one is.
- The desktop app's own notifications aren't taken down when read elsewhere.
- Home Screen installs use the web app manifest in [ADR 0249](0249-installable-web-app.md).
- Left for later: phone push without Expo and through a relay for self-hosted servers, sealed phone pushes, clearing a phone's tray while its app is closed.

## Amendment (2026-11-08): our ask waits for the first answer (§3)

ADR 0162: the web's dialog of examples is gone. Our ask is a card under the first answer from an agent the person
wrote to, then once more under the first request waiting on them, never on arrival and never on a billing hold.

## Amendment (2026-12-20): an answer in a thread waits for that thread (§7)

Reading a channel or DM (`markChannelRead`) resolves only the agent's answers outside its threads (`source.threadId`
null), as `readConversationNotifications` already reads only what was said there outside threads. An answer in a
thread stays in the inbox until that thread is opened (`markThreadRead`): the conversation's view doesn't show a
thread's replies, and the web marks the conversation read again on each reply in one of its threads, which closed the
answer before anyone saw it.

## Amendment (2026-12-07): what rings on an iPhone, and how pushes group

Every push to an iPhone played the default sound and lit the screen, a routine's failure the same as a question
waiting on the person, and each one added a line to the phone's list.

1. **News nobody has to act on comes quietly** (`pushIsQuiet`). Routines and missions, tasks, reactions and a plan
   whose reset isn't known go with `interruption-level: passive` and priority 5: into the notification list, with no
   sound, no banner and the screen left dark. What waits on the person, what was said to them (mentions, DMs, thread
   replies, an agent's answer), a request of theirs that failed, a computer joining the workspace and a device in use
   still ring. The categories the person turns on or off (§8) are unchanged.
2. **Grouped by conversation** (`pushGrouping`). `thread-id` is the thread, else the channel or DM, else the kind, so
   one conversation's pushes stack together in the list.
3. **An agent's answers replace each other.** `apns-collapse-id` is the conversation for an agent's answer, so the
   list holds its latest answer there instead of one line per answer; any other push takes its notification's id, so
   a reminder or a snooze's wake replaces that notification's earlier push.
4. **Through the relay.** `quiet`, `thread` and `collapseId` travel with an iPhone's message (ids of up to 64 letters,
   digits and `:._-`). A relay from before this drops them, and its pushes ring and stack as before. Android takes
   none of them.


## Amendment (2026-12-10): the sender's face, not the app's icon

A push from an agent or a person showed the app's icon, the same for every one of them: the person read the title to
know who it was from.

1. **Who it is from** (`pushFrom`, `PushMessage.from`). A phone's push whose title names its actor (an agent or a
   person) carries them: their id, `agent` or `person`, their name, and a person's photo when it lives at an outside
   address (a sign-in provider's; an upload is behind the session). A title that names nobody (a routine, a computer,
   a summary of what waits) carries none, and the push keeps the app's icon.
2. **The name is the title; the rest goes over the text** (`line`). The phones show the name as the title, so what
   the title said besides it ("Ana precisa da sua aprovação" → "Precisa da sua aprovação") goes as a line over the
   text, worded by the server in the device's language: the title without the name when it starts with it, else the
   whole title. A message (a DM, a mention, a thread reply, an agent's answer) speaks for itself and gets no line.
3. **iPhone: a communication notification.** The APNs payload carries `from` beside `body`, with `mutable-content`.
   The app's notification service extension (`apps/mobile/notification-service`, added by
   `plugins/with-notification-service.js`) finds the face, donates the message as an incoming `INSendMessageIntent`
   and updates the notification from it: the face takes the app icon's place, with the app's icon small in its corner.
   An agent's message is the conversation the share sheet already suggests for it (ADR 0213, `<workspace>/<agent>`);
   a person's has none, so the share sheet never offers a person it can't send to. The app has the Communication
   Notifications entitlement; the extension shares the app group with the app.
4. **Android: a conversation.** FCM's data message carries `from` as JSON. The app's receiver
   (`modules/push-faces`, ahead of expo-notifications' own by its intent filter's priority) builds expo-notifications'
   notification and turns it into a `MessagingStyle` one, the sender a `Person` with the face, backed by a long-lived
   shortcut per sender so Android shows it as a conversation, with the face in the app icon's place. Tapping it opens
   what it always opened.
5. **The faces are the app's.** The app writes them where both read them (`modules/push-faces`: the app group on
   iPhone, the app's files on Android): each agent's still face on its night sky, as the share sheet's, drawn again
   when its look changes, and each person's photo, read with the session. A face the app hasn't saved yet: a person's
   outside photo, else their initial on the app's neutral tile. Signing out deletes them.
6. **Through the relay.** `from` travels with both platforms' messages; the relay checks it (`pushFromOf`) and drops
   it, never the push, when it doesn't check out or the message would no longer fit in 4 KB. A relay from before
   this drops it, and its pushes keep the app's icon.

## Amendment (2026-12-15) for in-app notifications

In §9 the notification now starts as one line over a soft gradient at the top of the screen. The sender,
message and actions sit directly on that surface. The overlay follows the workspace theme and picks up a
little of the sender's colour for an agent.

Opening a notification used to move its edges. A pointer near the edge could leave the notification as
it opened and close it again. The preview and the expanded view now have the same width. Hovering over
the preview, activating it with the keyboard or tapping it reveals the message and actions below it.
The separate “View” action goes straight to the conversation. A long message with a destination can show
a short preview. Questions and their choices remain readable in full, scrolling when necessary.

On the web a lasting reminder and notifications over a tabbed header leave the header controls available.
On the phone the preview clears the camera, stays on one side of a fold and makes room for the keyboard
when expanded. Only a waiting reminder can shrink beside the camera.

## Amendment (2026-12-21): quiet while in a call

Someone in a live call (`call_participants.state` `in`) isn't interrupted by what isn't about that call: its
`notification.upserted` carries `alert: false` (no island, no desktop banner) and it queues no push. It still lands in
Activity and the counts. What is about the call's own channel, and what waits on them (an approval or a question),
reaches them as before (`notify`, `liveCallChannels`).

## Amendment (2026-12-22): quiet about an AI account while its page is open

§9's "nothing for the conversation on screen" takes in AI and usage. While that page is in front (on the phone an
account's own page and the steps that sign one in again too), an account that was signed out, that its provider holds or
that is at its limit shows no notice on the island, and one that was there leaves as the page opens: the account says it
in its own row, with its way out, and the notice covered the page's tabs. A sign-in that ends in days still shows, since
the row doesn't say it. The inbox keeps every one of them (`isOnScreen`, `island.opened`; web `holdOnScreen` in
`UsageTabs`, phone `useAiAccountsOnScreen`).

An account signed in again takes its notice away at once. `settleAccount` looks at the workspace on every change of an
account's state (`queueTeamWatch`), where it only did when a sign-in ended and the notice waited for the sweep's next
look, up to ten minutes.

## Amendment (2026-12-23): quiet for who asked through their own AI app (§7)

A person can connect an AI app (our MCP server, ADR 0119) that writes to agents in their name and reads the answers itself.
Each of those answers still pinged the person and marked the conversation unread, though nobody but the app waited for it.

1. **The mark.** As an agent's message is written, `askedByAppOf` (`app-asker.ts`) follows its run's chain to the
   message it roots in. When a connected app sent that one (`meta.via.kind` `app`), the message carries
   `meta.answersAppOf`, that person's id. Reads look at the mark and never walk a chain. Messages written before it stay
   as they were.
2. **What it silences, for that person alone.** No `agent_reply` nor `thread_reply`, so no push, and it never counts as
   unread: channels, DMs, threads, recents, "mark as unread", the live count (`ActivityLine.quietFor`, which reaches
   their devices as a line with `counts: false`) and the "New" line. Anyone else in the conversation hears and counts it
   as before. The message, the list's last line and its order don't change.
3. **What is never marked.** A message that mentions the person; anything they have to act on (a question, an approval,
   a secret request, a screen handed to them, a card with buttons, a card of options or a vote, a tool switched off, why an agent can't answer); a DM
   an agent sends for someone; a routine's result; an answer to a message from an outside chat (`via.kind` `surface`).
   Nor is an answer once the person themselves took part (`tookPart`), since it answers them too: what they wrote
   reached a run of the app's request (posted into it, or read by it later), whichever agent's run in the chain it is;
   they wrote in the thread the answer goes to, since the app's message; they answered a question of one of those runs;
   or what they wrote waited on the same run as the app's message (a run that ends unread hands both on to one that
   answers them together).

   *Changed 2026-12-25:* anything they wrote at the top level of the same channel or DM used to count as well, so one
   short message about something else brought back the pings of every request their app had in progress there: the end
   of a background work, another agent's answer to a hand-off, the agent's own later turn. What they write loose now
   starts a chain of its own, whose answers reach them because it roots in their words.
4. **An app's message passed on to a background work.** The follow-up of that work's end (`work_follow_up`) roots in the
   person whose words were passed on. When an app sent all of them, its notice says so (`refs.viaApp`) and what it
   answers is marked too; with one the person wrote among them, it is theirs to hear.

## Amendment (2026-12-23): which workspace a push is from

A phone hears every workspace its person is in (ADR 0154, ADR 0183), and nothing on a push said which one: "Ana Prado"
of the bakery and of the studio read the same.

1. **Only where there is more than one.** The push carries the workspace's name (`PushMessage.workspace`) when the
   person is in another workspace on this server, or when the device is signed in to another account or server, which
   the phone says as it registers (`elsewhere`, `push_devices.elsewhere`; a browser's other accounts say it for it).
   With a single workspace its name would only take room.
2. **iPhone: the subtitle**, between the title and the text (`aps.alert.subtitle`). The notification service extension
   leaves it where it is: iOS keeps it when it turns the push into the sender's message.
3. **Android: the title of the conversation.** FCM's data message carries the name as `subtitle`, which
   expo-notifications writes in the notification's header ("agentes.chat • Acme"), in every version of the app. Android
   leaves that header out of a conversation, so for a push from someone `modules/push-faces` titles the conversation
   with the workspace and puts the sender's name before what they said, as a group's messages read: "Acme" over
   "Ana: …", with Ana's face. The name and the workspace side by side in the title were tried on Android 15 and 16,
   in either order: with a long name or the notification open, Android cut one of the two. The shortcut behind the
   conversation, whose label Android shows as the title, is then one per sender and workspace. The sender travels in
   FCM's `sender`: `from`, as written above, is a key FCM refuses.
4. **Browser: at the end of the title** ("Ana mentioned you · Acme"): a browser's notification has nothing between the
   title and the text.
5. **Through the relay.** `workspace` travels with both platforms' messages and is checked (`pushWorkspaceOf`) and
   dropped alone when it doesn't check out, as `from` is. A relay from before this drops it.
6. **The other workspaces' faces.** The app saved the faces of the workspace on screen only, so a push from another one
   showed an initial until it was opened. Once a day, and when the list of workspaces changes, the app also reads the
   agents and people of the others, on every account and server signed in to, and saves their faces. It starts as soon as
   notifications are allowed, not at the launch after.

## Amendment (2026-12-23): an agent's @mention of a person means "I need you"

An @mention rings a phone, adds an inbox row and turns the badge red. Agents were told when to @mention another agent and
never when to @mention a person, and a routine's note to its own agent rang whoever it named. The rules, in order:

1. A person's own @mention always rings.
2. Questions, approvals, secret requests, screen hand-overs, reminders and `send_dm` ring through their own flows.
3. An agent's note to itself (`meta.notice`) rings nobody: it is stored without its handles (`forPeople`), a routine's
   (`routine_handoff`) too now, while the agent still reads them in `notice.text`. The apps don't count such a note as a
   mention of its reader (`mentionsReader`).
4. A person's handle an agent writes with its accents (`@João` for `@joao`) is that person's mention (`mentionsByName`).
   As written it mentioned nobody, or whoever holds the letters before the accent.
5. Any other @mention by an agent rings. The server never judges the text, so doubt rings.
6. Agents are told that the @ means "I need you" (`context.ts`, `hand_off`): what the person must decide or do, a problem
   they must know of, news they asked for, and work that waits on them whoever asked how it is going. A status that waits
   on nobody and a credit take their plain name. A routine reads the handles of who spoke where it reports.

No model judges a mention. A missed request costs far more than one ping too many, and a judge would silence some, delay
the ping and take back a red number already shown. `eval/behavior-cases.json` (`person-mention-*`) checks both sides of
rule 6; every case that needs the person must reach her in every run before those words change.

## Amendment (2026-12-24): agents' mentions, and the waiting approvals email (§8)

1. **Agents' mentions and DMs are a category of their own** (`agentMentions`, on by default), told by who wrote the
   notification (`noticeCategoryOf`), so a person can keep people's and quiet the agents'. A DM an agent sends for
   someone (`latest.onBehalfOf`) is that person's. What waits on the person stays `waiting`. Who had turned mentions
   off keeps hearing neither until they choose (`noticeCategoryOn`).
2. **The email about approvals still waiting is a choice too** (`waitingEmail`, on by default), kept with the others
   and read as the email is queued (`queueApprovalDigests`). The settings leave it out where the server sends no email.
   Each request in it reads as on its card, in the person's language (`approvalTitleIn`).
3. **Older phone apps** have no words for either, so `notification-prefs` lists them only for `all=1`. Without it,
   `mentions` turns the agents' with it: it is the only switch those apps have for both.

## Amendment (2026-12-26): every workspace's notifications, whichever one is open

A phone and a browser with no page in front heard every workspace of their person. An app that was open heard only the
workspace on screen: the desktop app notified nothing of the others, a tab in front closed their pushes as "the app
already shows this", and a phone app in front dropped their banner for the same reason, though nothing on screen told of
them.

1. **The push says it to the open apps too.** As `push.send` runs, someone in more than one workspace also gets
   `notice.elsewhere` on their own topic (`personTopic`), which every socket of theirs already listens to: the push's
   words in their language, the workspace's id and name, and the notification's id. So it obeys what the push obeys
   there: the kinds turned off, muted threads, what was read, done or snoozed, a live call there, a group told once. It
   goes at once, before the wait of §7, and never for a ring (`call.ring` says those). Someone with no device registered
   gets the job as well. No socket is opened per workspace.
2. **Checked as it is sent** (`workspaceOf`): someone no longer in the workspace, whose account is blocked or closed, or
   whose workspace is suspended, gets neither the event nor a push.
3. **Web and desktop** (`useNoticesElsewhere`). An app on another workspace shows it on the island and plays its sound.
   The desktop app notifies the system too while the window doesn't have the focus, with the workspace at the end of the
   title as a browser's push has it, and only of what it notifies of the open workspace (`NOTICE_KINDS` in
   `apps/web/src/lib/desktop.ts`, what waits on the person, and a phone of theirs in use, with its Stop): a reaction or
   a computer that connected is on the island alone, in either. The island's only opens it: replying and approving need
   that workspace's people and conversations. It leaves when its time is up also when it waits on the person, since this
   app isn't told when it is settled there. Its click opens that workspace's inbox at the notification, which goes on to
   where it happened. The app on that same workspace ignores the event, and a job that ran twice is told once (the
   notification's id and `at`, the row's time when the job was queued: a reply merged in between two tries changes the
   row's own). Desktop apps already installed take it as they are, with their limits (ADR 0265, addendum of the same
   day).
4. **Phone.** With the app in front, the push of another workspace keeps its banner, with no sound. The app ignores the
   event, so it shows once.
5. **A call ringing in another workspace** also calls from the desktop app's icon and notification, as one of the open
   workspace does. `call.ring` says whether the person takes such notifications there (`alert`): with "waiting on me"
   turned off, the app itself rings and the system is told nothing, as in the open workspace.

Not covered: another server, or another account on the same one, is still a count in the desktop app (ADR 0154). Someone
with browser push on and the desktop app open on one computer hears another workspace from both at once, since §7's wait
looks at the app open in the notification's own workspace. The number on the app's icon counts the open workspace.
