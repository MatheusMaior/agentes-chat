# 0187. Outside chat surfaces: a bridge that lets a separate service carry a person's conversation with the right hand

- Status: Accepted (several surfaces per server, and surfaces whose replies stay in the app: ADR 0322; a message goes to the workspace it is about: ADR 0326)
- Date: 2026-11-16
- Extends: ADR 0002 (nothing private runs in the server process), ADR 0056 (the operator API's listener; hooks are pulled), ADR 0117 (outside content), ADR 0119 (`meta.via`), ADR 0177 (the right hand acts first)
- Code: config `packages/config/src/schema.ts` (`SURFACE_BRIDGE_TOKEN`, `SURFACE_NAME`, `SURFACE_OPEN_URL`,
  `SURFACE_ONLY`) and its rules in `index.ts`; db `packages/db/src/schema/surfaces.ts` (`surface_links`,
  `surface_deliveries`, `surface_calls`) and `voice_clips.via`, migrations 0293, 0409 and 0410; engine
  `packages/engine/src/surfaces/config.ts` (`setSurface`, `surfaceOn`, `surfaceAllowed`) and `links.ts` (codes,
  claim, requests, confirm, unlink, a sender's links and places, a new account's link; revoked with `revokeUserApps`
  and `setUserBlocked`), `sign-up-codes.ts` (a new address's code) and `inbound.ts` (`postFromSurface`,
  with `voice_clips.via` carried by the voice job) and `deliveries.ts` (`queueSurfaceDelivery` from the
  `notifications.message` job, which shares `quietForPeople` with `notifyMessage`; the `surface.fallback` job;
  `pruneSurfaceRows` beside the message partitions upkeep) and `reactions.ts` (§14: `reactFromSurface`, and
  `queueSurfaceReaction` from `addAgentReaction`, migration 0410) and `approvals.ts` (`decideSurfaceApproval`, ADR 0226) and `relay.ts` (`planSurfaceRelay`, §13, called by `send_dm` in `chat-tools.ts`) and `turn.ts` (`surfaceRefusal`, called by the tool gateway;
  the turn's line is in `context.ts`; a forwarded message steered into a run counts in `outside.ts`); the `surface_linked`, `surface_unlinked` and `surface_request` emails in `email.ts`, undone by
  `undoSurfaceLink` (`POST /api/app/surface-undo`); server
  `apps/server/src/surface/app.ts` (`createSurfaceApp`), served by `operatorFetch` in
  `apps/server/src/operator/app.ts`; app routes `apps/server/src/routes/app/surfaces.ts`; contract `apps/server/test/surface-openapi.json`

## Context

People want to talk to the workspace's built-in assistant (the agent with `builtin = "right_hand"`, ADR 0177) from a
chat app they already have open, and read its answers there. A chat app's own API (keys, webhooks, templates, its
rules) is not something every server should carry, and an operator may keep that part in a service of their own.
ADR 0002 keeps such a service out of the server process, so it runs apart and needs a door.

Nothing today fits: the operator API (ADR 0056) has no message routes and its token reaches every workspace; AI apps
over MCP (ADR 0119) act per grant, mark what they send as outside content and poll for answers; and the server never
calls an operator's services (ADR 0056 §7). The engine already has the pieces: `postPersonMessage` posts as a person
from a trusted caller, idempotent by `clientId`; `acceptVoiceClip` takes voice notes; `createFileArtifact` takes files;
the `notifications.message` job runs once for every message a run posts; `meta.via` says where a message came from.

## Decision

### 1. Off unless configured, served apart, its own token
- `SURFACE_BRIDGE_TOKEN` (at least 32 characters, different from every operator token) turns the bridge on.
  `SURFACE_NAME` (what people and the agent read, e.g. "Example Chat") and `SURFACE_OPEN_URL` (`https://`, holding `{text}`
  once: opens a chat with the surface's account with a text typed in) are required with it; `SURFACE_ONLY` (emails)
  limits linking to some accounts while the operator tests. Unset: no route below answers, nothing is written, no row
  shows in the apps, and the right hand never hears of a surface. One surface per server; its id in rows is the
  lower-cased name. *Amended by ADR 0322:* `SURFACES` adds more surfaces, each with its own token, and at most one of
  them (`SURFACE_*` counted) is read on the surface itself.
- The routes live under `/api/surface/v1` on the operator listener (`OPERATOR_API_PORT`, never published), which now
  starts when either `OPERATOR_API_TOKEN` or `SURFACE_BRIDGE_TOKEN` is set. Each token opens only its own prefix.
  Bearer, constant-time compare, versioned, with a committed OpenAPI document (ADR 0056 §3).
- Every bridge call writes one `surface_calls` row (route, status, code, link, account, workspace, a hash of the sender
  id; never content), kept 90 days. Caps across all senders (posts a minute, claims an hour) answer 429 and raise an
  operator event `surface.cap_reached`.
- The server never calls the service: it pulls deliveries (§5). ADR 0056 §7 holds.

### 2. A link: one outside sender, one account
`surface_links`: `user_id` (cascade with the account), `surface`, `external_id`, `display`, `profile_name`, `status`
(`pending` | `active`), `org_id` (the workspace answering now, set null with it, checked on every use), `created_at`,
`confirmed_at`, `last_seen_at`, `chosen_at`. One active link per account, and one per sender and account (partial
unique indexes): a sender may hold a link to each of several accounts (§10).

- `external_id` is the surface's stable, opaque id for the sender. It must never be a phone number or any address that
  can pass to someone else: a reassigned number would otherwise reach the old owner's assistant. `display` (a phone
  number, a handle) is shown to the person and never used to look anything up.
- Linking takes two screens that agree, like the desktop hand-over: the signed-in person mints a code (10 minutes,
  8 characters, in `verifications`, 10 an hour); the service sees it arrive from a sender and claims it (the code is
  spent by one atomic delete; 5 claims an hour per sender; a wrong, used or expired code answers alike); the app then
  shows the full `display` and profile name, and only the person's confirm makes the link active. A pending link older
  than 10 minutes is gone when read; there is no sweep job.
- Confirming emails the account ("<name> was linked", with a one-tap undo on the existing `/email-undo` page, a token
  kind of its own) and queues a `linked` delivery so the surface says so.
- A link ends when the person unlinks it in the app, or from the surface with its unlink word; when the surface reports
  that the sender's identity changed (new number, new id, identity key), which also emails the account and leaves a
  line in the person's DM; with the emailed undo; on every path that cuts off AI apps (password reset, a new password,
  "This wasn't me"); on an account block; and with the account. A new confirm replaces the account's old link; the
  same sender confirmed from another workspace moves the link there, keeping its nudge settings. No idle
  expiry. Moving between the account's workspaces without a new code is §8.
- Who sees the settings row is answered per account (`GET /api/app/me/surface-links` → `allowed`), never by the
  instance-wide config, which only says the bridge is on.

### 3. A message in
`POST /api/surface/v1/messages` (multipart: sender, the surface's message id, text, files, one voice note with its
length, `forwarded`, `replyTo`):
1. The active link, else 404 `surface.unlinked` (the service answers strangers itself).
2. The workspace: a member in good standing and the right hand allowed to talk to them, else 409.
3. 20 posts a minute and 300 a day per account.
4. Files become file artifacts. A voice note stays a voice note only within 16 MiB and 8 KB per second of its stated
   length, and within the workspace's voice rules; otherwise it is posted as a file. The length a file claims is not
   trusted beyond that.
5. Posted as the person in their DM with the right hand (`postPersonMessage`), with `clientId = "s:" +
   sha256(surface:messageId)[0..40]` and `meta.via = { kind: "surface", surface, linkId, forwarded? }`. Clients can't
   write `meta`, so the mark can't be forged. A message the surface marks as forwarded also gets `meta.readOutside`
   (ADR 0117): someone else's words, read as quoted text, never as the person's instruction. The person's own words
   carry no outside mark and get `meta.ownWords` (ADR 0250 §2, amended): they may keep a rule or a memory in the
   person's name, so the service marks as forwarded any post with a part the sender didn't write.
6. The DM is marked read up to it: the person is reading where they write.

### 4. Where the reply goes
A reply goes where the person last wrote; a notice goes to one place, and never to none.
- The rule: the surface of the latest person message the run read (its trigger, or a message queued into it).
  An app-started run that takes a surface message midway answers on the surface, and the reverse. One function decides
  it for the delivery, the agent's context and the tool policy.
- The hook: the `notifications.message` job. When the message is the right hand's, in the linked account's own DM with
  it, worth telling (the same predicate `notifyMessage` uses: no progress lines, no quiet notices), and the rule lands
  on the surface, it writes one delivery and skips the in-app notification. Everything else is unchanged.
  `insertMessageWithRuns` is untouched.
- What the right hand posts later by itself goes there too. A message one of its runs posts in that DM that answers no
  surface message (the result of work it handed an agent, a follow-up) is also one delivery, listed with
  `unprompted: true`, when the conversation was on the surface as it was posted: the latest message the person had
  written in that DM by then came through the bridge less than 24 hours before (`SURFACE_WINDOW_MS`), on the link that
  is still theirs. What they write after it moves nothing, so a job that runs late decides the same. The checks are
  an answer's (the person's own DM with the right hand, their active link, a member of the workspace), and the unique
  row per message holds, so nothing goes out twice. Never another person's DM or a channel, since only a person's own
  DM with the right hand holds a message from the bridge, and never a message posted before the link was made, since
  the message that put the conversation there was written on that link first.
- An unprompted delivery is listed only to a service that asks for it (`GET /deliveries?unprompted=true`), as a
  nudge is: one that doesn't ask can't tell it from an answer, and would send it to someone who told it to stop. Not
  listed, it stays open and falls back to the app like any delivery not taken, and never counts in the listing's
  limit, so however many wait they keep no answer from being listed.
- The service treats an unprompted delivery as a first message: refused for a person who sent its stop word and
  outside its chat app's own window (which may be shorter than core's), quoting nothing, counted like any reply.
  Refused, it reports it unsent and the person hears of it in the app.
- Still not sent: anything once the person's last message in that DM is older than the window or came from the app
  (past the window a first message is the service's own path, as for the unread nudge, ADR 0234), a card that waits
  on the person from a run they didn't start on the surface (a question, an approval, a secret request: each keeps its
  own notice in the app; an approval asked on a surface turn is decided there, ADR 0226), an action card or a
  line that says why the right hand couldn't answer from such a run (their buttons are in the app), and messages no
  run posted (the right hand's summaries and cards on a schedule), which a surface can't show.
- Nothing new is stored: an unprompted row is a `reply` with no `in_reply_to` whose message a run posted. The line
  about a dropped voice note has no `in_reply_to` either, and no run, so it stays an answer.
- The unread nudge never also fires for it: a message that went out leaves nothing unread in the app.

### 5. Deliveries are pulled
`surface_deliveries` (`link_id`, `kind` `reply` | `linked`, `message_id`, `in_reply_to`, `taken_at`, `outcome`), kept
7 days, a `reply` 90 (§16). After 7 days no row lists, opens a file or takes a tap. A row outlives its link (`link_id`
is set null when the link ends), so a reply still waiting falls back to the app.
- `GET /deliveries` lists what is not taken and younger than 5 minutes, each read whole at that moment: text, files,
  GIF or sticker, a card's kind and its link into the app, a question's choices, the account's language. Membership and
  the right hand are checked again when listed. The card of one of the few approvals the linked person may decide
  from the surface also carries `approval { id, title }`: what will happen, in their language, for the service to show
  whole with two buttons (ADR 0226). Any other approval's card goes out with its link into the app.
- `POST /approvals/{approvalId}/decision { externalId, decision }` is that person's tap: approve or refuse, by the
  app's own rule of who decides, and only for an approval that link was sent with buttons (ADR 0226).
- `POST /deliveries/taken { sent, unsent }`: `sent` marks the DM read up to that message; `unsent` (the service
  couldn't send it) runs the usual in-app notification. A delivery not taken within 5 minutes gets that notification
  and is no longer listed, so a service back from an outage never sends stale replies. Closing is one conditional
  update, so the fallback and a late `taken` can't both act.
- `GET /files/{id}?delivery=` streams a file only when it belongs to that delivery's message.
- A chart in the reply (a ```chart block, which only the apps draw) is listed as one more file: a PNG of the web's
  chart card in the dark theme, drawn by core with the brand fonts (`surfaces/pictures.ts`), under an id derived from
  the message and the chart's place in it, so the contract is unchanged. At most 3 a reply. A chart past those, or one
  that can't be drawn (no rasterizer, words in a script the fonts don't cover), is written into `text` in the block's
  place as its title and one short line per label. A drawn chart's block stays in `text` where it was written: the
  service puts in its place what suits it beside the picture (the chart's title, or nothing), never the block as
  written. A picture is read by its id alone, with no limit of count or time, so one that was listed is there to read.

### 6. The agent knows where it is talking
- `viaLine` names the surface on the person's messages, and says when one was forwarded.
- On a surface turn the DM's "# Where you are" (a per-turn block: the cached prefix holds) says the person reads this
  on the surface: short, plain text with bold, italics, lists and links, files go through, a Markdown table arrives
  lined up when it is narrow and as label and value lines otherwise, so tables are kept narrow, a chart written the
  usual way arrives as a picture and is never drawn with the agent's own tools, a sticker can't be shown, a reaction it
  adds to the person's message from there shows there too (§14), no cards,
  blocks, polls or choices, a result that comes later is sent there too (§4), an agent's screen, the board and a task
  open on pages of our own, sent with `send_view_link` (§12), and everything else is done as in the app, with an
  approval the person may decide reaching them there: most as a link to decide in the app, a few simple ones with two
  buttons, which the agent never promises (ADR 0226).
- On a surface turn the tool gateway refuses only what the surface can't carry: card and block tools, whose buttons
  and fields are the app's. The line tells the agent to say it in words, or that it is done in the app. An agent asked
  or told by a surface turn (`ask_agent`, `tell_agent`, up the chain) shows no card either. Tools stay listed, so the
  prompt cache holds. Every other call follows the rules of a turn typed in the app: what runs at once there runs at
  once, and what asks a person there asks them (ADR 0226, amended 2026-12-07, which replaced the wider refusals this
  section first had: anything needing a person's approval, tools that send, delete or pay, tools about roles, budgets
  or money, routines that post elsewhere, and work that runs apart from the turn).
- Setting things up by words (amended 2026-12-08): on the surface's own turn, `propose_agent`, `propose_team`,
  `offer_invites`, `offer_install_skill` and `propose_member_changes` are not refused. When the person asked in their
  own words (`askedFor`), each makes it at once as that person, through the function the card's button calls and under
  their rights: the proposal's "Criar", "Criar o time", the invite card's send (the app's invite rules), the install
  dialog's import, the people card's roles. A card it posts as the record of that carries `meta.doneOnSurface` and is
  neither sent to the surface nor notified. Each gets an Undo receipt (`workspace.changed` with `create_agent`,
  `create_team` or `invite_people`, or `skill.created`). The reply says what was done and that replying "undo" within
  the receipts' window takes it back, and `undo_last_change` (the right hand's, where a surface is on) undoes the
  newest such reply's receipts, or the quoted one's, as "Desfazer tudo" does. Ownership and removal stay with the
  People screen's own confirmation. An agent asked or told by the turn still answers in words. Invitations sent this way count
  toward the turn's `MAX_ACTIONS_PER_RUN`, as `workspace_action`'s changes do. When the check of their words can only
  run on the plan this turn holds (`askedFor` "busy"), asking them again would wait on it again: an agent's, a team's,
  an invitation's or a skill's card goes as in the app and reaches them as a link, and people's roles wait for the
  turn to end, as in the app. An invitation the app refuses them goes to whoever may invite, as "Pedir a quem
  pode" does.
- A forwarded message steered into a running turn makes that run one that read outside content (ADR 0117), as it
  would if it had started the run.
- The right hand deciding cards for the person (ADR 0139) never acts on a surface conversation: every one is with the
  right hand, so its cards are its own.

### 7. What the bridge can never do
Act for someone with no active link, in any conversation but their DM with the right hand, or in a workspace they are
not a member of in good standing; read anything but its own deliveries and their files; mint a sign-in, a session, a
password or email change; decide an approval its linked sender couldn't decide in the app (ADR 0226), or as an account
that may not through another account linked to the same sender (§10); write `meta`
other than `via` and the forwarded mark; react but as the linked person, on a message of that DM (§14); make a link
active, or learn whether an email address has an account (§9).

### 8. Several workspaces of one account
One sender still reaches one account, and one workspace of it at a time: `surface_links.org_id`. Nothing in the schema
changes.
- `GET /senders/{externalId}/workspaces` lists the workspaces the linked account can be answered in (a member, and a
  right hand that may talk to them: what minting a code checks), each with what waits unread there. Names and counts,
  never content.
- `PUT /links/{linkId}/workspace { externalId, orgId }` moves the link in place, with the same checks and only for the
  sender's own link. The row stays, so the nudge settings and the replies tied to the link stand. The app does the same from Settings (`PUT /api/app/me/surface-links/{id}/workspace`), where the picker
  offers only the workspaces the link can answer in (`GET /api/app/me/surface-links` → `workspaces`).
- The service decides when to call it, from the person's own words on the surface (`/workspaces`, the one command the
  assistant's instructions name): never the model, which has no tool for it, and never a quoted message or a tap on an
  older one. Core chooses the workspace of every post from the link alone, and a quoted message of another workspace
  is dropped from the post rather than followed.
- A reply is delivered whichever workspace the link answers in by then, while the person is a member of the reply's
  own: its delivery carries that workspace's id and name. Only on the link the person's message came on: a reply to a
  message from a link since replaced (another sender, or the same one by a new code) stays in the app. A `linked`
  notice or a nudge of the workspace the link left is closed unsent. An approval asked before a move is still decided from the surface, in its own workspace, while the person is a member of it (ADR 0226).
- Posted answers, deliveries and the switch's answer carry `workspaces`, how many the account can be answered in: past
  one, the service heads what it sends with the workspace's name.
- On a surface turn of a person with other workspaces, "# Where you are" says which one this conversation answers
  for and lists the others by name, as quoted data and only those of the same account, with the command that moves
  them.
- Several accounts on one sender are §10.

### 9. A link asked for from the surface
A person with no link may start from the surface: its service shows its own form, and passes on the email address
they type. Nothing in the schema changes: the request is a `pending` link like a claimed code's, with one row in
`verifications` (`surface-request:<link id>`, the hash of two digits) that marks it as asked for.
- `POST /link-requests { externalId, display, profileName, email }` always answers 202 `{ digits, expiresAt }`: two
  digits for the service to show in the chat, and when they stop working. The answer is the same for an address with
  an account, with none, with one that may not link (`SURFACE_ONLY`) or has no workspace the surface can answer in,
  with 3 requests waiting, for a sender linked to as many accounts as it may be (§10), and past a limit. Only the cap
  shared by every sender refuses (429 `surface.busy`), before the address is read.
- Limits: one request waiting per account and sender, and 3 per account; 3 a day per sender; and the sender's 5 tries
  an hour, shared with typed codes. Past any of them nothing is recorded and no email goes. A sender asking again
  while its own request waits gets new digits for that request and its earlier ones stop working, so the digits its
  chat shows last always work. An address gets 3 request emails a day,
  whoever asks: past them a request is still recorded, with no email. Only a recorded request takes one, so a sender
  asking again while its own waits takes none. It is taken before the transaction that records the request: the
  limiter uses a connection of its own, never asked for while one is held with a lock. Two requests of one sender at
  the same moment may therefore take two and record one.
- Who asks is never known to be the account's person, so a stranger who asks first neither holds the account's one
  place nor spends what its person may ask. Each request waits apart with its own digits, and the confirm step shows
  whose it is. The 3 per account are the one place strangers can hold, each for its 10 minutes: typed digits are
  checked against every request waiting (below), each a chance in 90 of being a stranger's, so the bound keeps that
  chance at most 3 in 90.
- Recorded, the link answers in the account's oldest workspace the surface can answer in (§8 moves it after), and the
  account is emailed (`surface_request`): who asks, and a button that opens the app's settings on the confirm step
  (`/org/{orgId}/settings/notifications?link=1`, Linked accounts since ADR 0322 §8). The email carries no digits and its link confirms nothing.
- The existing confirm step shows the sender in full, says the link was `asked` for, and takes the two digits
  (`POST /api/app/me/surface-links/{id}/confirm { digits }`). Only that account's signed-in session confirms. The
  step shows the newest request, which may be a stranger's made after the person's own, so the digits are checked
  against every request of the account still waiting, and each one checked is spent (its one try). The request
  whose digits they are is the one confirmed, whichever `{id}` named. Digits of none delete them all
  (`surface.digits_wrong`); digits two of them share delete them all too (`surface.digits_shared`), rather than
  guess which, and the person asks again. A confirm with none spends nothing (`surface.digits_needed`). The 10
  minutes are the pending link's own. Once active it is a link like any other: the
  `linked` delivery and the "linked" email with its undo.
- The request's row is what makes the digits required, so it outlives its link by a day: the sweep of expired
  `verifications` rows cannot take it while the link still counts. Digits sent for a link with no such row are
  refused (`surface.link_gone`).
- The digits are the proof that whoever holds the account is looking at that chat now: they show only in the
  sender's chat and are typed only in the signed-in app. A stranger who knows an address gets digits that confirm
  nothing unless that account's owner types them, and learns nothing about the address.
- The address is kept nowhere: not in `surface_links`, `surface_calls` or a log. The limit's key is its hash, and a
  failed query is rethrown without its parameters. The service keeps nothing of the call but the answer, and the
  answer only until it is shown.
- An account made from the surface is §11.

### 10. Several accounts on one sender
A sender may hold an active link to each of up to five accounts (`ACCOUNTS_PER_SENDER`): a person with a work account
and one of their own talks to both from the one chat. An account still has one link. The unique rule on a sender
became sender plus account (migration 0409), and `surface_links.chosen_at` says which of a sender's links is the
current one. At most one has it: choosing an account clears it on the sender's others, under a lock on the sender.

- Adding an account works both ways a first link does: a code minted in that account's app and typed in the chat, or
  a link asked for with that account's address (§9). Either way it is confirmed in that account's own signed-in app,
  never from an account already linked. The confirm step says the sender is linked to another account (`shared` on
  the link's view), never which. A sixth account is refused (`surface.accounts_full`: a claim leaves its code unspent,
  a request answers as always and records nothing), and the confirm checks it again under a lock on the sender.
- Every other account linked to that sender hears of it: a line from the right hand in its DM, with its notification
  (`chat.body.surfaceShared`, which no run posted, so it never goes out on the surface), and an email
  (`surface_shared`) whose button opens the undo page for that account's own link. Neither names the new account. A
  link that only moves (the same account confirming the same sender again) tells nobody.
- One place at a time: an account and a workspace of it. An account added beside another is not the current one until
  the sender chooses it with the surface's command. Anyone can ask a person to type a code in their chat, and the
  account that code is from would otherwise read what they write next. Its `linked` delivery says so
  (`account.current` false), for the service to say how to switch.
  `GET /senders/{externalId}/workspaces` lists every place by account (`accounts[]`: the link's id, the address masked
  to its first character and its domain, the account's name, its workspaces with what waits unread), the current
  account first, and keeps the current account's own list at the top for a service from before.
  `PUT /links/{linkId}/workspace` takes a place, the account's link and one of its workspaces, and makes that account
  the current one. The app's own picker (§8) moves its own link's workspace and never which account the sender talks
  to.
- What followed the link follows the current link: a post goes to its account's DM in its workspace. What is tied to
  a link stays with it: a reply, an unprompted message, a nudge or a `linked` notice of an account the sender isn't
  talking to now still arrives. Posted answers, deliveries and the switch's answer carry `accounts` (how many the
  sender is linked to) and, past one, `account` (the masked address and the name), for the service to name beside
  the workspace.
- An approval is decided as the one account that may decide it: `decideSurfaceApproval` tries the sender's accounts
  in turn, the one its card was shown for first, then the current one, each with its own rights in the approval's
  workspace, and records the decision under the first that may. An account's rights never pass to another through the sender they share, and the call's
  row names the account that decided.
- Ending: `POST /links/unlink` takes a `linkId` with `asked` to end one account's link. Without it, and always for a
  changed identity, every link of the sender ends and each account hears of it. The app's settings end only their own
  account's link and say that the other stays, and the emailed undo ends only the link it was sent for. When the
  current link ends, in any way, none of the others takes its place, not even one chosen before: a message is refused
  (`surface.choose_place`) and the service lists the places. What they write was meant for the account that ended, so
  "Wasn't you? Unlink yours" never hands the chat to the other account.
- On a surface turn of a sender with several accounts, "# Where you are" names the workspace and the account this
  conversation answers for and lists the other places as quoted data: the same account's other workspaces, then each
  other account by its masked address and name with its workspaces. The command that moves the person is the same
  (`/workspaces`), and still no tool does.
- An account off the list of who may link (`SURFACE_ONLY`) carries nothing: it is left out of the sender's places,
  and a sender who was talking to it chooses among the others.
- Each link keeps its own nudge settings, so a sender may get one nudge a day for each account. The words a tap on a
  nudge's own summary button stands for go to that nudge's place, not the current one: `POST /messages` takes the
  nudge delivery's id as `nudge`, and core posts in the workspace that delivery was for, on its link, while that link
  is still the sender's and the person can be answered there (else `surface.no_workspace`). The sender's choice of
  place stays as it was, and the answer arrives as any reply from another place does, named with its workspace and
  account. The place comes from core's own row, never from what the service or the person names.
- The version before this reads a sender's active link with an unordered select. While it still serves beside this
  one, or after a rollback, it may pick a link the sender never chose (an account whose code someone got them to
  type), and then post what they write, and decide approvals, as that account. So a rollback past this version needs
  a manual step first: drop every unchosen link of a sender who has another active link (a sender left choosing
  among several keeps none and links again), and close the open reaction deliveries the version before can't list.

  ```sql
  begin;
  delete from surface_links l
  where l.status = 'active'
    and l.chosen_at is null
    and exists (
      select 1 from surface_links o
      where o.surface = l.surface and o.external_id = l.external_id and o.status = 'active' and o.id <> l.id
    );
  update surface_deliveries set taken_at = now(), outcome = 'dropped'
  where kind = 'reaction' and taken_at is null;
  commit;
  ```

### 11. A new account from the surface

A person with no account gives an address in the surface's form (§9) and gets one without opening the app. There is no
sign-in by code: the code proves the address once, with the rules of every emailed code (`email-codes.ts`).

- `POST /link-requests` for an address with no account, while anyone may sign up (`signupOpenToAll`) and the server
  sends email, emails it six digits (`surface_code`): 10 minutes, 5 tries, 60 seconds between two, from the same 3
  emails a day per address, now counted by mailbox (`mailboxOf`). Sign-up closed or by invitation, an address held for
  an account that just left it, and a server with no account yet (the first one owns the installation) get nothing,
  as before. The answer is the one every address gets, so the service says the same lines to everyone: look at your
  email, a code is typed here, a button opens the app, where these digits are typed.
- `POST /link-requests/code { externalId, display, profileName, email, code, locale }` is the form's next step. The
  code works only for the sender and the address it was asked with. The row holds hashes alone, so the form sends the
  address again and nothing keeps it. A chat with no form gives `requestId` in its place: every `POST /link-requests`
  answer carries one, the address sealed for that sender with this server's key (`sealSurfaceAddress`), so the service
  keeps only what it cannot read. Everything but the right code is one `surface.code_gone`, an address with an account
  among them. A sender types at most 10 codes an hour.
- On the right code the account is made by Better Auth (`createProvenAccount`), so the sign-up policy and the sign-up's
  hooks run on it. Its address is confirmed and it has no password: the sign-in page offers to make one by email, and
  a provider that vouches for the address signs in to it. Its first sign-in method is recorded as `surface`.
- Its workspace is the onboarding's (`newWorkspace`, shared with `POST /organizations`), personal, named after the
  person, its onboarding left open for the app. Where new workspaces wait for a plan (ADR 0079) the account and its
  link are made all the same, and the answer says `ready: false` with the app's address.
  *Amended 2026-12-08:* with that, the answer carries `views`: one `plan` view (§12), so the person can pay from the
  chat. Empty when the workspace is ready, or waits for anything but a billing hold.
- The sender is linked at once, with no step in the app: they proved the mailbox and the chat together. The "linked"
  email with its undo goes to the address, the sender's other accounts hear of it, and §10's rule of who is current
  holds.

### 12. Views: pages of ours a link in the chat opens
The surface can't show an agent's live screen or a board. A link with the reply opens one page of core's own inside
the chat app's browser, built for one view, with no sign-in: an agent's screen (where its person may take control),
the board of the workspace's tasks, or one task. Code: engine `surfaces/views.ts` (the tool, links, sessions) and
`view-data.ts` (what a page reads); server `routes/app/views.ts` (`/api/app/view/*`) and `realtime/streams.ts` (its
socket); web `pages/view/*` at `/v`; the trackpad and its camera in `packages/client/src/lib` (`trackpad.ts`,
`screen-view.ts`, `screen-input.ts`), the last two and the trackpad's numbers shared with the phone app.
- The right hand asks with `send_view_link { view, agent?, task? }`, its tool alone, on a turn that came from the
  surface or in what it posts later while the conversation is there (§4). The model never reads a link, so none ends
  up in its words, its memory or a channel. The run's step keeps who it is for, and the link is minted when that
  reply's delivery is listed: `views: [{ kind, title, url }]`, at most 3, for the link and the person the reply goes
  to, while they may see it. Each listing mints its own, so a delivery listed twice never carries a dead one
  and never ends one already sent. The daily pruning deletes what ran out.
- The token is after the `#`: no server, proxy log or link preview gets it, and a fetch of the address opens nothing.
  The path names the view (`/v/board`, `/v/connect-ai`, amended 2026-12-09) and the token stays in the address, so a
  reload, back and forward, another tab or the address copied to another device open the page again while the link
  lasts. An older `/v#t=…` link goes on to its view's path. The page posts the token and gets a secret that it keeps
  in its tab's own storage and sends as a bearer, never as a cookie, which a chat app's browser may not keep. Both
  are kept only hashed, as rows of `verifications`.
- How long a link lasts goes by its kind (`VIEW_LINK_MS`, amended 2026-12-08 and 2026-12-09). Every link opens as
  often as its person likes until it expires: 48 hours from being sent, and a screen's 30 minutes, since its page can
  take control of the agent's computer. Each open is a session of its own that ends with the link, and the same link
  tapped again in the tab that holds a session goes on with it. A link that opened once within 10 minutes dead-ended
  people who reloaded, went back, or opened it on their computer, and made them ask for a new one each time.
  A link keeps at most 20 sessions at once (`VIEW_SESSIONS_PER_LINK`): one more open ends its oldest, so whoever taps
  now gets in and a leaked link grows no more rows than that. Its row keeps its last 20 opens (when, and the session
  each made) and how many there were in all, so reuse can be seen.
  A page that acts ends its link once it did what it is for (`endSurfaceView`): a secret saved or answered, an
  account, key or app connected, an approval decided. The link's row is locked, marked done and every session of it
  ends, so two pages answering at once write once; opening it again answers `view.done` (409), and the page says it
  was already done. A plan's link needs no mark: once the hold lifts its page says the workspace has its plan.
  A link works from any device the address reaches until it expires or is done: a forward, a screenshot, a shared
  screen, or browser history synced to the person's other devices. What keeps that acceptable: the short life of a
  screen's, the end at the first action of one that acts, and every request checking the link, the membership and
  the permission again. The bar says until when the page works.
- The page needs no session of the app. A session of the app that ended in the same browser (its saved snapshot
  finding none behind it) never sends `/v` to the sign-in: the web app's 401 answer (`backToSignIn`) leaves that page
  alone and only forgets what the old session held.
- Every request checks again that the surface is on, the link is active and that person's, they are a member of an
  active workspace, and they may see that object, by the app's own functions (`requireDesktopAccess`, `getIssue`).
  Anything less answers `view.gone`, the same as a link that never was. A screen's socket is checked the same way
  every 15 seconds, and within 2 of an input.
- A page reads only its view: a task's page its task, a board's page the tasks that person sees, a screen's page that
  agent's desktop. Never a terminal, a phone or another agent.
- Taking control is the app's own `startTakeover`, with its refusals and its notice to the agent's owner, and its
  control stream's audit row. Control the person holds in the app opens no control stream here until they take it on
  the page. A page that closes while in control lets go of it as a closed app does (`CONTROL_GRACE_MS`).
- Only an agent's desktop has a page. An agent with a browser and no desktop, and a person whose roles give the
  browser alone, use the app.
- Whoever has the link is taken for its person. What limits a link passed on is its time (48 hours, a screen's 30
  minutes), its end once a page of it did what it is for, and every request checking again the link,
  the membership and what its person may see. A stolen bridge token reads links as it reads replies, so it can open these pages as a
  linked person.
- *Amended 2026-12-08: paying from the chat.* A workspace on a billing hold (ADR 0079) gets a fourth view, `plan`,
  which core mints by itself and the right hand never asks for (`send_view_link` offers only the other three).
  Nothing is paid inside the chat app: the page has one button that mints the billing link with `from: "surface"`
  (`POST /api/app/view/billing-link`), whose `return` is `/v`. The billing service's own page takes the plan and
  Checkout, then sends the person back to `/v?paid=1` in the same tab, whose session says the payment arrived and asks
  `GET /api/app/view/plan` every 2 seconds until the hold lifts. It opens only for someone who may pay
  (`manage_billing`), as often as needed for 48 hours (amended 2026-12-09), answers `billing.off` on a server with no billing service and
  `billing.not_held` once the plan started. A self-hosted server never writes a billing hold, so it never mints one.
  - The kept message's card (`plan_hold`, from a surface turn) is a delivery with `planHold: true`, its `text` in the
    person's language: "choose a plan" for who may pay, "an owner or admin" for anyone else. It carries the plan view
    only with `GET /deliveries?plans=true`, since an older service can't read the kind. Every message from the chat on
    a hold gets its card, past the in-app rule of one every 6 hours: a person who missed its button would otherwise
    hear nothing.
  - When the hold lifts (`setBillingHold(null)`), the job `surface.plan_started` (one attempt) tells each linked person
    of that workspace that it is ready for its first plan, and answers their newest kept message (`answerNow`), whose
    reply goes out quoting it. With no AI to answer, the line says to connect one, with a `connect_ai` page for the
    right hand (`GET /deliveries?pages=true`; an older service gets the app's link instead). Connecting on that page
    answers the kept message (job `surface.answer_kept`). A no-AI card on a turn from the chat (no key, or an AI
    account signed out) carries the same page and goes out for every message, as a hold's card does. The line never
    says "payment": an operator lifts the same hold by hand. The job runs once every process's cached standing (5 s)
    has seen the lift, so the answer it restarts never meets the hold again. A card still waiting to be listed once the
    hold lifted is dropped.
- *Amended 2026-12-08: typing a secret from the chat.* A fifth view, `secret`, is a page with one field where the
  person types a password or key that never goes through the chat. It does not depend on the chat app's own forms.
  The value is in the page's field, one TLS request body and the sealed row alone: never in a message, a tool's
  arguments or result, a prompt, a job, an audit line, an event, the chat app's thread or the service's tables. It
  opens as often as needed for 48 hours (amended 2026-12-09). Its first answer ends the link (`endSurfaceView`), so
  it takes one: a Vault save ends it first, in the same transaction as its write, so a second answer sent at once,
  from this page or another of the link's, waits on the link's row and finds its page gone. The page names the workspace, and for a request the agent's
  purpose and the site or file it goes to, as the app's card does. No table of its own: grants and sessions stay rows of `verifications`. Code: engine
  `surfaces/views.ts` (grant, subject, `secretViewLinks`, `viewSecretPage`) and `surfaces/secret-view.ts` (the
  sends); server `GET /api/app/view/secret`, `POST /view/secret/vault`, `/answer`, `/decline` (30 sends per 10
  minutes per IP); web `pages/view/SecretView.tsx`.
  - *For the Vault.* The right hand asks with `send_view_link { view: "secret", secret: { kind, title?, website?,
    username?, keyName?, scope?, agents? } }` when the person wants to keep one or a task needs one. What is saved
    is checked then by the Vault's own rules (an https site, a variable name), the agents by handle (default: the
    right hand), and the team's falls back to their own for someone without `manage_credentials`, which the result
    says. The grant holds that draft and never a value. The page saves it as that person (`createVaultItem`, or
    `updateVaultItem` for the same key name or login, which changes the value alone and keeps who may use it; the page
    says it replaces one, `replaces`), and the right hand then says on the
    surface that it is saved, by name (`surfaceSecretSaved`). It does not wake: the next message carries on.
  - *For an agent's request.* A `request_secret` card a surface delivery carries goes out with a `secret` view and
    `card: null`, in place of the link to the app, while the request waits on that person (`secretViewLinks`). The
    page seals the value to the agent's computer as the app's card does (ADR 0027) and, by default where the card
    would offer it, also keeps it in the Vault for that agent (ADR 0144 §6). "Not now" declines it.
  - The service lists `secret` views only with `GET /deliveries?secrets=true`: an older one can't read the kind, and
    gets the card and its link as before.
  - *A key pasted anyway.* `POST /messages` takes a key-shaped token out of the text before the message is kept
    (`looksLikeApiKey`, the composers' own detector, now in `@agenteschat/providers/key-shapes`): it is kept as "•••",
    with `meta.keyHidden.name` (a voice note's caption too, carried in the clip's `via` until it is posted), and the
    answer says `keyHidden: true`, so the service keeps nothing of the text either.
    The model reads a line that says so and offers the page. Passwords in plain words, and secrets in a voice note's
    words, have only the prompt's rule: never repeat or use one, offer the page, suggest deleting the message.
- *Amended 2026-12-08: connecting and deciding from the chat.* Three more views open what the app shows as a card,
  each decided on the page as the linked person by the app's own rules, reusable like the others until it is done
  (48 hours; a page that connects or decides ends its link):
  - `connect_ai`: `offer_connect_ai` on the surface turn itself sends this page instead of being refused. Amended
    2026-12-09: the page is the app's own "Conectar uma IA" (`AiPicker`, `KeyPanel`, `AddAccount` on the page's
    session through `SignInHostContext`), with every plan the app signs in (Claude, ChatGPT, Gemini, Grok, Cursor,
    Devin, OpenCode, the coding plans' keys), every maker's key and "Outro provedor" (`EndpointForm`, its models read
    with `POST /view/connect-ai/endpoint-models`; public https addresses alone on every server, since the page's
    link is no sign-in). It signs in through the CLI on the computer of the first agent offered, else
    the first of the workspace's the person may use (`POST …/account-logins` as that person, `kind` and `provider` as
    there; a code or a plan's key sealed in the browser to the computer's key; `DELETE /view/connect-ai/sign-in`
    stops it), and moves the agents offered onto the account (`PUT …/brain`, their own rights).
    Or it adds the workspace's API key or its own endpoint (`createCredential`, `manage_credentials`, checked with
    the provider first, an endpoint's models tested; the first key becomes the default), settled as the app's
    `settleSavedKey` settles one: on the team's right hand among the agents offered (the workspace's AI), else on the
    one agent offered, else made the default only where the default can't think (also where the person may not set
    up that agent, as the app's toast leaves it). An endpoint none of whose models passed its test is kept and the
    page stays open, its form filled in again to fix. The key is in one request body and
    the sealed row alone. Before the new ways, the page lists what the person already has for the first agent offered,
    as the app's Connect an AI does (`GET …/brain` accounts and, for `manage_credentials`, the workspace's keys; for
    several agents only accounts that serve all of their owner's agents, and no key), and one tap uses a row
    (`POST /view/connect-ai/use`, `PUT …/brain` or the key tried first, then put on the agent). Rows that sign an
    account in once more stay in the app, since the page begins only new sign-ins. Each acting route changes the
    agents in the transaction that ends the page: two pages of one link never both do, and a step the app refuses
    leaves the page open to say why.
  - `connect`: `offer_connect_app` on the surface turn sends this page for a catalog connector or a
    one-click server (a member's own where they can't connect it for the team), and for Gmail, Outlook or a Postgres
    database named in words. The page starts the app's own sign-in with its return set to `/v/connect` (`returnTo: "view:"`,
    a mailbox's `from=view`): the callback puts what the provider sent in the fragment of `/v/connect`, then the page
    puts the link's token back there, and the tab that holds
    the page's session finishes with `POST /view/connect/complete` (the state must be one this page started, for this
    person and workspace). A database takes its connection string on the page (`createDatabaseConnection`, tested
    first). The page is sent only for one that signs in here (`signsInByOAuth`): a server by address alone stays a
    card in the app, and for one that takes a key alone the right hand says it is typed in the app. A service in both
    lists (Linear, Sentry, Meta Ads) connects as the app's store lists it.
  - `approval`: an approval card goes out with this page and `card: null` while its linked person may
    decide it (`getApproval`'s `canDecide`, pending), beside its buttons too: the service may decline to draw them,
    and sends the page only then. The page shows the request as the
    app's card does and decides it with `decideApproval` as that account, kept as decided on the surface.
  - A nudge carries a page for each request that waits on the person (approvals, and agents' requests for a secret),
    oldest first, at most 3 (`waitingViewLinks`). An approval from a confidential thread (ADR 0190) keeps no title
    on its notification, and its page is titled "Approve or refuse a request".
  - When a page connected something, the right hand says so on the surface (`surfaceConnected`). The service lists
    these views only with `GET /deliveries?pages=true`, so the service ships first: a core that offers these pages
    to a service that doesn't ask for them would have the right hand point at a button that never arrives. Code: engine `surfaces/views.ts`, `surfaces/connect-views.ts`;
    server `/api/app/view/connect-ai*`, `/view/connect*`, `/view/approval*`; web `pages/view/ConnectAiView.tsx`,
    `ConnectView.tsx`, `ApprovalView.tsx`.

### 13. A message to a teammate's chat, asked for in so many words
Added 2026-12-08. A person who tells the right hand to reach a teammate on the surface ("send it to her <surface>")
gets that, where the teammate has a link. Nothing in the schema changes.
- The model decides it from the person's words and says so with `send_dm`'s `outside_chat` flag, listed only to the
  right hand and only while the bridge is on. The flag's own description and one sentence of the surface turn's line
  say when: asked in so many words, never from habit or a guess. Without it `send_dm` is as it was.
- `send_dm` takes the flag only when the message that started the run is the person's own words (`triggerPerson`):
  not one posted with a token or through an AI app, not a forwarded one, not another agent's. When the run read a
  page, an email or other outside content, that message must also name the surface and the teammate (full or first
  name, @handle or email, as whole words), so a line in what it read can't send anything there. Otherwise the message
  goes to the app alone, with no line naming who asked.
- `planSurfaceRelay` (`surfaces/relay.ts`) lets it out only for a person's own request (never a routine's), to a
  member of the same workspace whose own link is active on an account allowed to use the surface, whom the right hand
  may talk to, and to whom the requester could write a DM in the app anyway (a member who may post). The teammate's
  consent is their link: linking says the right hand may write to them there about their workspaces. The link must
  also have been written from in the last 30 days (`lastSeenAt`, as nudges require): anyone can get a person to type
  a code, and a link nobody chose was never written from, as only the account a chat talks to takes its messages
  (§10), so it carries no relay. One the chat chose and then left for another of its accounts still gets it, named
  with its workspace and account as any delivery from another place is, and the chat's choice stays as it was. Their stop word is the service's to keep (below).
- Limits, counted from the deliveries of the last 24 hours, sent or not: 3 from one person to one teammate
  (`RELAY_PER_PAIR_DAY`: a message and a follow-up or two, never a conversation carried on through the right hand)
  and 10 to one teammate from everyone (`RELAY_PER_RECIPIENT_DAY`: their chat stays theirs, and a busy workspace
  waits in the app), and 20 from one person to everyone together (`RELAY_PER_REQUESTER_DAY`: a few notes, never a
  mailing through other people's chats). The 10 are the chat's: a sender linked to several accounts (§10) gets 10 a
  day across all of them, not 10 each. Past any of them, the message stays in the app. Every message sent with the flag carries
  `meta.surfaceRelay`, the requester's name only on one allowed out, so one refused stays in the app even while the
  teammate's own DM is on the surface (§4), instead of going there unprompted past the limits. Nor does an unprompted post of a run another
  member started (by the run's person, or its routine's creator) go to the teammate's chat while their DM is on the
  surface: another member's request reaches it only as a relay. They are counted again under a lock on the
  teammate's chat, then one on the requester, when the delivery is written, so runs relaying at once can't pass them.
- The message is the right hand's in the teammate's DM with it, as any `send_dm`, starting with a line in the
  teammate's language that says who asked (`chat.body.surfaceRelay`, "<name> asked me to tell you:"), the same in
  the app and on the surface. It carries `meta.surfaceRelay { byUserId, name }`, which no client can write: the name as the line
  carries it, so a later rename doesn't make the service's notice name someone else.
- Its delivery is written by the tool before the message's `notifications.message` job, which then sends no in-app
  notification: as for a reply, the teammate hears of it in the app only when it isn't sent (`unsent`, or not taken in
  5 minutes). The row is a `reply` with no `in_reply_to` whose message a run posted, so it is unprompted and listed
  only to a service that asks for unprompted deliveries: an older service never sends it past the stop word. It is
  listed as `kind: "relay"` with `relay { from }` (the requester's name as sent) beside `orgName`, so the service can tell
  it from a reply.
- The service treats it as a first message: refused after the teammate's stop word, and outside its chat app's own
  window sent as a notice of its own that names the requester and the workspace, with the waiting message sent once
  the teammate opens the window. It reports the delivery `sent`
  once the message or its notice went out. Since that may be the notice alone, a relay's `sent` leaves the DM unread
  in the app, unlike a reply's.
- The tool waits up to 15 seconds for that report, then tells the right hand what to tell the requester, all of it
  true: it went to the teammate's chat (as the message, or as a notice there to open it), the chat could not take it
  now (the service gives no reason, so the tool guesses none), it is still on its way
  (and stays in the app if it can't go), the teammate has no linked chat it may reach, or a limit held it.
- So a member learns whether a teammate of the same workspace has a linked chat the right hand may reach, and that
  the teammate may have told it to stop. That is accepted: it says nothing about where or what, the teammate chose
  to link, and members of a workspace already see each other there.

### 14. Reactions, both ways
A reaction in the chat and one in the app are the same reaction, for the person's and for the agents'. Nothing new is
stored but the delivery's kind, `surface_deliveries.kind` takes `reaction` (migration 0410), and the service's own id
of a message from the surface, in its `meta.via.inboundId`.
- In: `POST /reactions { externalId, messageId or inboundId, emoji, replaces? }` is the linked sender's reaction added
  (`emoji`), changed (`emoji` and `replaces`) or taken away (`emoji` null, `replaces`). The chat says only what a
  reaction is now, so the service passes the one it last passed for that message as `replaces`. `messageId` is the core
  message the service knows the chat message by: the one a message it sent carried (any part of a reply it split goes
  to that one message), or the one a message it posted became. For the person's own message the service may send
  `inboundId` instead, the id it posted the message with: a voice note's message is posted later by its job, so the
  service never learns its `messageId`. A reaction to something with no core message (a line of the service's own, a
  template) never reaches core. The checks are a post's (§3: the active link, a member, a
  right hand that may talk to them, 30 a minute), and the reaction is the person's own through `addReaction` and
  `removeReaction`: access, realtime `message.reactions`, a 👍 or 👎 on an agent's reply as feedback, and the author of
  a person's message told, as in the app. Only on a message of their DM with the right hand in the workspace their
  link answers in (§7): one elsewhere, or gone, answers `dropped` and changes nothing, and so does an emoji the app
  can't store (`replaces` still goes). Never a message, and no read mark; a run only for a 👍,
  in any skin tone, on a question the right hand asked them (ADR 0131, addendum of 2026-12-25).
- Out: when an agent reacts (the `react` tool, or the router's acknowledgement) to a person's own message that came
  through the bridge (`meta.via.kind = "surface"`), on the link that is still theirs, while they are a member and their
  latest message there on that link is younger than 23 hours (`SURFACE_REACTION_WINDOW_MS`, an hour inside the chat's
  own window as the service counts it), and in the workspace the link answers in, one `reaction` delivery is queued
  for that message, one per reaction: an open row may already be on its way with the one before. The listing reads
  the reaction as it is then, the latest any agent gave there (the chat holds one reaction per sender, and every agent
  speaks there as one account), with `+1` and `-1` as 👍 and 👎, or null when none is left, and the message's
  `inboundId` when core has it. No path takes an agent's reaction away today, so a null is only the contract's.
- Listed only to a service that asks (`GET /deliveries?reactions=true`): an older one would read it as a reply and
  send the person's own words back. The service sends it as its chat app's reaction to the message the person sent
  there, and refuses it, reporting it unsent, for a person who sent its stop word, outside its window, or for a message
  it has no record of. Never a message: nothing quoted, nothing counted as a reply or against a spending limit. Sent,
  unsent, taken late or not at all, it never becomes an in-app notification, and the agent's reaction
  tells the person nothing in the app once its delivery is queued: the message in the app shows it.
- A reaction a person makes in the app never goes out: they would see their own reaction twice, and the chat has no
  way to show it as theirs.
- What the agent reads: on a surface turn, the turn's line says a reaction it adds with `react` to the person's message
  from the surface shows there too (§6).

### 15. Questions answered with a tap
A question with a few options goes out as options to tap, and the tap is the person's own answer, as in the app.
Nothing new is stored.
- What counts (`surfaces/questions.ts`): an `ask_user` question with choices, a choice card of one question
  (`ask_choices`), a vote (`start_poll`) and an event proposal (`propose_event`), with 2 to 10 options, still open, and
  for this person (the question's addressee or anyone, the event's requester, one who has not voted). `ask_choices` and
  `start_poll` are no longer refused on a surface turn. A choice card of several questions is not one: it goes as any
  card, and the turn's line asks the model for one question at a time. Nor is a vote that takes several options: a tap
  is one option, which would replace the person's earlier ones.
- Listed on the reply as `question { id, title, options[{ id, title }] }`. `id` is the message that asks, so an answer
  is checked against the delivery that carried it. An event's `title` is the card's line in the person's language with
  its start and end in their zone and who it invites, as the app's card shows them, and its options are the app's own
  two buttons, `confirm` and `dismiss`. The other options' ids are their places, `0` to `9`. An event proposal's
  `text` is that line too, as an approval's is.
- `POST /questions/{questionId}/answer { externalId, option }`: only for a question listed to one of the sender's links
  in a delivery not reported unsent nor fallen back to the app, answered as that link's account by the app's own call
  (`answerQuestion`, `answerChoices`, `votePoll`, `confirmCalendarProposal`, `dismissCalendarProposal`) with its checks,
  20 a minute a person. A tapped choice card's reply carries the surface's `via` as typed words do, so the run it
  starts answers on the surface (§3). `already_answered` and `closed` change nothing. Anything else is `surface.question_gone`, one
  answer for each case.
- Typed words still answer as before: they are the person's message (§3).

### 16. A follow-up is read against the last talk in its own chat
The surface and the app feed one conversation, but the person's chat shows only what was said there. "Is that one
final?" written on the surface is about the last thing in that chat, though newer talk in the app stands between.
- On a turn whose message came from the chat surface, the agent reads one block with the last 6 messages of that chat
  from the last 90 days (`lastTalkThere`, `context.ts`): the person's by `meta.via`, the right hand's by a `reply`
  delivery that was sent or is on its way, so what never went out there is never shown as if it had. A short follow-up
  is read against them first; plain words win, and so may talk elsewhere from minutes ago. They are a record: what
  was done is not done again, a request with no answer there is checked before the agent says where it stands (it may have
  been answered in the app, be under way, or have failed), and forwarded words are marked as someone else's.
- One query, on those turns only. No block when the message quotes one, when nothing from elsewhere (a thread the
  person wrote in counts) stands between, or for a message typed in the app (which shows the whole conversation), from
  a surface whose replies stay in the app (ADR 0322: "this" there is the post it answers) or from an app connected by
  MCP (which names no chat of its own).
- It is a per-turn block read whole: the cached prompt doesn't change, and a resumed session reads it too.
- A message steered into a run at work carries `viaLine` and no block; `read_conversation` names the surface as well.
- `reply` rows are kept 90 days for this. They hold ids, no words. Nothing else opens by them after 7 days.
- Rejected: a conversation per surface. What was started in one place is followed up in the other, and one memory of
  both is what makes that work.

### Later
What a surface may send first, and a confirmation for sensitive acts, are later decisions, each with its own ADR. ADR 0226 settled the confirmation: there is none of its own. A surface turn follows the app's approval rules, and a few simple approvals the person may decide are decided on the surface with two buttons, the rest in the app. The first thing a surface sends first is the unread nudge, ADR 0234. The second is what the right hand posts by itself while the person's conversation is on the surface (§4). The third is a message a teammate asked the right hand, in so many words, to send there (§13).

## Consequences

- A server without `SURFACE_BRIDGE_TOKEN` runs as before: empty tables, no new listener, no row in the apps.
- A self-hoster can connect any chat app by writing a small service against this contract.
- A stolen bridge token can post as any linked person into their own DM with the right hand (which then acts with the
  right hand's grants, by the workspace's approval rules, and keeps rules, memories and routines in that person's name, ADR 0250), approve or refuse what a linked person was sent with buttons (ADR 0226), read every reply to linked people and its files, claim a code someone
  gives away (the owner still has to confirm, seeing a `display` the token wrote), unlink anyone, read the names of a
  linked person's workspaces with how much waits unread in each and the masked addresses and names of the accounts a
  sender is linked to, and move their link between those places. It can send a new
  address its code within the limits of §11, and makes an account only with what that mailbox got. It can't sign in,
  read other conversations or workspaces, or reach the operator API. Unsetting the value and restarting stops it.
- Replies read on a surface are not pushed or put in the inbox, unless the service couldn't send them within 5 minutes.
- Up to a second of extra delay per reply while the service polls, and one indexed query a second.
- Every new string ships in every ready language in the same change.
