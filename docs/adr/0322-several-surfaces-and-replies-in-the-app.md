# 0322. Several surfaces on one server, and a surface whose replies stay in the app

- Status: Accepted (a message goes to the workspace it is about: ADR 0326)
- Date: 2026-12-20 (§6 to §10 added the same day)
- Extends: ADR 0187 (outside chat surfaces), ADR 0117 (outside content), ADR 0250 (whose words count)
- Code: config `packages/config/src/schema.ts` (`SURFACES`) and its rules in `index.ts`; engine
  `packages/engine/src/surfaces/config.ts` (`setSurfaces`, `allSurfaces`, `surfaceById`, `surfaceOn`, `replyInApp`,
  `surfacesFromConfig`), `links.ts` (the surface passed to minting, claiming, unlinking and a sender's links;
  `linkSurface`), `inbound.ts` (`postFromSurface`'s surface and `context`), `deliveries.ts` (`viaOfRun`, and
  `surfaceOfRun` and `surfaceConversation` counting the chat surface alone), `outside.ts` (`meta.outsideContext`),
  `context.ts` (`appSurfaceTurnLine`, `outsideContextNote`, `viaLine`); server `apps/server/src/surface/app.ts`
  (the token decides the surface, `APP_SURFACE_ROUTES`) and `operator/app.ts`, app routes
  `apps/server/src/routes/app/surfaces.ts` (`surfaces[]`, a code's `surface`); client `lib/surface-links.ts`
  (`surfacesOf`, `surfaceViaName`, `surfaceMarkUrl`, `SURFACE_LINK_RESULTS`, `linksShown`), `lib/reply.ts`
  (`outsideQuotesOf`, `postAuthorUrl`), `lib/settings-nav.ts` (`links` under `account`); web `components/SurfaceLink.tsx`
  (`LinkedAccountsSection`), `routes/surface-link.tsx`, `pages/settings-sections.ts` (`links`), kit
  `packages/ui/src/components/Avatar.tsx`; phone `features/me/SurfaceLink.tsx` (`LinkedAccountsPage`),
  `app/(app)/(main,sheet)/me/linked-accounts.tsx`, `features/links/app-links.ts`; db `surface_links.avatar_url`
  (migration 0484); contract `apps/server/test/surface-openapi.json`

## Context

ADR 0187 bridges one surface per server, a chat app where the person reads the right hand's answers. Another kind of
place wants the same door: a public social network where a person mentions the server's account in a post ("send
this to Bea and put it on our board") and the right hand acts in their workspace. Two things differ from a chat:

- The place is public. Nothing of a workspace may be posted there, so the right hand's answer has to be read in the
  apps, as an ordinary message with its ordinary notification.
- A post often replies to or quotes someone else's post, which is what the person is talking about. Those words are
  not theirs, yet the person's own words should keep counting as theirs (ADR 0250): marking the whole message as
  forwarded would stop a rule or a memory they ask for.

A server that already bridges a chat must keep it, with no change to its environment.

## Decision

### 1. A registry of surfaces, each with its own token
- `SURFACE_BRIDGE_TOKEN`, `SURFACE_NAME`, `SURFACE_OPEN_URL` and `SURFACE_ONLY` stay one surface, unchanged.
  `SURFACES` adds more: a JSON array of `{ token, id?, name, openUrl, only?, reply? }`, each field as the variables of
  the first set it. It is secret (it holds tokens). Every token is at least 32 characters and differs from every other
  token; ids differ (what rows and `meta.via.surface` store: `id`, else the lower-cased name, §7).
- The bearer token of a call to `/api/surface/v1` decides which surface it speaks for (every token compared in
  constant time). Codes, claims, unlinks, a sender's links and posted messages are that surface's: a code works only on
  the surface it was minted for (its row names it; one minted before names none and is the chat surface's), and a
  sender is known per surface. A person holds one active link per surface (the unique index on account and surface
  ADR 0187 already had).
- A sender linked to several accounts on an `app` surface has no place there to choose which one they talk to
  (ADR 0187 §10): the account that confirmed last takes their posts, and when its link ends the oldest one left does,
  never `surface.choose_place`.
- The operator listener starts when any surface is set. Caps across senders (§1 of ADR 0187) are the chat surface's
  as before; each `app` surface has its own, and the `surface.cap_reached` event names the surface.

### 2. Where replies are read: `reply`
- `chat` (the default, and always for `SURFACE_*`): ADR 0187 as it is.
- `app`: nothing is ever queued for the surface (no reply, `linked` notice, unprompted message, relay, nudge or
  reaction). Its token opens only `GET /health`, `POST /links/claim`, `POST /messages` and `POST /links/unlink`
  (404 `not_found` elsewhere), and the OpenAPI document.
- A server bridges at most one `chat` surface (the config refuses more). Deliveries, nudges, reactions, relays, views
  and the surface's approvals and questions all speak for that one, `surfaceOn()`. Several would first need a rule for
  which chat a relay or an unprompted message uses.
- "Where the person last wrote" (ADR 0187 §4) counts only the chat surface: a message from an `app` surface makes the
  turn and the conversation the app's, so the answer stays in the app even when the person has a chat linked too, and
  their next message on the chat moves it back. The tool policy, the "said means done" path and the view links follow
  the same rule, so an `app` surface's turn is an app turn: cards, approvals, questions and secret requests are
  decided in the app.

### 3. The turn knows it came from a public post
- `viaLine` says the message was posted publicly on the surface, mentioning the workspace's account, and that the
  reply is read in agentes.chat. On such a turn the DM's "# Where you are" says the same and that nothing it writes
  goes there, so it answers as in the app.
- A key in the post is hidden as on a chat (ADR 0187 §12), and the line tells the agent the key is public and should
  be replaced, with no view link (there is none for an `app` surface).

### 4. Outside context beside the person's words
- `POST /messages` takes `context`: JSON, at most 3 posts `{ kind: "replied_to" | "quoted", author, name?, text
  (≤ 24,000, a long article's words), url? (https), createdAt? }`. Core keeps them as `meta.outsideContext`, cut to
  size, a key in them hidden.
  `text` stays the sender's own words and keeps `meta.ownWords`.
- The agent reads each post after the message, labeled as someone else's words and inside the `<external_data>`
  envelope (ADR 0117), on every later turn that has the message in its history too. So a message carrying
  `meta.outsideContext` marks a run as one that read outside content exactly as `meta.readOutside` does (ADR 0117
  §4): when it woke the run, was steered into it, or sits in its conversation, which for a DM means among its 30
  newest top-level messages. Until 30 more push it out, every run there, turns typed in the app included, is marked:
  the `remember` address check and credential masking apply, every message it posts carries `meta.readOutside`
  (its replies, its `tell_agent`, `hand_off` and `ask_agent` notes, which other agents read as relayed outside
  content), and a relay to the person's chat surface must be asked for by name. A narrower mark (the waking message
  alone) was rejected: those later runs still read the posts, and the marks exist for what a run reads.
- A long post is read whole while its message is recent. In a message the history cuts (past the last eight), and in one
  handed to a turn at work (whose text is cut to a size, so a post could push out the message after it), a post over
  1,500 characters reads as its start, and `expand` with `<message id>#<n>` reopens the n-th whole; that answer marks
  the run as one that read outside content. A post that fills the limit and ends with "…" was cut by its service
  (`cut`), and the agent is told it reads only the start.
- The apps show each post as a quote line on the message (`@author` and an excerpt), with no message of ours to open.
  The phone shows the first one in the reply quote's place. Each line opens its post on the surface and its author's
  profile there when it has the post's address (§10).

### 5. The apps list every surface
- `GET /api/app/me/surface-links` lists `surfaces[]` (`id`, `name`, `reply`, `allowed`, `links`, `workspaces`), and
  keeps `surface`, `allowed`, `links` and `workspaces` as the chat surface's entry for apps from before.
  `POST /organizations/{orgId}/surface-link/code` takes `surface` (an id; absent, the chat surface). Confirming,
  choosing the workspace and unlinking go by the link, whose surface the server knows.
- `GET /api/app/auth-config`'s `surface` is true when any surface is bridged, an `app` one alone included: it is
  what tells the apps to ask for the list.
- Settings shows one row per surface (Linked accounts since §8). An `app` surface's row, dialog and recorded consent
  say what it does in its own words, its dialog opens in place (the emailed `?link` is the chat surface's), and it has
  no unread reminder.

### 6. A surface's own sign-in page comes back to the app
An `app` surface links through a page of its service (sign in on the network, then the service claims the code). That
page is the service's, never a page of core's, and people should not stay on it: whatever happens there, it sends the
person back to `${PUBLIC_URL}/surface-link?surface=<id>&result=<pending|denied|expired|failed>` (a 302).
- `/surface-link` is a page of the web app with no workspace in its address, since the service knows none. Signed in,
  it sends the person to Linked accounts in the workspace they were last in (`landingFor`), with that surface's
  dialog open (`?surface=&result=`); signed out, to sign-in, then back there.
- `pending`: the dialog shows the confirm step of the link that waits, as it would have had the person stayed on it.
  `denied` (refused on the network), `expired` (the sign-in or the code ran out, or the code was used) and `failed`
  (the network or the service failed): the dialog's first step, with one line saying what happened over the button
  that opens the page again. An unknown `result` is none. Closing the dialog takes both out of the address.
  `pending` with no link waiting once the list loads (its 10 minutes ran out, or another device confirmed or dropped
  it) reads as `expired`; until the list loads, the dialog shows a spinner and makes no code.
- The dialog opens an `app` surface's page in the same tab, so coming back lands where the person was, and shows no
  code to type or scan: the page carries it. A chat surface's opens in another tab as before (it is a chat app).
- The desktop app sends other sites to the system browser, where the sign-in page then returns. There the dialog
  opens the page in the browser and waits as a chat surface's does: reading the links again brings the confirm step,
  but `denied`, `expired` and `failed` show only where the sign-in page ran (a browser tab, the phone).
- The phone opens `/surface-link` from the universal link at its own Linked accounts with the same sheet; a phone
  that leaves it to the browser lands on the web's, and the phone's sheet reads the links again when the app comes
  back to the front.

### 7. The sender's picture, and a name that is a symbol
- `POST /links/claim` takes `avatarUrl`: an `https://` address of at most 500 characters, or null. Core keeps it on
  the link (`surface_links.avatar_url`) and lists it to the apps, which show it in the confirm step beside the sender
  and on the linked row (web and phone), initials while it loads or when it fails.
- The apps load it straight from the surface's own image host, with no referrer. The web app sets no `img-src`
  limit (its CSP is `frame-ancestors`, `base-uri`, `object-src` and `frame-src`), and the phone loads any `https`
  image. No proxy through core: fetching an address a bridge sent would let a stolen token make the server reach
  hosts of its choice. A stolen `app` token could instead show a picture of its choice to a person it linked, which
  reaches their browser from that host: it learns their address when they open their settings, nothing more.
- A surface in `SURFACES` takes `id` (lower-case letters, digits, `-` and `_`, at most 32), what rows, codes and
  `meta.via` store; absent, the lower-cased name as before. So the name people read may be a symbol (a network whose
  mark is a letter) or change its capitals without ending a link. The apps find a surface's mark by its id
  (`/connectors/<id>.svg`) and name a message's surface by the server's name for that id. A surface already in use
  that adds `id` sets it to its lower-cased name of before: any other id leaves its links, codes and `meta.via` behind.

### 8. Linked accounts, out of Notifications
- The surfaces' rows and their settings (the workspace that answers, the unread reminder and its hours) are Settings
  › Your account › Linked accounts on the web (`/settings/links`, a tab beside Notifications) and Você › Linked
  accounts on the phone (`/me/linked-accounts`). A link is an account on another app, not a notification setting: it
  sits with the account's other sign-ins.
- Shown to an account some bridged surface lets link (`linksShown`); while the list loads, only when it is the
  section opened.
- `/settings/notifications?link=…`, which emails sent before, opens Linked accounts with the same dialog, on the web
  and from the phone's links. The link request email names `/settings/links?link=asked`.

### 9. The answer to a posted message names the person's language, as a fallback
`POST /messages` answers `locale`, the account's app language. A service that writes to the sender about the message
(an `app` surface's short public acknowledgement) writes in the language the message's own words are in, judged from
the words themselves: a person may use the app in one language and post in another. Only when the words are too
short or unclear to tell does it use `locale`, then English. A network's own language tag is never used: it can
label a short post with a language it is not in.

### 10. A post's address
- `POST /messages` takes `url`, the sender's own post on the surface (https, at most 512 characters), kept as
  `meta.via.url`. The apps' "via <surface>" mark opens it (a new tab on the web, the in-app browser on the phone),
  and keeps its sentence in the tip (a long press) on the web and in the screen reader's hint on the phone.
- A context post's `url` opens from its quote's words. Its author's handle opens their profile when the post's
  address names it: the address up to its first path segment, when that segment is the handle with or without its
  `@` (`postAuthorUrl`). Core never builds an address from a handle: the surface's address shapes are its service's,
  and an address the service didn't give could lead anywhere. An address that doesn't name the author leaves the
  handle as words.
- The agent reads each address beside its message, the person's own post and each context post's, as quoted data,
  and the turn line of a public post asks it to include a post's link whenever it passes the post on (a message, a
  task, a note), so the teammate who gets it can open the original.

## Consequences

- A server with only `SURFACE_*` runs as before; its links, codes in flight and deliveries are untouched.
- A stolen `app` token can link a sender (its owner still confirms in the app), post as a person it linked into their
  DM with the right hand, with outside context beside it, and end that surface's links. It reads nothing: no
  deliveries, files, places or approvals.
- A post that replied to or quoted another keeps the person's DM with the right hand marked as reading outside
  content for its next 30 top-level messages (§4): asking it to send that post to a teammate reaches the teammate as
  relayed outside content, which is what it is.
- Post text is kept as a message and its context in `meta`, like any message: an `app` surface's service decides what
  it keeps on its side. A post deleted on the surface after it was sent is not deleted here.
- Every new string ships in every ready language.
