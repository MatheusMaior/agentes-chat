# 0160. The arrival after the onboarding, and feedback by email

- Status: Accepted. Amended 2026-11-16 (the addendum on support requests: a record that a member asked, and where their words are kept), 2026-11-26 (the welcome wizard in place of the beta notice), 2026-12-13 (what saving a key in Connect an AI came to is a screen of its own), 2026-12-17 (Send feedback in the person's menu, no Beta mark), 2026-12-21 (one look for every way to connect an AI: no stage, no plain dialog)
- Date: 2026-11-09
- Code: web `components/arrival/*` (`Arrival`, `WelcomeWizard`, `WelcomeArt`, `TeamScene`, `ConnectChoices`, `FeedbackDialog`),
  `components/Sidebar.tsx` (`AccountMenu`), `components/ConnectAi.tsx`, `pages/OnboardingPage.tsx`
  (`?arrival=1`); server `routes/app/feedback.ts` (`POST /api/app/feedback`, `…/feedback/files`, `GET /api/feedback-files/{token}`), `auth.ts` (`auth-config.feedback`);
  engine `feedback.ts` (jobs `feedback.send`, `feedback.file.purge`), `feedback-tools.ts` (`send_feedback`, `offer_feedback`), `feedback-offers.ts` (`decideFeedbackOffer`, `APP_FAULT_HINT`); server `POST …/feedback/offers/{messageId}`; web `components/FeedbackOffer.tsx`, phone `features/chat/FeedbackOffer.tsx`; config `FEEDBACK_EMAIL`, `FEEDBACK_RELAY`, `FEEDBACK_URL`, `FEEDBACK_INBOX`; the inbox `POST /api/feedback/inbox` (`registerFeedbackInbox`, `relayQueuedFeedback`, `sendRelayedFeedback`); web
  `lib/feedback.ts`, `lib/context-menu.ts` (`setMenuReporter`); table `feedback_files` (migration 0246)

## Context

A new workspace's owner landed in the right hand's conversation with a checklist, and nothing said two things they
need to know at once: the product is in beta, and their agents answer nothing until an AI is connected. Connect an AI
was a row among five, opening a picker of two controls made for people who already know what a plan and a key are.

There was also no way to tell us what went wrong. The product is open source and one image serves every server
(ADR 0002), so a feedback channel must not send anything to agentes.chat from a server someone else runs, must work
with Postgres alone, and must not need a third-party widget in the apps.

## Decision

1. **The arrival is asked for by the address.** The onboarding's last step opens the workspace with `?arrival=1`.
   `Arrival` reads it once and drops it, so a reload or Back shows nothing again. Nothing is stored: a person who
   joins by invitation, or who closes the tab before it opens, doesn't get it. That is acceptable for a notice.

2. **First the beta notice, then Connect an AI.** The notice says the product is in beta and what that means, and,
   only where the server takes feedback, where to send it. Every way out of it goes on. Connect an AI follows for a
   person who has one to connect (`useMayConnectAi`) while some agent has none. After the onboarding's AI step, or a
   plan left for later, the onboarding asks for the notice alone (`?arrival=beta`, ADR 0162 amended 2026-11-10).

3. **Connect an AI gets a stage, not a second flow.** Opened with `arrival`, the same dialog (ADR 0061) shows the
   workspace's agents asleep under a night sky beside the choices, and the sky turns to day as they wake once an AI
   is connected. Its first screen is one card per choice, in words: Claude, ChatGPT, the other plans, an API key
   (for whoever may add one), and OpenCode's free models as the way in without a subscription. A pick opens that
   plan's own steps (`PlanPanel`, `KeyPanel`) unchanged, with Back to the cards. A billing hold keeps its own notice,
   without the stage.

4. **One sky for the three.** `TeamScene` draws night and day on the shared sky engine and the agents with the
   living avatar (`sleeping`, `writing`, an expression). It is decorative everywhere: what it says is also said in
   words.

5. **Feedback is an email to whoever runs the server.** `FEEDBACK_EMAIL` names the address. Unset, which is the
   default, the apps show no form and the route answers 404: a self-hosted server sends nothing anywhere unless its
   operator asks for it. agentes.chat sets it to its own address. (Superseded for the unset case by §13: it then
   goes to the agentes.chat team, when a person sends one.)

6. **What a feedback carries.** The text the person typed; their name and address (the email's reply-to, so the
   answer goes to them); the workspace's name and their role when they are a member of the one the app named; what
   the app knows of where they are (the route's pattern and its ids, the agent open and what it thinks with, the
   connection, the language, the browser, the window, the build and the app's last errors); and what they chose to
   show: the thing they right-clicked, and files. No conversation is sent except the excerpt the form shows, which
   the person can take out. The form doesn't list the rest: it says only who reads the feedback.

7. **Through the outbox, as every email.** The route only queues job `feedback.send`; the job sends one plain email,
   outside the branded templates, since its reader is the operator. The app makes an id per message, so a request
   sent twice goes once. A person sends at most ten an hour.

8. **The way in is a row at the bottom of the sidebar**, "Send feedback" with a Beta mark at its end, shown only
   where the server takes feedback. It is not beside the person's name: a personal workspace has the person, the bell
   and the collapse on one line, with no room for a fourth thing. On the form the right hand stands with an
   envelope, takes notes while the person types and the envelope flies once it is sent. It only illustrates: no
   agent reads or sends what the form sends, and the form's words say who does.

9. **Report a problem here, on every right click.** Every menu a right click opens ends in that entry
   (`openContextMenu` with the click's target; a button's menu has none). It opens the form about the thing clicked:
   a message says who wrote it and what it says, anything else its role, its name and its words (`describeElement`),
   or only the text the person had selected there. Where it sits in the page goes along as a fact, for whoever has
   the code. A message, a card or a dialog with no menu of its own gets one with that entry alone; the page's empty
   space, links, pictures, fields and selected text keep the browser's menu.

10. **Pictures and a video, kept for a while.** A feedback takes up to three pictures of 5 MB and one video of
    50 MB. Each is uploaded as it is added (`POST /api/app/feedback/files`), into the platform's blob store, with a
    row in `feedback_files`. Sent, it gets a link only the email holds (a random token, stored hashed) that works for
    thirty days; pictures also ride inside the email. Never sent, it goes in an hour, or at once when the person
    takes it out or closes the form.

11. **What keeps it from being abused.**
    - A file is what its first bytes say (PNG, JPEG, GIF, WebP, HEIC, MP4, MOV, WebM), never what the upload calls
      itself; nothing a browser would run is among them, nor sound alone in a video's container. Only the start is
      read, so a file that begins as a picture and holds something else is kept as that picture: it is why a file
      is only ever a download of its sniffed type.
    - Sizes are refused by the declared length before a byte is read, and checked again once read.
    - A person adds thirty files an hour, four of them videos, holds six not sent yet, and sends ten feedbacks an
      hour. Only their own files, not sent yet, attach to their feedback.
    - The link answers only as a download (`content-disposition: attachment`, `nosniff`, a sandboxing policy,
      `no-store`), so this origin never shows the file; an address opens sixty a minute.
    - Everything typed or collected is inert in the email: escaped in its HTML, one line per fact, each capped.
    - The hour's limit and the declared size are answered before a byte of the upload is read, and the body is
      read only up to the largest file.
    - A purge job per deadline removes the row and the bytes; an account's deletion removes its rows at once and
      the same job its bytes. A sweep every six hours takes what a job missed: a file an hour past its time, and
      bytes with no row.

11. **An agent sends one when a person asks it to** (added 2026-11-10). `send_feedback` takes the text and queues
    the same email, to the same address, in the name of the person behind the run: their name, their address as the
    reply-to, the workspace and their role. The email says which agent wrote it ("Written by"), and "App: agent".
    It carries the text only: no files, no excerpt, nothing the app collects.
    - Every call asks that person's approval first, with the whole text on the card: it leaves the workspace in
      their name, so only they decide it, not the agent's owner nor an admin.
    - Listed only where the server takes feedback, with no scope, among the tools loaded on demand.
    - A run nobody is behind (a routine's, an agent's own) sends none: the run policy refuses a routine's, and the
      tool refuses any call with no person, or a person who is no longer a member.
    - It counts toward the same ten an hour as the person's form, and one call sends once however often it runs.

12. **An agent offers one when the app itself fails** (added 2026-11-10). `offer_feedback` is the agent's own
    initiative: one of our own tools broke with an internal error, its browser or desktop crashed, it went in circles
    on the same app error, or the person complained that something of the app doesn't work and what the agent saw
    confirms it. Never an outside service's failure, a limit, a missing permission or setting, or the agent's own
    mistake. It takes the problem in a few words (`summary`) and the report (`text`).
    - **It sends nothing and holds nothing.** The report rides on the agent's next reply (`meta.feedbackOffer`) as a
      quiet row under it, of the receipts' family: the problem in a few words, where it goes, "See the report" opening
      the agent's text inside the row, and Send and Not now. No approval, no run waiting: the agent has already
      answered. Only the person it goes in the name of sees the row and decides it
      (`POST /api/app/feedback/offers/{messageId}`), once; decided, its state goes to their other devices
      (`feedback_offer.updated`). Sent, it is the same email as §11's ("Written by" says the agent wrote it on its own
      and the person read it and sent it), one per offer, within the same ten an hour. Put away, the row is gone.
    - **How the agent comes to it.** The tool is among those loaded on demand, under the same words in their label
      as §11's (the prompt grows by nothing), so a complaint about the app leads the judge to that group. When one of
      our own tools breaks with an error nobody wrote for the model (`isUnexpectedError`: not a domain error, not a
      plain `Error` a tool wrote), the Tool Gateway adds one sentence to the result naming the tool (`faultHint`),
      only where the server takes feedback. A connected app's or an MCP server's failure never gets it.
    - **Seldom.** One offer a day in a conversation, and none there for a week after the person put one away. A run
      nobody is behind offers none (the run policy refuses a routine's, the tool any call with no person).
    - **Always send.** On a sent row the person may choose it (`chatPrefs.feedbackAuto`, theirs alone, per
      workspace, on every device). From then on the report is queued in the same transaction as the reply it rides
      on, never before, and the row says it went without asking; opened, it holds "Ask before sending". Past their
      hour's ten the row asks again.
    - **Not here yet.** A run that dies before any reply (the server's own error) has no message for the row to ride
      on, so it offers nothing.

13. **With no address, it goes to the agentes.chat team** (added 2026-11-12). Almost no self-hosted server set
    `FEEDBACK_EMAIL`, and one that did also needed outgoing email, so the people most likely to hit a rough edge
    had no way to say so. A feedback is not like a report the server sends by itself: a person writes it, reads who
    will get it, and presses Send. So §5's default changes.
    - **Where it goes.** To the agentes.chat team's inbox (`FEEDBACK_URL`), unless `FEEDBACK_RELAY=false`, which
      is §5's old default (no form, no route, no tools). The feedback is about the app, so its makers read it:
      `FEEDBACK_EMAIL` is no longer something a self-hosted server sets. It is the team's own address, on
      agentes.chat's servers; a server that does set it still mails its feedback there and sends nothing out. `auth-config.feedbackRelay` tells the apps, which then say "to the
      agentes.chat team" wherever they said "to whoever runs this server", in the form and on an agent's offer.
    - **Same job, another way out.** The route still only queues `feedback.send`; where the destination is the
      inbox the job posts the feedback as JSON instead of mailing it, so the server needs no email of its own. A
      refusal fails the job; an inbox that can't be reached is tried again with the outbox's backoff, then dropped.
    - **Pictures only, inside the message.** A link to a file on a server in someone's private network opens for
      nobody outside it, so the pictures travel with the feedback, as many as fit an email together, and the form
      there offers no video. The sending server keeps them only while the job may run again (six hours).
    - **The inbox** is a route of the same image, on only on agentes.chat's own servers (the ones `isAgentesCloud`
      names, which already read feedback at `FEEDBACK_EMAIL`). It needs no setting; `FEEDBACK_INBOX=false` turns it off. It needs no session, since its sender is a server it knows nothing of, so it
      counts requests by where they come from (thirty an hour) and in all (sixty), reads at most what the
      pictures of one email weigh, takes a picture by its own bytes as an upload is, and mails the feedback at
      once to its own address, never one it was sent. It stores nothing: no row, no file. The email says it came
      from another server and that who wrote it is not verified.
    - **What is not sent.** Nothing that names the server: no address of its own, no installation id. The usage
      report's random id (ADR 0060 §5) stays out on purpose, so a report that holds no names is never tied to a
      person's.

## Consequences

- A server with neither `FEEDBACK_EMAIL` nor the relay has no feedback channel in the apps; its people use whatever
  its operator gives them.
- A self-hosted server's feedback reaches agentes.chat by default, with the name and address of the person who sent
  it. The form says so before they send, and `SELF_HOSTING.md` lists what it holds and how to turn it off.
- Whoever can reach the inbox can write to the team's address, within its hourly limits; the email marks it as
  unverified.
- A feedback sent while the server has no way out for about forty minutes is lost, though the form said it went.
- Whoever has a feedback's email can open its files for thirty days without signing in: the email is the key.
- On a server with neither S3 nor a files folder, a 50 MB video sits in Postgres until it expires.
- The phone app has neither the arrival nor the form yet.
- The arrival's choice cards and the picker (ADR 0061) are two views of the same choices: a plan added to
  `PLAN_CHOICES` shows in both.

## Addendum (2026-11-10): Connect from an agent's conversation, for every agent with no AI

Someone who brought eight agents from another app had to open Connect in each one's conversation: there it was the plain dialog, for that agent alone (ADR 0059 §2), listing what they already had above a second picker that offered the same account again.

- Connect opened from an agent's own conversation (the notice over the composer and the setup card: `ConnectAiRequest.chat`) is a narrow dialog under the arrival's sky, with the agent asleep on it, when the agent is the person's own, whatever it was set to think with and whatever its AI status says (the notice and the card only ask while it can't answer). Anything else (someone else's agent, the right hand, a key asked for by a message) keeps the plain dialog, as do the other ways in.
- What the person already has comes first, to pick and then confirm at the foot ("Usar Claude · Max"): their own accounts, the workspace's keys, then other people's plans under each owner's name (`ConnectHave`, over the same rows and actions as the picker's: `useExistingAi`). A row says how near its limit the plan is, in words and as a bar; the one with most room is picked, one at its limit goes last. Someone else's plan shows that its owner hears of it only when it is the one picked. Past four rows each group shows its best one.
- A new AI is a row under them ("Ou conecte outra") that opens the arrival's choices; with nothing connected yet the dialog opens on them.
- When more agents of the person's have no AI, it opens for all of them ("Para: Todos os agentes"), and the same select narrows it to the agent of the conversation. This supersedes "opened for one agent, it is for that agent alone" for this way in. For all, the list keeps only the accounts that think for all of their owner's agents there, and picking one moves each agent onto it (`PlanPanel`'s `use`). What is decided when the dialog opens is kept while it is open, since connecting changes who has an AI.
- A new sign-in follows the plan's own rule (ADR 0059 §2): one for all where the computer shares it, else one per agent in turn.
- No new strings: the select, the rows, the button and the titles reuse the picker's and the arrival's.
- Not here yet: the phone app.

### For the whole team

Connect opened for several agents or for none (the channel's notice, Settings › AI accounts, the first-run list, a team just made, a receipt or a card that names several agents, the computer-ready link, the onboarding's AI step of ADR 0162) showed the plain dialog: two tabs, a select of plans, "For: All agents" and the agents' names squeezed into chips. It is now the same narrow dialog under the sky, every screen built the same way (`BandDialog`: the sky with who wakes, the title with the way back on its line, one thing in the middle, the footer with a one-line note, the secondary action and the main one).

- It is for every agent of the person's that can't think, on the computer of the first of them, since a plan signs in on one computer; decided once the agents and their AI are known, and kept while the dialog is open. The sky draws four of them and says how many more.
- The team's right hand has no computer, so it never picks the one a plan signs in on and is never the agent a plan's panel reads or signs in for: the computer is the first other agent's, and the right hand wakes with the team by its own AI status. With nobody else to wake it is one agent alone, its own plain dialog.
- A caller that already knows the card (the onboarding's AI step) opens it on that choice's steps (`start`), the API key's included.
- The first screen says for whom on one line (their faces, "N agents without AI") with "Choose", which lists them one per row with a checkbox, all ticked, long names whole on their line; the footer counts them ("N of M checked") and "Use these N" narrows whom the plan's steps are for. Under that line, the accounts the person already has that think for all of them at once (their own, signed in, shared there) come first, with "Connect another AI" under them; otherwise the choices, where a plan that will ask for one login per agent on that computer says so at its card's end. The API key stays a choice for admins.
- One login per agent is one instruction at a time: how far along ("3 of 8"), whose turn ("Sign in to Gemini for Lia"), why it asks again, and every agent's face in order: done with a check, the one now with a ring, those to come dimmed, one whose login didn't end with a mark. The sign-in and its link are the footer's actions, and the first agent's account is the next ones' hint as before. A login that didn't end says so in that place with the reason, and the footer offers skipping that agent beside trying again, the last one too. One sign-in for all, or one key sent to every login, has no faces.
- The end says who woke ("The team is awake", how many, or that nobody did when every agent was skipped), what they think with (the account signed in), who stayed without an AI and why (each one's own reason), with "Connect Lia" to go again for those and counting the whole team across those rounds, and whom they answer: only the person on their subscription, with "Open to the team" turning on "Answers other people" for them under the same rules and the same terms note (ADR 0059 §5), in a seat's own words on a team or enterprise plan. A right hand still without an AI is named apart, and its "Connect" opens its own dialog. The dawn plays as they wake.
- A screen that changes slides in from the side it comes from (deeper screens from the end), its title with it; whose turn moves along the faces and a check pops onto each as it lands; nothing moves for whoever asked for less motion.
- The plain dialog stays for every way in that names one thing or has its own: someone else's agent (locked), one agent alone (the right hand's own AI among them), a plan to sign in to again (`plan`), a key asked for (`intent`) or pasted, an agent still being made, a billing hold, and nobody to wake (no agent of the person's yet, or every one already thinks).
- On a page with no socket (the onboarding) the dialog reads the AI status, the computers and the plans' state again every few seconds while it is open.
- New strings under `connectAi.team`.

### Amended 2026-11-12: the right hand alone, and a program switched off on the computer

Someone on a self-hosted server opened Connect for the team's right hand, the only agent there, and got the plain dialog, whose Claude panel said only that Claude Code was "off" on their computer and to turn it on "there, in the app: Preferences → Tools". They looked for the way for twenty minutes.

- The right hand alone is the narrow dialog too, named for it: opened for it (`agentId`), from its conversation, or as the only one left without an AI. It is everyone's to connect (ADR 0137 §11) and has no computer, so it is never "all agents". This supersedes "one agent alone (the right hand's own AI among them)" in the plain dialog's list above; the rest of that list stays.
- A card already picked (`start`) opens on its steps for one agent as for the team, so the onboarding's AI step sends `start` for the right hand alone as well.
- A plan whose program is switched off on a computer the person connected (`tool_off`, self-host) says what that means (the computer is connected, the program is switched off on it, and it can only be turned on there), then shows the way under the computer's name (`ToolOffSteps`): three plain lines for the app's three clicks (the icon by the clock, Preferences, the switch under Tools), what to look for in bold, the switch drawn at the end of the last one, and on a PC that the icon may be behind the taskbar's arrow. Lines between hairlines, nothing sunken: three small drawings side by side did not fit the narrow dialog. On a computer that may have no app, the command; when the page runs in the app on that very computer, one button to its Tools. The dialog says it waits and changes by itself, which it does, since a computer's switches come back as its own event. The key stays offered under it. The browser's steps on the agent's Work tab are unchanged.

## Addendum (2026-11-16): a feedback from a member is also a record that they asked

A feedback was one email and nothing else: "Nothing is stored beyond the outbox job and the files". Whoever runs the server may now be allowed to read one piece of a workspace's content for a member who asked for help (ADR 0056, the addendum of 2026-11-16), and that needs a record that the member did ask. So a feedback from a member also writes a row.

- **When.** The form (`POST /api/app/feedback`), when the person is a member of the workspace the app named, and a person's own send of a report an agent offered (`decideFeedbackOffer`), each in the transaction that queues the email. A feedback that names no workspace, or one the person is not in, writes none. Neither does anything an agent sends: `send_feedback`, or a report that goes with a reply because the person chose "Always send" (§11, §12).
- **What, on every server.** `support_requests`: the workspace, the account, how it arrived (`form` or `offer`), the form's own id for it (a retry is one request), the time, and two facts about the thing reported: what kind of thing it was, from a list of four (`message`, `agent_message`, `card`, `other`; the form's own word is never stored), and the reported message's id when it is a message of that workspace. For an offer: the reply it rode on. Ids and listed words: what the form's email already carried, kept as nobody's words.
- **The words, only where the operator set `OPERATOR_API_REVEAL_TOKEN`.** There the row also keeps what the person wrote and what the thing they reported says, up to 4,000 characters each. Everywhere else, which is every server by default, it keeps neither: of what a person wrote, nothing is stored there, as before. Never the pictures or the video, on any server.
- **For how long.** The words 90 days, the row a year (a daily sweep). It goes with its workspace or with the person's account. Words kept while the token was set stay their 90 days when it is taken away: the door is closed then, so nothing reads them, and the sweep drops them by their age.
- **Who reads it.** Nobody in the apps. The operator API lists a workspace's requests without their words, and gives the words only through its reveal door, one at a time, on record, and shown in the workspace's audit log.
- **What the form says is unchanged**: who reads the feedback. On a server that keeps the words, its operator owes its workspaces that notice (ADR 0056).

## Addendum (2026-11-26): the welcome wizard in place of the beta notice

The beta notice said one thing (the product is in beta) to someone about to meet everything else for the first time:
what an agent's computer is, where a question goes, what the wiki and the memory are, and that routines run alone
while anything serious waits for them. They found each of those by stumbling on it, and the onboarding no longer
walks them through a team. This supersedes §2's first half: the notice is now the wizard's last step.

- **What it is.** A dialog in seven short steps (`WelcomeWizard`): the welcome (the right hand, the person and the
  person's own agents rise on the day sky, the right hand saying who it is), every agent's own computer (it opens
  sites, uses apps and runs code alone; the person watches live or takes control), a subject per channel, the wiki as
  the workspace's documentation, memory the person reviews, routines and the approvals that wait for an ok, and "All
  set to begin". Each step has a picture on top, its title and one or two sentences, dots for where it is, Skip
  (straight to the last step), Back and Next; the last one's button is "Get started". Enter goes on.
- **Pictures made of the app.** Each picture (`WelcomeArt`) is drawn with the app's own pieces (the team's sky, the
  living avatars, a message, a card, the kit's buttons) and the workspace's real agents: the person's first agent at
  work, else the right hand, by its real name and look. They are decorative and inert: the step's words say the
  same, and their sample words (a site's list of payments, a chat, notes, a routine) are never the person's data and
  name no brand. A personal workspace (ADR 0159) has its own samples and words, its third step about conversations
  instead of channels. Each picture plays once as its step opens; for whoever asked for less motion each is drawn
  whole and still, as its animation ends.
- **The last step is the first-run list.** "All set to begin" shows the beta word over the team and the right hand's
  first-run rows (ADR 0155 §6, ADR 0162) as the data has them, from the same facts as its card (`useFirstRun`): the
  plan (in force by its name when this tab bought it, or its way to Checkout while the workspace waits for its first
  one), the AI ("Claude connected"), people (on the team or invited) and the apps ("Choose"). A row still open has its
  button, which closes the wizard and opens its own way (Connect, the invite dialog, the connectors' page, billing);
  rows that open with the plan say so with no button. Above them, how many are left and that the same list stays in
  the person's conversation with the right hand; with nothing left, that everything is in place. Under them, the beta
  line: it gets better every week and a failure is ours, and, only where the server takes feedback, that "Send
  feedback" is at the bottom of the sidebar. The rows are the owners', as the card's: anyone else sees none.
- **Once per person and workspace.** Asked for by the address as before (`?arrival=1`, `?arrival=beta`), and this
  browser now keeps that it was on screen for that person there (`welcomeSeen`, a `STORAGE_KEYS` entry), so a reload
  or the same address again opens nothing. Another browser can show it once more: nothing is stored on the server.
- **The same sequence.** A paid moment that came with it still comes first (ADR 0079, `usePaidMoment`); after "Get
  started", Esc or a press outside, Connect an AI follows as it followed the notice (`?arrival=1`, someone who may
  connect, an agent that can't think, no paid moment waiting). A last-step row that leads somewhere of its own
  replaces that hand-off. Its code loads when it first opens (`lazyDialog`), so the workspace's first page doesn't
  carry it.
- New strings under `arrival.welcome`; `arrival.beta` is gone.

## Addendum (2026-12-13): what saving a key came to is a screen of its own

Saving an API key in Connect an AI ended on the same step: its field gone and one quiet line where it had been
("Saved. Your agents still think with …"). A key its provider refused was one more line under the field. People could
not tell whether it had worked, since the dialog looked almost the same either way.

- **It thinks.** A key that thinks (`keyThinks`) ends on a screen of its own, in every shape of the dialog: the team's,
  one agent's, the arrival's, the plain dialog and Add account (`ConnectResult`). The sky turns to day, the agents wake
  happy, the trail between them and the key lights up, and the title says who thinks with it now ("Your agents now
  think with Claude", "Lodi now thinks with Claude"). Under it, its lines (`keyResult`, shared by web and phone): that
  it was already saved, then whom it reaches (every agent without an AI of its own, or the key it took the place of),
  or that another key stays the workspace's, with "Use this key for everyone". When its provider didn't answer the
  check, the title says only that it is saved, and why it may still fail. Done is its only way on: no way back to the
  steps.
- **It was refused.** A key its provider refused (`keyRefusal`: invalid, no credit, denied) ends on the night. The
  agents stay asleep, the trail breaks in the middle in red (`--on-dark-danger`), and the key's mark is ringed in red
  and shaken once (still for whoever asked for less motion). The title says the key didn't work, the line says why,
  in the provider's words too, and a button opens the provider's page that fixes it. "Try again" goes back to the
  key's step with its field empty and its provider kept. Nothing was saved.
- **Anything else stays where it was.** A key that doesn't think yet (an endpoint none of whose models passed a test)
  keeps its step and the line that says so. A failure that is not a refusal (the server out of reach) keeps its note
  under the field. An agent's own key, from its AI settings (ADR 0032), keeps its own way back to "Thinks with".
- **The phone.** The key's page of Conectar uma IA ends the same way (`keyEnding` in `features/ai/logic.ts`), on the
  cover its first page has (`CoverStep`): the team, or the one agent the flow was for, under the day or the night
  (`ConnectScene` and `AgentScene` with `day` and `failed`), the title and its line, the button that offers the key to
  everyone or opens the provider's page, and Done or Try again at the foot. Over a light day the clock and the back
  arrow keep the theme's dark ink. A screen reader hears what took the page's place.
- New strings under `connectAi.result`. `connectAi.key.savedFor`, `savedAll`, `savedMade` and `savedOther` are gone,
  with `savedKeyLine`.

## Addendum (2026-12-17): Send feedback in the person's menu

The row at the bottom of the sidebar (point 8) took a line of the sidebar for something used rarely, and its Beta mark
said nothing a person acts on. Send feedback is now an item of the person's menu (the one their name opens: at the
sidebar's foot in a team's workspace, on top in a personal one), beside Chat with us, both above Sign out, each only
where this server offers it. The sidebar keeps no row for either and the Beta mark is gone (`feedback.mark`). A
personal workspace's Settings gear, which shared Send feedback's line, keeps that line alone. The welcome wizard's
line says where the item is (`arrival.welcome.ready.feedback`).

## Addendum (2026-12-19): a Help menu, and you as a tile

Help sat inside the menu a person's name opens, where nobody looks for it. Now:

- **Help.** A "?" tile at the foot of a team's tool column opens the Help menu: Contact us (renamed from Chat with us: the
  support chat, else the server's support email or who runs it, as the desktop app's Help menu does), Help center (the docs' index), Send feedback (where this server takes
  it) and, under a line, What's new (the site's changelog). The two site pages open in a new tab. A personal
  workspace's sidebar has the same tile beside its Settings gear at the bottom (under More on its rail). Go to finds
  the same four in a Help group for "help", "support", "contact" and the like (`help.keywords`), shown only for a
  typed query. The person's menu no longer holds Contact us or Send feedback.
- **You.** In a team's workspace the card at the sidebar's foot is gone: your face is a tile at the tool column's foot,
  under Help, its menu opening on its right with you on top (your face, name and line, which opens your profile), then
  Set status, Settings, this computer's settings in the desktop app, Affiliates where offered, Open on another device
  and Sign out. The sidebar's foot holds only the call while in one, with the microphone and the sound on the call's
  card; out of a call there is no microphone or sound anywhere in the sidebar.
- The welcome wizard's line says where Send feedback is now (`arrival.welcome.ready.feedback`).

## Addendum (2026-12-21): one look for every way to connect an AI

Connect an AI had three shapes: the arrival's stage (point 3), the narrow dialog under the sky (addendum of 2026-11-10)
and a plain dialog for what neither covered (one agent opened from anywhere but its conversation, someone else's agent,
a sign-in again, a key, nobody to wake). Which one a person met depended on the button they had pressed, so it read as
several features. Adding an AI is now one flow (ADR 0061, addendum of the same day), and this is its one look.

- **Only the narrow dialog** (`BandDialog`): the sky with whom it is for, the title with the way back on its line, one
  thing in the middle, the footer. "Adicionar IA", "Quem usa?", signing in again and an agent whose AI is someone
  else's to set wear it too. The stage and the plain dialog are gone, with `ConnectAiRequest.arrival` and the picker's
  two tabs. This supersedes point 3 and the list of ways in that kept the plain dialog (addendum of 2026-11-10,
  amended 2026-11-12).
- **After the welcome wizard** the whole team's dialog opens, the same one as from any notice that names nobody.
- **One agent that waits** gets the dialog of its own conversation from every door: what the person already has first,
  then the choices. The two cards that say whom it is for ("All agents", or this one) show only where more agents of
  the person's wait on that computer.
- **How it ends.** An account used or signed in says who thinks with it now, under the day, and whom they answer there,
  in one line. Then what comes next: more agents on that AI, or one more account of its maker where there is nobody
  left to add. A key keeps its result screen (addendum of 2026-12-13).
- **"Quem usa?"** shows on the sky the agents as they are checked.
- **The phone** has the same screens under its cover (`CoverStep`), one pushed over the other. There a team ends in
  "Quem usa?" with those agents checked.
