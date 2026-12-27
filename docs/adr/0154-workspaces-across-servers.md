# 0154. Workspaces across servers in the phone and desktop apps

- Status: Accepted
- Date: 2026-11-07
- Amends: 0035 (the phone app held one server and one session; moving to another signed out), 0036 (the desktop app's
  servers and workspaces were two separate lists)
- Code: server `routes/app/account.ts` (`GET /me/unread`), engine `notifications.ts` (`notificationCountsByOrg`),
  `push.ts` (`PushDeps.server`, `data.server`), `jobs.ts` (`pushServer`); client `api/http-client.ts`
  (`account.unread`); phone and desktop as below

## Context

People use more than one agentes.chat: a workspace on agentes.chat Cloud and their team's self-hosted server, say.
The phone app kept one server and one session: moving to another signed out, its server screen opened only while
signed out, and its workspace list showed the current server's alone. The desktop app kept a list of servers, each
signed in through the window's per-origin cookies, but its workspace menu (the web sidebar's) showed only the server
open in the window, with no unread counts, and notifications came only from the workspace open.

## Decision

One list of workspaces, grouped by server, in both apps; switching keeps every server signed in.

### 1. The server

- `GET /api/app/me/unread`: `{ organizations: [{ orgId, unread, waiting }] }`, the inbox counts of every workspace the
  person reads (`notificationCountsByOrg`), so an app asks each server once instead of once per workspace. Both apps
  show this `unread` as the workspace's number in the list.
- Phone pushes carry `server`, the origin of the server's `PUBLIC_URL`, so a phone signed in to several servers opens
  the push's workspace on the right one.

### 2. The phone

- One session per server: the auth client's `storagePrefix` is per server, the servers signed in to are a list in
  secure storage, and the session of the server saved before this change moves to its server's prefix once (no new
  sign-in). Only one account per server; another account on the same server is left for later.
- What belonged to the one server is per server: the remembered workspace, the push token's registrations, the chats
  snapshot and outboxes (a queued message or voice note goes to the server it was written on).
- **Workspaces** in Você is always there, with the total unread. Its screen lists every workspace of every server signed
  in to, under a header per server, each with its unread count (`/me/unread`, the current server's live from its own
  data). Tapping one on another server switches to it without signing out.
- **Adicionar workspace**, at the end, opens a pushed screen with two ways: a new workspace on agentes.chat (signed in
  there already: its creation; otherwise sign in or create an account there, then its creation), or the team's server
  by address or QR code. Adding a server makes it the current one: signed in there already, its workspaces; otherwise
  its sign-in, with a way back to the workspace before. Nothing signs out. On any server but agentes.chat, "Novo
  workspace" comes first: a new workspace on that server, its creation over the app.
- Signing out of a server signs out of that one only: its push registration, session, per-server values and the
  notifications it left in the phone's tray go (`clearPushesOf`; for a session that ended by itself, once the app is on
  that account); the others' and the phone's own preferences (theme, sounds) stay.
- Push: the phone registers its token with every server signed in to (again when the token changes). A tap reads
  `server`: on another server it switches there, then opens the workspace and place. A push without `server` (an older
  server) belongs to the current one.

### 3. The desktop

- The app reads every other server's workspaces and unread counts itself: Rust takes that server's session cookie from
  the webview's store (`cookies_for_url`, the same cookies the window uses) and calls `GET /api/app/me` and
  `GET /api/app/me/unread` like the phone does (no `Origin`, `X-Agentes-Client: mobile`), every minute and when the
  window gains focus. The server open in the window reports its own from the page.
- The web sidebar's **Seus workspaces** lists them grouped by server, with unread counts; "Adicionar workspace" opens
  the welcome window in an add-a-workspace mode: a new workspace on agentes.chat, or the team's server. It takes the
  place of "Novo workspace" on agentes.chat; on any other server "Novo workspace" stays, under that server's own
  workspaces, since that window can't make a workspace there. Choosing a workspace on another server switches the
  window there.
- New unread notifications on a server not open in the window show as the system's notification, named after the
  workspace and server (found by the minute's check, so up to a minute late); clicking it opens that workspace.
- Preferences › Servers lists each server's workspaces.

## Consequences

- A person on Cloud and a self-hosted server sees both in one list, on the phone and the desktop, without signing in
  again each time.
- The phone keeps a session per server and asks each one for its workspaces; the desktop asks each one every minute.
- Another account on the same server isn't supported yet.
- Self-hosted Android pushes still share the relay's cap per phone across all of its servers (ADR 0152).

## Addendum (2026-11-11): a session's prefix is random and has one owner

Replaces how a server's `storagePrefix` is chosen in decision 2. A prefix made from the server's address (a 32-bit hash) could be matched by another address, and the app would then send the first server's session to the second.

- A server the phone meets for the first time gets a random prefix, saved with its address before anything is stored under it. The saved list is the record of who owns each prefix: a prefix has one owner, and a second address saved with the same one is dropped and gets its own.
- What is kept per server (the remembered workspace, the chats snapshot, the outboxes) is named after the server's prefix, not its address.
- Installs from before this keep their sessions: at launch, each server the phone is signed in to that has no saved prefix keeps the one made from its address, now saved as its own. Where two such servers share one, the first signed in to keeps it and the other signs in again.
- `authedFetch` sends a server's cookie only to addresses on that server's origin.

## Addendum (2026-12-17): the workspace menu is a dropdown, and Add workspace says each way

Replaces how decision 3 lays out "Seus workspaces" and where "Novo workspace" and "Adicionar workspace" go. Side by side
they read as the same thing, and people could not tell which one made a workspace.

- The workspace's header opens into a dropdown, in place of a menu over the whole window. The menu lies over the header,
  its first row the header's own look (the kit's Menu `head`). On a phone it keeps the header's right edge and grows
  across the drawer's tool column. Then come its options, then Your workspaces. It unfolds as a spring
  settles, so the eye follows it, its options coming in one after another as its edge reaches them, and folds back
  onto the header when it closes. The header's sky at its hour (day with its clouds on the Cloud, dusk with its stars
  on a server of one's own) dawns over the menu's top as it opens, clear of the workspace's mark and words, and sets as
  it closes: the place opening, not a list popping. A wash on a light menu, deeper on a dark one. The account card at
  the sidebar's foot opens the same way: the menu lies on the card, as wide as it (Menu `onCard`), the card's own look
  its last row exactly on the card's, a line over it, and the same sky rises from the menu's foot beside your face and
  name. Your photo is changed in your profile. With reduced motion the menus open in place.
- A chevron beside the name shows where to open the menu. The name can wrap once open. Only the choices scroll, so
  the same spot can close the menu even at the end of a long list. On phones, Set status and Add workspace reveal
  their choices below their labels and bring them into view.
- With only one workspace, its name in the header is enough. Your workspaces stays visible if there is another
  destination, a warning such as a scheduled deletion, or a personal workspace someone shared with you. In the last
  case the header names you, so the list is where you see the workspace's own name.
- Your workspaces is one line a workspace: its mark (one's own face for one's own personal workspace, ADR 0159) and its
  name, the one open checked, another's unread count at its end. Counts over 99 read as “99+” with the full number
  available to screen readers. Under a name only what tells two apart: being deleted,
  or the day it was made beside one of the same name. The marks are as small as the menu's icons, so every name starts
  on one edge and a long one wraps. In the desktop app each server's name is a heading over its workspaces, with its
  state in words (stopped, offline since); a server the app isn't signed in to is one line that signs in there.
- The menu ends with one line, "Adicionar workspace", whose ways open beside it (under it on a phone), each saying what
  it does:
  - "Criar workspace": a new workspace on the server open now, through its onboarding; in the desktop app that server's
    name is under it. Only for whoever may make one there (ADR 0078).
  - "Entrar em outro servidor", in the desktop app only: the app's own window in its add-a-workspace mode, which signs in
    to agentes.chat or to a server by its address; under it, what it reaches from here.
  - "Adicionar outra conta": another account on this server (ADR 0183).

  A way alone is the line itself.
- "Criar workspace" shows on agentes.chat in the desktop app too: the server open in the window makes it, as any other
  server does.

## Addendum (2026-12-22): on the phone every workspace is a pull and a tap away

Replaces, in decision 2, Você's row as the way to another workspace. The list was behind the bar's mark, a row in the
middle of Você and a page, so people with several workspaces lived four taps from each.

- The menu under Conversas (ADR 0035, addendum of 2026-12-22) opens on them: every workspace of every place signed in to,
  one list, each place's in its own order, so a row never changes place under a thumb that knows it. The count of what is
  unread ends each row. Where it lives (the server, and whose account, ADR 0183) is a second line under its name only
  once the phone has more than one place to tell apart.
- One plate stands behind the workspace you are in. A tap on another slides it there, with one tick, and the home comes
  back as that one's once the plate has reached it, its mark and name coming in on the bar. On another server or account
  the app opens there, as it did.
- Past six the last ones give way to "Ver todos", never the one you are in. "+" adds one, by the same two ways as before.
- Workspaces keeps its page in Você and its sheet, which holding the workspace's name opens.

Code: `apps/mobile/src/features/menu/WorkspaceRows.tsx`, `logic.ts` (`menuWorkspaces`, `placeName`),
`features/me/workspaces-logic.ts` (`workspaceLabel`); tests `apps/mobile/test/features/menu.test.ts`.
