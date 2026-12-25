# 0035. Mobile app: Expo + React Native with shared logic

- Status: Accepted. Amended 2026-10-30 by ADR 0088 (§5: deleting an account takes proof that it's you and reads a preflight first, the web deletes accounts too, and the account's own workspaces close for 7 days), and 2026-10-31 by ADR 0088 (§5: the proof is a code emailed to the person)
- Date: 2026-10-17
- Extends: ADR 0007 (keys never reach clients), the in-app notifications (`packages/engine/src/notifications.ts`)

## Context

We want a phone app with the same identity and behavior as the web. Today all client logic (API types and client, TanStack queries, realtime, i18n, formatting and domain helpers) lives inside `apps/web`. The private API (`/api/app/*`) assumes a browser: a same-origin cookie session, and a CSRF check that refuses state-changing requests whose `Origin` is not ours. A native app sends no `Origin`. There is no push, no in-app account deletion and no Sign in with Apple, all of which the stores require.

## Decision

**1. Expo + React Native in `apps/mobile`. Logic is shared, UI is not.**
- Screens and components are native (Expo Router, `View`/`Text`) and follow the same design system. No react-native-web or universal UI kit.
- Verification runs in CI (lint, typecheck, unit tests on pure logic). Builds and device installs go through the Android and iOS build workflows (`.github/workflows/android.yml`, `ios.yml`).

**2. Shared packages.** The web imports them too and must not change behavior.
- `@agenteschat/client` (`packages/client`): API types, `ApiError`, the HTTP client, query keys, query options and the React Query hooks, realtime (`RealtimeConnection`, frames, streams, consultations), and the DOM-free helpers from `apps/web/src/lib`. React is allowed (hooks run on both platforms). DOM, `react-dom`, `window`, `document`, `localStorage` and `@agenteschat/ui` are not, and a guard test enforces this. Platform effects come in as options (for example `onAgentReaction` instead of calling `playAgentReaction`).
  - `createHttpApi({ baseUrl?, fetch?, headers? })`: `baseUrl` defaults to same origin; `headers` is a function called per request and merged into every request, JSON and files alike.
  - `realtimeUrl(base: string | { protocol: string; host: string }, orgId)` and `RealtimeConnection({ url, createSocket, ... })`, where `createSocket` is injected (the app passes a factory that adds headers).
  - Subpath exports: `@agenteschat/client` (root: api, types, keys, queries, realtime) and `@agenteschat/client/lib/<name>` for each moved helper.
- `@agenteschat/i18n` (`packages/i18n`): `ptBR`, `en`, `type Translations`, and `resources` (i18next shape, one namespace). It keeps the parity guard.
- `@agenteschat/tokens` (`packages/tokens`): `light` and `dark` color maps with the CSS variable names in camelCase (`bg`, `raised`, `sunken`, `glass`, `line`, `line2`, `ink`, `ink2`, `muted`, `faint`, `agent`, `agent2`, `ok`, `warn`, `danger`, …), `shadows` (`e1`, `e2`, `e3` as layer lists `{ x, y, blur, spread, color }`), `radius`, `fonts` (`sans` Onest, `display` Funnel Display, `dot` Doto) and `motion` (bezier curves, spring). `packages/ui/src/styles/tokens.css` is the source of truth; the TS values are generated from it (`bun run tokens`).
- The agent engine stays single. `@agenteschat/ui` exports `./agent/engine` (the existing `engine.js`) and the DOM-free sky math. The app draws through a small adapter from the engine's `Ctx2D` subset to React Native Skia (on Android an agent is drawn by a view of ours since the addendum of 2026-12-23). The sky and the fuse in the app are a Skia shader whose output a test compares against the shared math.

**3. App sessions without browser CSRF.**
- The server adds Better Auth's Expo plugin (`@better-auth/expo`) and trusts the app scheme `agenteschat://`. The app signs in with `expoClient` (session in SecureStore, social sign-in through the system browser and a deep link back). A refusal there lands on the server's sign-in page in that browser, which says why (`onAPIError.errorURL`): the plugin keeps the browser's last address to itself, so the app learns nothing of it.
- The plugin's `/api/auth/expo-authorization-proxy`, where that browser starts, would redirect to any https address and sign that address's `state` into the visitor's state cookie (an open redirect, and a way to plant someone else's sign-in). It only goes on to a configured provider's authorization endpoint (Google, GitHub, Apple) with our client id and our own callback as `redirect_uri`; anything else is a 400 (`expoProxyAllowed` in `apps/server/src/auth.ts`).
- The app calls `/api/app/*` and `/api/ws` with the session cookie read from SecureStore (`authClient.getCookie()`) in a `Cookie` header, plus `X-Agentes-Client: mobile`, and no `Origin`.
- The CSRF rule in `routes/app/context.ts` becomes: with an `Origin`, it must be one of ours (unchanged). Without an `Origin`, the request must carry `X-Agentes-Client: mobile`. A browser cannot send that custom header cross-site without a CORS preflight, and we never allow one. Plain HTML forms always send an `Origin`. The WebSocket upgrade follows the same rule.
- React Native's WebSocket sends an `Origin` derived from the URL. It passes because the app's API URL is the server's `PUBLIC_URL`; a foreign `Origin` is refused even with the app header.
- Nothing new reaches the client: provider keys and MCP stay server-side (ADR 0007).

**4. Push notifications.**
- `push_devices` (migration 0066; per user, not per org: `user_id`, `token`, `platform` ios|android, `locale`, timestamps) with `POST /api/app/push/devices` (upsert, 204; the token moves to whoever is signed in; 10 devices per person, 30 registrations an hour) and `DELETE /api/app/push/devices/:token` (204, own tokens only).
- Delivery goes through the outbox as a `push.send` job, via a `PushSender` adapter (Expo Push API; a fake in tests). Unregistered tokens are removed.
  *Amended 2026-11-02 (ADR 0152):* Android phones register their FCM token and the server sends to Firebase Cloud Messaging directly (`FIREBASE_SERVICE_ACCOUNT`) or through agentes.chat's push relay (`PUSH_SENDER`); iPhones stay on the Expo Push API.
- What pushes (notification kinds): everything in "Esperando você" (approval, agent question), mention, DM from a person, an agent's answer to the person behind its run (ADR 0071 §7), and mission or routine stopped or failed. Muted or read items do not push. Grouped items push once per group while unread.
- Push text is the one exception to "server strings in English": the OS shows it as is. A small catalog (`push-messages.ts`, pt-BR and en, picked by the device locale) renders it. The payload carries `{ orgId, kind, notificationId, channelId?, threadId?, approvalId?, missionId? }` for the deep link.
- A high-risk approval is never approved from the notification. It opens the app, which asks to hold.

**5. Store requirements.**
- `DELETE /api/app/account` deletes the person's account (App Store 5.1.1(v)). It returns 204, or 409 `sole_owner` (with `params.organizations`) while they are the only owner of an organization that has other members, and the app says what to do. Organizations where they are the only member are deleted with them; their messages stay without an author.
  *Amended 2026-10-30, and 2026-10-31 for the code (ADR 0088 §2):* it takes proof that it's the person: the code `POST /api/app/account/deletion/code` emails them, in the body (`{ code }`; 403 `reauth.code` without one, `reauth.code_wrong`, `reauth.code_expired` or `reauth.code_tries` when refused), or on a server that sends no email the password (`{ password }`; 403 `reauth.password`, 429 after 5 tries in 15 minutes). The app reads the preflight first (`GET /api/app/account/deletion`): the workspaces that stop it, each with a button that opens the web page that unblocks it, or what closes, what they leave, the computers removed and what stays behind, each with a button that opens where it's disconnected on the web; then Send code and the code from the email (or the password where no email goes, which the web adds first to an account without one); then the hold to delete. It's also reached from the screens of a workspace being deleted or suspended, which open the account page over them; the first run opens the web's. `sole_owner` adds `params.orgIds` and no longer counts a workspace being deleted. The workspaces where they are the only member close at once and are deleted 7 days later. The web and the desktop app delete accounts too, from Settings › Your account. Old builds send no code: they show their generic failure, so the build that asks for the code ships with the server. A new build on a server from before the preflight (404) deletes as the old builds did. Deleting a workspace stays on the web: the app's row opens that page.
- Sign in with Apple is a social provider when `APPLE_CLIENT_ID`/`APPLE_TEAM_ID`/`APPLE_KEY_ID`/`APPLE_PRIVATE_KEY` are set, and `authConfig` lists it (App Store 4.8, required because we offer Google).
- The app sells nothing. Plans are bought on the web.

- Push receipts: each send that got tickets schedules a `push.receipts` job about 15 minutes later; it asks Expo (`/--/api/v2/push/getReceipts`) and deletes the tokens whose receipt says `DeviceNotRegistered`. *Amended 2026-11-13 (ADR 0178):* no phone push goes through Expo any more, Firebase and Apple answer each message at once, and the receipts job is gone.
- Deleting an account that signed in with Apple revokes its Apple token (`https://appleid.apple.com/auth/revoke`, the refresh token when Better Auth kept one, else the access token), best effort, after the account is gone, with a client secret signed for the call.

**Known gaps (follow-ups):** the Apple client secret used for sign-in is signed at boot and lasts 150 days, so the server must restart within that window. A native iOS sign-in (id token only) stores no Apple token, so there is nothing to revoke for it.

## Consequences

- One place for API contracts, translations and tokens, so web and app cannot drift.
- The CSRF change widens `/api/app` to non-browser clients carrying a valid session. Sessions from the app show up in the session list and can be revoked.
- The app has two drawing paths for the sky (Canvas on the web, a shader in the app), held together by a test.
- `apps/mobile` brings React Native into the workspace install. CI installs it but tests only its pure logic. Builds run in the Android and iOS build workflows.

## Addendum (2026-11-11): a browser sign-in is tied to the app that started it

Adds to decision 3. The browser that runs a provider's page is not the app: it starts at a link (the Expo plugin's proxy) that anyone can be sent, and it ends at a link back into the app that any app registered for the scheme can take. So a sign-in through the browser now needs both ends.

- The app makes a random verifier, keeps it, and starts the sign-in with its challenge (the verifier's SHA-256, base64url) in the request's `additionalData`. It is stored with the sign-in's state on the server.
- The proxy goes on only with the state of a pending sign-in whose way back is a link into the app (`phoneFlowStarted` in `apps/server/src/phone-browser-sign-in.ts`), on top of the provider, client id and callback it already checked. A sign-in started on the web is never moved into another browser this way.
- The callback of a sign-in that goes back to the app sets no cookie in the browser: a session the app asked for is the app's alone.
- With a challenge, the link back carries a one-time code (5 minutes) in place of the session, in the `cookie` parameter the Expo client already reads, so the app keeps it and sends it with its next request. `POST /api/auth/phone/redeem { verifier }` trades the code and the verifier for the session the callback made. The code is spent on its first try. The code alone (what another app that takes the link sees) signs in nobody, and neither does the verifier alone (what someone holds who started a sign-in and sent another person its link).
- The app asks for the trade after every browser sign-in. A server from before this answers 404 and has already sent the session in the link, so a new app signs in on an old server as before.
- A refusal comes back the same way (2026-12-10): its code (what the web's sign-in page gets as `?error=`) is kept under a one-time code of its own, and the trade answers `{ signedIn: false, refused }`, so the app says why in the web's words. With no code to trade the answer is `refused: null`: nothing came back because the browser was closed. The app shows nothing for that cancel, nor for a no at the provider (`access_denied`). An answer with no `refused`, from a server before this, still reads "didn't finish".

**Apps from before the challenge.** They send none and expect the session in the link, so the server still sends it there while `LEGACY_PHONE_SIGN_IN` (same file) is `true`. Their browser gets no session either. What stays as it was for them: the link back carries the session, so another app on the same phone that takes the `agenteschat://` scheme could read it. Setting the constant to `false` retires them: the proxy refuses a sign-in without a challenge and no link carries a session; a person on an old build then updates the app or signs in another way. Apple's native sign-in on iOS never goes through the browser and is unchanged.

## Addendum (2026-11-17): on iOS the icons, lists and row presses are the system's

The app already used the platform's tab bar, headers and sheets, with our line icons drawn into them. On iOS that mix read as a web page in a native frame, so the platform's own parts now go all the way down:

- **Icons.** `Icon` draws the system's SF Symbol through expo-image's `sf:` source (already in the app, so no new native module), at a point size and weight read from its style. The table from our icon names to the system's symbols is `apps/mobile/src/ui/icons.sf.ts`. Our line icon stays where the system has no such drawing (the agent, the waiting fuse, the read checks, the computers' marks), if a symbol can't be drawn on an older iOS, and on Android. The bar buttons and the tab bar show the system's symbols too; the Agents tab keeps our agent.
- **Lists.** A grouped list is flat, with the current iOS corner, the system's separator, values at body size in its secondary label, and its chevron, menu mark and check. Icon tiles are the system Settings' (`IconTile`): one system color per subject (`TILE_TINTS`), the filled symbol in white. The agent's tile is the only place the brand's blue goes.
- **Presses.** A list row (`RowPressable`) lights at once in the system's gray, goes out over 0.3 s, and a row that opens a screen stays lit until that screen covers it, so the list is plain again on the way back. A row tap gives no haptic, as the system's lists give none; switches, picks and swipes keep theirs.

Android keeps our line icons for now; the colored tiles and the row presses apply there too.

## Addendum (2026-11-18): on Android the icons are Google's

On Android the app now draws Google's own symbols, as it draws Apple's on iOS.

- **Which.** Material Symbols, Rounded. `icons.material.names.ts` names one symbol for each of our icons. Where Google has no such drawing, the icon keeps ours: the agent, the waiting fuse, a sticker and the computers' marks, the same ones that keep ours on iOS. Android's conventions win where they differ: "more" is the vertical dots, "back" the arrow, and "share" Android's share.
- **How.** The symbols are path data, not a font: `scripts/material-icons.ts` generates `icons.material.data.ts` from the `@material-symbols/svg-600` npm package (Apache-2.0, credited in NOTICE). Only the 95 symbols the app names are included. `Icon` draws them with react-native-svg on the symbols' own grid. Weight 600 at the package's 48 optical size comes to 2-point strokes on a 24-point icon, the weight of the system's own icons. An outline is drawn by default; the filled form goes on a colored tile and on the selected tab. The tab bar rasterizes Google's symbols for every tab except Agentes, which keeps our agent.
- **Only Android carries them.** `icons.material.ios.ts` has no paths, so none of the data reaches the iPhone's bundle.

## Addendum (2026-11-29): our own tiles, smaller faces, two-line rows centred

Seen on Android first, where the system's look made the app read as any app's settings: tiles of flat system colors
with Google's filled symbols, faces that outweighed the names beside them, a row's icon above its words.

- **Tiles are ours, on both platforms.** `IconTile` paints a subject's color (`TILE_TINTS`) in the agents' own palette
  and their body's dither, as a role's mark does (`RoleMark`, `ditherPaths`), cornered like a face (30%), with our line
  icon in white over a one-point shadow (`Icon`'s `own`: never the system's symbol on a tile). Red and brown, which no
  agent color has, keep their hue in the same dither. The symbols elsewhere (bars, menus, rows without a tile) stay the
  system's. This replaces the 2026-11-17 tiles and the filled form the 2026-11-18 addendum put on them.
- **Faces at the names' weight.** A list row's face is 40 (was 48) and the home's Favoritos 48 (was 60).
- **Two lines centred.** A grouped row whose label and small line take two lines centres its tile and its end on the
  row, as both systems do; only past two lines (or with more under them) do they stay on the label's first line.
  `GroupedRow` measures the lines its text took instead of the lines it may take.
- **Android's text box.** `Text` turns off Android's extra font padding, so a line is the height the type scale sets
  and the letters sit in its middle, as on iOS.

## Addendum (2026-11-29): the Drive takes Threads' tab

The tab bar, shared by iOS and Android, is now Conversas, Drive, Agentes, Caixa and Buscar, the same five in a team's
and a personal workspace (no tab is a team's alone any more). The Drive was a screen pushed from You; in the second
place it is one tap away from anywhere in the app, and Threads moves to You › Work.

- **The Drive tab.** `(tabs)/drive` holds its stack under the Drive's large title, the workspace's mark at its start
  and its own "+" (new file, folder or upload) for who may add files. `?artifact=` ("Ver no Drive") outlines that
  file. On iOS the system's folder (`folder`, `folder.fill` when selected), as the Files app draws one; on Android
  Google's `folder`; our line folder (`tabGlyphs.ts`) where neither is drawn. A folder is a screen of its own pushed
  over the tabs (`folder/[id]`), so `/drive` is only ever the tab; a screen that falls back to the Drive lands on it
  (`landOn`).
- **Threads.** A list pushed over the tabs at `/conversations/threads`, opened from its row in You › Work in every
  workspace (first in a team's), from a link to them, and from the old `/threads` (`agenteschat://threads`), now a
  redirect. One pane on every window, a large one included (ADR 0212, addendum of 2026-11-29).
- **Its badge.** The tab bar no longer counts threads and missions with something new; their row in You › Work shows
  that count instead. Conversas' badge (channels and DMs) and Caixa's (what waits on you) stay.
- **You › Work** loses its Drive row: the Drive is a tab.

## Addendum (2026-12-01): the iPhone's tabs are the system's bottom toolbar

Replaced on 2026-12-22 by the bar at the foot of the tabs (the last addendum), on the iPhone and on Android alike.

On an iPhone where the system has Liquid Glass (iOS 26 on) at compact width, the tab bar is hidden and each tab root
has the system's own bottom toolbar instead: a round button for the section in view and the system's search field
beside it. Everywhere else the system's tab bar stays as it was: Material's navigation bar on Android, UIKit's tab bar
before iOS 26, and the system's tab bar on a wide window (an iPad, an unfolded iPhone Duo).

- **What draws it.** expo-router's `Stack.Toolbar placement="bottom"` on each root page (`features/dock/SectionBar`):
  a `Stack.Toolbar.Menu` and a `Stack.Toolbar.SearchBarSlot` holding the root's `Stack.SearchBar`. UIKit draws the
  glass, the menu, the field and the keyboard's handling; the app draws nothing of the bar. The system tab bar
  (`NativeTabs hidden`) keeps holding the five stacks, so each tab keeps its screen and place as before.
- **The button.** The section in view's symbol (the system's, our agent for Agentes). Its menu lists Conversas,
  Drive, Agentes and Caixa, the one in view checked and the counts under their names (unread conversations, what
  waits on you: a bottom toolbar takes no badge), then Conectores, which opens as a sheet with its own stack.
- **The search.** The field searches in place, in the root's own list (the one the top bar follows): while it is on,
  `SearchBody` (the search tab's body, `search/model.ts`) crossfades in over the root's content with the recent
  searches, the filters in words and the results (`ui/SearchSwap`: on the UI thread, rising a few points; only a fade
  with Reduce Motion). The top bar stays (UISearchController would hide it) and is the search's own: its title, folded,
  and one close at its leading side, which ends the search as the X beside the field does. The search ends only when
  the person ends it (the X, that close, a place opened from the menu), the field and the content together: the app's
  ends deactivate the system's search, and the app follows the system's close. A drag puts the keyboard away and the
  search stays, with words or none, as the system's own searches do. UIKit reports the field's editing ending alike
  for a drag and a close, so the app follows the search controller instead, by `onClose`, which react-native-screens
  sent only on Android: on iOS a patch of ours sends it when the controller is dismissed on its own, and when the
  field's editing has ended with the controller no longer active (a drag leaves it active). The root's content stays
  mounted and goes back to where it was scrolled when the search ends. The list keeps its refresh control meanwhile, a
  pull asking for the search's results as on the search tab's page: on iOS React Native's scroll view holds the control
  as a child before the content, so one that came and went with the search would remount the root's content. The
  search tab stays for the other layouts and for links to it.
- **The work line.** A capsule of the system's glass over the toolbar (`AlongOverToolbar`); the lists keep its room.
- **The fade under it.** iOS 26 fades and blurs the content under a bar on the scroll view set or found for that bar's
  edge. Under this toolbar it drew none: a tab root's rows passed sharp between the glass items while the navigation
  bar's edge showed over the same list (the screen's first view), and naming the list as the bottom edge's scroll view
  through react-native-screens left them sharp in the Simulator too (that patch was dropped). A root that carries the
  toolbar lays a light fade of the screen's own color over the list's foot instead (`ui/ToolbarFade`, under the work
  line's capsule, never in the way of a touch); the screens without the toolbar and a wide window's tab bar stay as
  they were.
- **Replaced.** The bar drawn by the app (a glass button that opened into a strip of the sections, with its own
  gesture and spring) is gone: its strip was laid out by the app and broke on the phone.

## Addendum (2026-12-02): the toolbar's places open in sheets over Chats

Replaced on 2026-12-22 by the bar at the foot of the tabs (the last addendum): the places are tabs, and
the second copy of the app's screens went with the sheets.

On the same iPhone (Liquid Glass, compact width) the toolbar's button no longer stands for the section in view: every
place it lists opens in a sheet over Chats. This replaces the 2026-12-01 addendum's button (the section in view's
symbol, a menu of Chats, Drive, Agents and Inbox with the one in view checked) and Connectors' sheet of its own; the
search, the work line and the fade under the toolbar stay as that addendum says. Where the tab bar shows (Android,
iOS before 26, a wide window) the sections are still tabs, and with no sheet up the router leaves every link where
expo-router puts it.

- **The places button.** One symbol, the system's four squares (`square.grid.2x2`): the places, not one of them. At the
  bar's size beside the field a list or an ellipsis read as a list's options. Its menu lists Drive, Agents and Inbox
  under the tabs' own names and symbols, then Connectors in a group of its own; nothing is checked, and Chats is not
  in it, being the base under every sheet. What waits on you is said under Inbox's name and with the button: expo-router
  58 builds a bottom toolbar's menu item with no badge (`Stack.Toolbar.Badge` does nothing there), so the count is in
  the button's accessibility label, in words, after its name and the language's own separator
  (`mobile.dock.goToWaiting`: "Go to, 3 waiting for you"; a bare "Go to, 3" would not say what it counts).
- **Sections in sheets.** Each place opens in a full-height sheet over Chats (TrueSheet, as the app's other route
  sheets), holding a stack of its own: the section's first screen (`section/[name]`: the tab root's screen without
  the toolbar, under its tab root's bar), the sheet's close (the system's xmark) at its leading side, and everything
  opened from it pushed inside the sheet with the system's back and edge swipe; a flick down closes it, and the sheet's
  color follows the screen in front. A section can be pushed inside another's sheet (View in Drive from a file in the
  Agents sheet): it goes back and comes in as any pushed screen does.
- **A drag down from the list closes it.** As in the system's sheets, a drag down from the top of the list in front
  moves the sheet and closes it, as its grabber and its bar do: UIKit's sheet takes that drag from the scroll view it
  starts in, unless the scroll view has a refresh control, which iOS hands the pull first (React Native sets it as the
  scroll view's `refreshControl`). With one, the list reloaded and the sheet moved only from its bar. So no list in a
  section sheet has a pull to refresh: every list takes the app's control (`RefreshControl` in `ui`, never React Native's
  own), which draws none inside a section sheet (`InSectionSheet`, set by the sheet's stack for every screen in it,
  pushed ones included) and is the system's everywhere else. The lists there are read as the sheet opens (each past its
  `staleTime` as it mounts) and follow the workspace's live events. TrueSheet is pointed at no scroll view
  (`scrollableRef`): it follows one per sheet, never the screen in front of a stack, and on iOS it would add its own
  keyboard inset to that one, hide iOS 26's scroll edge effects under the bar (its default) and report its drags; the
  drag at the top is UIKit's either way.
- **One set of screens, two copies.** The app's screens are an expo-router array group, `app/(app)/(main,sheet)`:
  `(main)`, the screens under the sheets, and `(sheet)`, the same files inside a section sheet. Each group has an anchor
  of its own, the first screen of its stack (`unstable_settings`: `anchor: "(tabs)"`, and for the `(sheet)` group
  `sheet: { anchor: "section/[name]" }`), and the shared layout tells the copies apart by the segment expo-router hands
  it. TrueSheet's navigator anchors on `(main)`. On Android, whose native stack cannot be drawn inside a sheet, the
  `(sheet)` copy lands on the same place under the sheets.
- **Where a link goes.** The app's router (`ui/navigation`, the one every screen uses) places each link it follows
  (`placeOf`, `features/dock`):
  - conversations and tab roots leave the sheet. A conversation opens on the screens under it in one action, named
    with the `(main)` group, the sheet closing as it opens; so does a link to the conversation in front there (the
    same channel and thread), which goes back to it with the link's params (a message to open at). A tab's root (Chats,
    Search, a section's tab where the tab bar shows), and a conversation over another one in front there (a thread and
    its channel are two), close the sheet first and are followed from the screens under it once it is gone, the
    conversation pushed: in one action expo-router reaches that stack with a navigation without pop, which put the tabs
    there again over a pushed screen, and gave the conversation in front (its route has no id of its own) the new one's
    params in its place. The screens under the sheets tell the router each new state of their stack, the conversation
    in front with its channel and thread (`noteBaseStack`). A browser request's bare link (`handoff/[id]`) is no
    conversation: it opens where it is followed, and its own way on is placed from there;
  - section roots open their sheet: docked, a link to `/drive`, `/agents` or `/activity` opens that section's sheet
    over the screen in front, or inside the sheet up;
  - everything else stays in the sheet: a link without a group lands in the copy it is followed from, expo-router
    ranking the routes whose groups match the screen in front first (its group similarity);
  - a URL from outside (a universal link, the app's scheme, the agents' island) is placed by the same rule
    (`+native-intent`), but always in one action: only the app's router closes the sheet first and then follows the
    link. expo-router follows the URL itself, as a link from outside: it goes back down to a screen already open on
    its way (a tab's root opens under the sheet at once), and a conversation still takes the place of a conversation
    in front under the sheet, as it does with no sheet up.
- **Hidden tab roots.** Docked, the system's hidden tab bar still holds the five stacks, but the sections' tabs never
  show. A section's root that comes into focus all the same (a link opened before the app knew, a notification, a
  navigation that went around the app's router) lands on Chats and opens its sheet over it with the root's params,
  such as a file to outline (`useDockedRoot`). The sheets draw those screens, so the hidden Drive, Agents and Inbox
  roots are not drawn after the launch there (`useTabRootShown`): only a focus draws one. Drawn ahead, those roots
  also read their lists. Their drawing stays out, but what the Drive and Inbox sheets open on is still read once the
  app is in view, by a leaf of the tabs' layout that draws nothing (`SectionListsAhead`: the Drive's top level and its
  folders, and the Inbox's list, through the screens' own hooks and query keys), so neither sheet waits for the
  network the first time it opens. The Agents sheet's list comes with the first screen's read.
- **Connectors** is on the same mechanism: a fourth section sheet (`section/connectors`, its gallery on the grouped
  gray), its links plain, landing in the sheet's copy from inside it and over the app's screens from anywhere else. Its
  own sheet route (`connectors-sheet`) and the indirection that sent links to it are gone.
- **Known cost.** The array group doubles the route configs, and expo-router 58 normalizes and sorts them all again
  for every link it resolves (the sort ranks them by the screen in front), so each navigation does that work over twice
  as many routes. Not yet measured on a device; the Simulator's measuring walk (`-perfTour`) opens and closes the
  Drive, Agents and Inbox sheets (`sheet.*`) where it used to switch tabs. It never opens Connectors' sheet.

## Addendum (2026-12-05): Members in the places, a menu that only closes, the work line closer

Its first three points went with the iPhone's toolbar on 2026-12-22 (the last addendum). The conversation's round face
and what Search finds stand.

- **Members.** The places menu lists the workspace's members after Inbox, in the group with Connectors (a fifth
  section sheet, `section/members`, on the grouped gray as Connectors is); a personal workspace keeps its people in
  Settings (ADR 0159 §3) and has no such row. Android has no places menu, so Você's Work group of a team's workspace
  lists Members beside Connectors, the same screen Settings opens.
- **A tap outside the menu only closes it.** With the places menu open, a tap on the screen behind it closed the menu
  and also pressed what was under the finger: React Native's touch handler sees every touch in its window whatever
  UIKit's own recognizers do with it, the menu's dismiss included. expo-router's toolbar menu is patched
  (`patches/expo-router@58.0.23.patch`): an element built as the menu opens (`UIDeferredMenuElement.uncached`) raises
  a clear view over the screen's content, under the toolbar and the menu, that takes the first touch there and lowers
  itself. Picking a row, a touch on the toolbar or a bar (which closes the menu too, and still reaches what it
  touched: the search field, the back button) or the app leaving the foreground lowers it as well.
- **The work line closer to the toolbar.** Its capsule stands over the toolbar's glass by the room the toolbar keeps
  between its own items (`TOOLBAR_SPACING`, 12), as the system's accessory does, not 22, and is as wide as the
  toolbar's items (`TOOLBAR_MARGIN`), so its ends line up with the places button and the search field.
- **The conversation's face is round.** The pill is a capsule, so the face at its end is a circle: a person's photo
  and an agent's face in its framed sky alike (`LEAD_RADIUS`, half the 32-point face), its middle the curve's middle.
  An agent's aura there is a circle right outside it (`AuraFace`'s `round`), 4 inside the curve all along, and a
  presence badge sits on the circle's edge (`WithPresence`'s `round`). The same face on Android's app bar is the round
  avatar Material draws there.
- **Search finds people and agents.** With words typed, Busca lists the workspace's people (name or handle) and its
  agents first, each group with its count: a person opens the DM with them (made on the tap if there is none yet), an
  agent what its row in Agents opens (its DM where I may write to it, else its page). A DM with someone listed there
  is not listed again under Conversas. The field says so ("Search people, agents, messages"). Since 2026-12-22 the
  conversations lead (the last addendum).

## Addendum (2026-12-05): a swipe right on Chats opens You through the sky

Replaced on 2026-12-22: that pull uncovers the menu under Conversas (the last addendum), and You opens from your photo.

Opening You took a tap on the small mark in the bar. On a phone at compact width, Chats' root now also opens it with a
swipe to the right, anywhere on the screen, and the mark's tap plays the same move. It is the app's one signature
gesture, so it carries nothing else around it (`features/you-sky`).

- **The move.** The pull brings the workspace's sky in from the left edge, one to one with the finger, and resists past
  124 points. It is already 60% as thick as the full sky at its first point, so it reads as sky, not a haze over the
  list. Chats gives way a little less than the finger moves. The bar's mark forms inside the sky, cell by cell
  and in the agent engine's own order (`drawAgent`'s `progress`): the workspace's logo, with your photo in its ring on
  the corner, or your photo alone in a personal workspace. At 108 points it is whole and opens its eyes (a light tap;
  Android's segment tick). Under 84 it comes apart again. Letting go armed, or with a flick that would have crossed the
  line, sweeps the sky over the screen in 220 ms and pushes You 40% of the way, so You's screen mounts while the sky
  finishes covering Chats. Let go short, the sky springs back with the finger's speed.
- **One sky across the push.** One shader (`features/you-sky/shader.ts`) draws on the workspace sky's own field and
  palette, in the window's 4-point cells. You is pushed with a crossfade (`?sky=1`, dropped once it is up, so going
  back slides). It starts under the same sky that covered Chats (`YouSkyCover`); once the 160 ms crossfade is over
  (timed from You's mount, since the stack reports the push's end late), that sky lifts into You's band in 320 ms,
  cell for cell, on the band's own clock, then fades over it. The faces under the forming mark
  are real views: the shader leaves a cell clear once it has arrived. A cell still to come is opaque sky.
- **Ready before the first touch.** The sky's views mount half a second after Chats comes to the front, or on a
  first touch before that, so the first pull draws from its first frame. At rest the layer has opacity 0 and costs
  the list nothing while it scrolls.
- **Gestures it yields to.** The pan needs 20 points to the right. Eight points up, down or to the left first fails
  it, so the list scrolls and the rows keep their left swipe (24). The horizontal strips are native scroll
  views and take their own drags. On Android it never starts in the 32 points at the left edge, where the system's
  back gesture lives. While a row waits open on its panes (iOS), a right swipe closes it and pulls no sky, as the
  system's lists close an open row on the next touch. It exists only on the compact root: none in a pane or a wide
  layout, none in a section sheet.
- **Never stuck.** If the push doesn't happen, the sky goes back after 900 ms. When Chats leaves the front, the sky
  rests once it is out of sight; when Chats comes back, at once. When the app goes to the background, everything
  rests. You's cover goes when its lift ends, when You leaves the front or the app goes to the background, and after
  2 s whatever happened. Reduced motion: nothing forms or travels. The full sky and the whole mark fade in with the
  pull, and You comes in with the push's crossfade, with no cover.
- **Switch.** `SWIPE_TO_YOU` in `features/you-sky/logic.ts` turns it off, which brings back the plain push from the
  mark. It also stays off where the device can't compile the shader. The mark stays the screen reader's way to You.

## Addendum (2026-12-07): Android's crashes on a pop and on coming back to the foreground

Four of five crash reports on the Play Store (45 of 55 from November to December 6) were "The specified child already
has a parent", from mounting a view's move (react-native-screens#5202). A popped screen holds its subtree in view
transitions so that its content stays during the exit animation, and that started on a `post` that ran before the frame
mounting the transactions pulled just before the pop (since 2026-12-22, right before that mount). expo-router
dispatches `back()` one commit after the state update of the same press, so a press that changes a wrapper's
`pointerEvents` or style (Fabric flattens or unflattens it, which moves its child) or reorders keyed children, then goes
back, left the moved view held by its old parent. Upstream keeps it in Stack v4, so our react-native-screens patch
handles it:

- **Moves are known before they mount.** The screen removal listener, which already reads every pulled transaction,
  tells Java of each view a transaction removes and inserts again without deleting it (`PendingMoves`). The popped
  screen leaves such a view out of its transition while its move isn't mounted: a move to another parent until the
  view is that parent's child, a move within one parent for a second. Only that view can leave the exit animation
  early, and only in that race. No screen has to keep its views from moving around a back.
- **Finish each transition on the parent that started it.** Fabric can remove a child while its screen slides out.
  Walking the children still present when the animation ends misses the removed views. Android then keeps them in
  the old parent's transition list. The screen records each parent and child it actually transitions, including
  toolbar children, and releases them in reverse order. This releases descendants before their parents and leaves
  the moves excluded by `PendingMoves` alone.
- **The tabs wait for the FragmentManager.** Coming back to the foreground, a tab's fragment sends an event from
  `onStart`, Reanimated mounts at once and the tabs' selection would commit while the FragmentManager is still
  running that start ("FragmentManager is already executing transactions", react-native-screens#4199). The tabs'
  update then runs on the next turn of the main thread.
- **Proof on the emulator.** `app/preview/pop` (measuring builds) pushes a screen and leaves it in the same turn as an
  update that moves one of its views, 24 times; android.yml's `screens` with `tours: preview/pop` runs it, and the walk
  says "pop-end" only if the app is still up.
- **Readable reports.** The production build sends R8's map with the bundle: without it the Play Store showed renamed
  classes and filed one crash under two issues.

## Addendum (2026-12-09): the conversation dissolves under its bars

A conversation on the iPhone read as cut, not as passing under its header and field: the page's color stood solid
through the header's height and faded in 28 points, the field was three shapes with send as the darkest spot on the
screen, and a message carried boxes of its own.

- **The soft edge.** `ui/EdgeBlur` lays a blur that grows toward the screen's edge under a wash of the page's color.
  iOS draws no variable blur a view can ask for, and a blur under a gradient mask loses its effect, so the band is
  cut into twelve thin strips of the system's blur (`EDGE_STRIPS`), each a step stronger toward the edge, the last too
  faint to show where it stops. Layers stacked from the edge (the first build) left a line where each one ended. At
  the top it runs 44 points past the header, the wash strong only behind the status bar (`edgeWash`), so the header's
  glass shows what passes behind it; the list draws it under its floating day, which stays sharp. At the foot it
  runs from 32 points above the field's ground to where that ground is solid. Over a background the blur alone, under
  the background's own band. The system's soft edge (react-native-screens' `scrollEdgeEffects`) wasn't used: it applies to the scroll
  view the screen finds, and under the toolbar it found none (addendum of 2026-12-01). Android keeps Material's
  opaque bar and plain fade; with Reduce Transparency only the wash. One switch turns the blur off (`EDGE_BLUR`).
- **One capsule.** On iOS the "+" is inside the field at its start, a quiet button as the mic is at its end, with no
  circle of its own; Android keeps Material's tonal circle beside the field. In a conversation with an agent, send
  (and stop) takes the agent's color in its deep tone (`actionTone`, white passing AA on it, as on the approval
  buttons); elsewhere it stays in ink.
- **No boxes in a message.** A collapsed block (ADR 0147) has no outline: its summary is a quiet, regular line of its
  words with the chevron right after them. A link to a message or a file the reader can't open is a quiet, regular
  line after a lock, with no plate (`UnreachableRef`; the web's `.message-ref--none`), so it never reads as a pill to
  tap; a link that opens keeps its pill. Web and phone alike.

## Addendum (2026-12-13) on iPhone thread headers

A thread puts both its title and its context in the navigation bar. Starting the fade at the status bar let scrolling
messages show through both lines. Keep the page color or wallpaper solid to the measured bottom of the thread bar,
then fade across the eight points before the first row. This works with Reduce Transparency enabled. Conversations
with portraits keep their longer blur through the name below the bar.

## Addendum (2026-12-22): a black page and quiet cool grays

The phone's dark theme was the web's: a warm charcoal page with warm gray cards. On a phone's screen it read as
washed out, the page neither black nor a color, and the grays of cards, bubbles and controls sat too close to it to
say which was which. The phone now has neutrals of its own, in both themes (`NATIVE_DARK` and `NATIVE_LIGHT` in
`apps/mobile/src/ui/palette.ts`); the web and the desktop keep theirs.

- Dark: a black page (`#000000`), as the system's own lists and messages, cards at `#18181b` and what stands on a card
  at `#202024`. An OLED screen shows no gray frame around the app, and one step of tone is enough to see a card.
- Light: a white page, cards at `#f5f5f7` with no line around them, words in `#26262b`.
- Every gray leans slightly to blue, by the same amount in both themes. Words keep at least 4.5:1 on every ground they
  stand on, faint ones included, and a control's edge 3:1 (`apps/mobile/test/palette.test.ts`).
- My bubble in a conversation is the conversation's color mixed into the page (`myBubble`), not a color over it at an
  opacity: it stays quiet in both themes and the words on it keep the page's ink.
- On Android the conversation's bar is the page's color with a short fade under it, not a raised band: on a black page
  a raised bar was the brightest thing on the screen. Other screens keep Material's bar.

## Addendum (2026-12-22): a conversation's bar is one row

On the iPhone a conversation had two rows on top: the picture in the bar and, on a pill of its own below it, the name
with a member count or the step an agent was on. They said what the conversation says right under them, they took the
room of two lines of it, and the name folded away and back as the list moved. The bar is now one row, the same in every
conversation.

- **The way back says what waits there.** Beside the back arrow stands how many other conversations have something new,
  by the badge's own rule (`useUnreadElsewhere`), as WhatsApp and Messages do. It is the system's own back button with a
  title, so the swipe back and the hold on it stay the system's. Only over the lists (`useOverTabs`): a thread goes back
  to its conversation and a conversation opened from a profile goes back there. Android's arrow carries no words.
- **The pill is a face and a name.** 44 tall as the bar's buttons, the face 28 and 8 from three of its edges, the name
  semibold beside it. A channel shows its members' tile (ADR 0159) and no `#`, a private one a small lock after its
  name. A tap opens who is in it or the profile, a hold the other conversations, as before. It stands in the middle of
  the screen whatever the count beside the arrow (`centredRoom`).
- **A second line only when it adds something**: a thread says where it is and a code session its state and branch. In a
  DM it is ADR 0084's (addendum of 2026-12-22). A channel has none: its member count is in what a screen reader hears
  and in the sheet the pill opens.
- **The same words on Android**, in Material's bar: the face or the tile first, then the name.
- **The page fades right under it.** With nothing under the bar any more, the page's color stays solid to the bar's foot
  and fades over the 24 points before the first row (`BarFade`), in every conversation as in a thread (addendum of
  2026-12-13). No blur goes with it but over a background: the system's material is a lighter gray than a black page and
  showed as a band where the color went thin, and it was blurring a list that scrolls.
- **What went away**: the agent that made a face when its picture was tapped, the name's pill that folded as the list
  moved, the role and the count under the name.

Web: its header is one row already, with the room for a role and a count beside the name.

Code: `screen/ChatHeader.tsx`, `screen/pills.tsx`, `HeaderPill.tsx`, `pill-room.ts`, `screen/who-logic.ts`; tests
`apps/mobile/test/pill-room.test.ts`, `conversation-bar.test.ts`, `features/chat-header-who.test.ts`,
`stack-landing.test.ts`.

## Addendum (2026-12-22): the field is one quiet shape

The field was the busiest thing under a conversation: two gray discs, a circle in the agent's color, and a bar of its own
above it for the message being answered. It is now one shape with one button in it.

- **Glyphs alone.** The "+" and the stickers have no disc on either system. On iOS's glass they already had none, on a
  solid field the gray ones read as stickers stuck on it.
- **One filled button, in ink.** Send, stop and the mic are the same ink in every conversation. The agent's color on
  send (addendum of 2026-12-09, "One capsule") made the button change its look from one conversation to the next, and
  the color already stands on the agent's face at the top and in its working line right over the field.
- **The answer is in the field.** What the message answers, or the part of a file it is about, is the field's own first
  row (`Composer`'s `quote`): who, a line of their words, and a × over the send button. "Replying to" is what a screen
  reader hears. Files waiting to go stand under it, then the words. A call going on or an agent that can't answer keeps
  its line above the field (`banner`): that isn't part of the message.
- **Its numbers.** 52 tall on both systems, buttons of 36 inside it on iOS and Material's 40 on Android, 24 from the
  screen's sides at rest and 16 with the keyboard up. Its hint names a channel without the `#`, as the bar on top does.

Web: its field is a bar across the page with its tools in sight, and keeps the line above it for a reply.

Code: `src/ui/Composer.tsx`, `src/features/chat/QuoteLine.tsx` (`ComposerQuote`, `ReplyQuote`),
`src/features/live-files/talk/AboutLine.tsx` (`LiveQuote`), `src/features/voice/useVoiceComposer.tsx`; tests
`apps/mobile/test/composer-layout.test.ts`, `features/composer-capsule.test.ts`, `features/composer-glass.test.ts`.

## Addendum (2026-12-22): what waits over the field is a pill

A request further up the conversation, or one waiting somewhere else, was a band the width of the screen over the field,
in a solid color that cut the message behind it, with a link at its end. The way back to the latest messages stood in the
conversation above that band, and moved each time it came and went.

- **A pill on the field's own edge** (`DockPill`): the agent's face, what it waits for and a chevron, as wide as its
  words and as tall as a finger needs. It is made of what the field is made of (`useFieldSurface`): Liquid Glass on iOS
  26, elsewhere the same fill and edge. The conversation goes on behind it.
- **The way back is on its row**, over the field's last button, and never moves: it is as far over the field with a pill
  as without one (`jumpRise`).
- **More than one says so at its end** ("+2"), a second target that leads to the next. An agent still at work in the
  same turn keeps its stop there.
- **It leaves as it came**: it rises 6 points in, and fades before the dock closes over its place (`useLeaving`).
- **No band under what else stands over the field** (no AI, an agent that can't answer, the first message's working
  line): each has a surface of its own.
- **The conversation goes soft under the dock, whatever stands in it.** iOS 26 picks a hard scroll edge as soon as the
  dock holds words with no glass of their own (a waiting request's card): a flat band, cut straight across the screen at
  the card's top. The list asks for the soft edge while it is paired with the dock, and has the system's again as it
  leaves the screen (`ChatEdgeScope`).

With the requests kept over the field (ADR 0273) there is no pill: the card is there.

Web: its line over the composer is as wide as the composer, which is a bar there.

Code: `src/features/chat/DockPill.tsx`, `asks.tsx`, `dock-height.ts`, `screen/ChatDock.tsx`, `src/ui/useFieldSurface.tsx`,
`src/ui/useLeaving.ts`; tests `apps/mobile/test/features/chat-fades.test.ts`, `asks.test.ts`; the preview page
`preview/kit/dock`.

## Addendum (2026-12-22): Android's words are set closer than Material's

Material 3 gives each of its roles a room between letters (0.5 at 16, 0.25 at 14, 0.4 and 0.5 at 12 and 11). A
conversation's words are 17, a size Material never sets, so they had none, and the names, placeholders, times and quiet
lines around them read as set in another, looser font. Android's scale keeps Material's sizes, lines and weights, and
takes no room between letters but a hair (0.1) at 12 and under (`androidTracking` in `src/ui/type-scale.ts`). One rule
for every text and no component with a tracking of its own; test `apps/mobile/test/type-scale.test.ts`.

## Addendum (2026-12-22): Conversas' rows stand on a conversation's margins

The list spoke louder than what it lists: a hairline under every row, names bold in one row and lighter in the next, an
agent's role beside its name, a time in two grays, the count in the agent's color, the pin on the name's line, and a
heading a step larger than the names over each group. What it needs to say is who, what last, and what is new.

- **One edge with the conversation.** A row's sides are the page's 20 (`PAGE_X`, `src/ui/page.ts`), the face 50 and 14
  from the words (`ROOMY_ROW`), so a conversation opens on the edge its row stood on. A row is 76 tall, 26 from one face
  to the next: that air is what parts the rows, with no hairline. The other full-width lists (Agents, the Inbox, Wiki,
  Tasks) lost theirs too, as Android's never had one: the iPhone's comes back only at the largest text, where a row's
  words take many lines (`listRowAccessories`).
- **Two lines, each with one job.** The name and the time; the last message, or what matters more (ADR 0084 §40), cut
  where it runs out. The name has one weight and the time one gray, read or not. What is new is the preview in the ink
  and its count, an ink pill (red for a mention). A pin and a muted channel are a small faint mark each.
- **One color for what is new, in every list and bar.** The Inbox's unread dot, Android's tab badges and the counts on
  its buttons were red, so a morning's messages read as a list of errors. They are in the ink too: red is left for a
  mention and for what went wrong. The iPhone's tab bar (before iOS 26) keeps the system's red badge, which draws its
  number in white whatever we ask.
- **What left the row.** An agent's role: it is on its profile and still read aloud. Where kinds of results mix (Search)
  the row keeps it, and the 40 face (`LIST_ROW`), as the other lists do.
- **A group's name is a quiet word** over its rows (`CollapsibleSection`'s `roomy`), on their edge, its chevron right
  after it. The loading rows, the notices over the list and Threads stand on the same edge.
- **A row held on the iPhone shows its conversation on a plate.** The system gives what it shows there no edge of its
  own, so a black page over the dimmed black list only cut the rows behind it. Peeked at, a conversation (an agent's
  profile too) is one step lighter than what is behind it, as a sheet is (`PeekPlate`), and 440 tall: its last messages,
  over the row's actions. As tall as the screen, a short one stood at the foot of an empty plate.

Web: its sidebar is one line per conversation, a different list with its own density.

Code: `src/ui/list-row.ts`, `ListRow.tsx`, `Count.tsx` (`inRow`), `PeekPlate.tsx`, `src/features/chats/HomeSection.tsx`;
tests `apps/mobile/test/list-row.test.ts`, `features/home-rows.test.ts`.

## Addendum (2026-12-22): three words over the list, and a list that grows

Conversas opened on four headings (the board's name, "Favoritos", "Continuar de onde parou", "Recentes"), each with its
chevron, before the first conversation. "Recentes" showed 24 rows and then a link to another screen with the rest, and
there was no way to see only what is unread. Slack, WhatsApp and Telegram head their list with a filter instead of a
name, and let it scroll.

- **Words where the heading was.** Todas, Não lidas and Esperando (`ListFilters`, `filter.ts`) stand right over the
  list, the kit's new `GlassTabs`: where the iPhone has Liquid Glass, in one capsule of it whose width they share. With
  no glass (Android, an iPhone before iOS 26) a capsule was one more white box with a shadow over a list that floats
  over nothing, so there they are flat on the page, each as wide as its word, the first one's plate on the list's edge.
  A plate slides under the one in effect, its front edge ahead of the other. How many the last two hold stands after the
  word in a faint round, so the words read first. A row counts as unread by its own badge's rule and as waiting by ADR
  0084 §40's, so a number never disagrees with the rows under it. Nothing left is good news, said as that, with no
  button: the words over it are the way back. On Android the system's back shows the whole list first.
- **The list grows as it is read.** Twelve rows first (`LIST_FIRST`), twelve more each time its end comes within a
  screen and a half (`onNearEnd` of `LargeTitleScreen`, read on the UI thread), up to 60. Only past those does a row
  lead to the whole list, which is virtualised. "Recentes" isn't a part that opens and closes any more: it is the
  screen.
- **Strips say what they are.** The widgets and the favorites lost their titles. A part closed on this phone before
  keeps its name, the way to open it. Personalizar Conversas still hides or moves each.
- **The favorites lead the list, and their strip is a choice.** The strip of faces stood over rows that said the same
  names again, and under the widgets, on a phone 360 by 780, it left room for one conversation. Off, as it starts, the
  favorites come first by activity, then the ones never talked to, each with a small pin at its end. Personalizar
  Conversas turns the strip on, and then every row is in its place by activity.
- **"Continuar de onde parou" is off at first.** The unread and waiting words answer it better. A phone where someone
  arranged Conversas keeps what they chose, here and for the strip.
- **The right hand's field is the message field, slim.** It was 54 tall with a round face of 38, a shape nothing else on
  the screen had. It is 44, as the search and the line of who works are, with the app's square face at 24 and its words
  starting where the workspace's name does. It is made of what a conversation's field is: Liquid Glass on iOS 26, and
  elsewhere the same fill, edge and shadow (`liftedSurface` in `src/ui/field-surface.ts`), which lift it off the sky.
- **The ways to see the list** (Recentes, Seções, Setores) and Personalizar Conversas moved from the bar to a menu beside
  those words (`useHomeViews`), a circle of the same glass as tall as their capsule, or a row's quiet button where there
  is none: they change the list, so they stand by it, and the bar keeps to where I am.
- **The same menu reads everything.** With two conversations unread or more it opens on "Marcar tudo como lido"
  (`useReadAll`), as the web's Não lidas has it. The phone had it for threads only, and reading a list left behind for a
  few days was one swipe per row.

Web: its sidebar lists sections of its own (ADR 0260) and has Não lidas as a page, with the same "Marcar tudo como lido".

Code: `src/ui/GlassTabs.tsx`, `src/ui/RowMenu.tsx` (`look: "float"`, `checked`), `src/features/chats/filter.ts`,
`ListFilters.tsx`, `useHomeViews.ts`, `useReadAll.ts`, `ChatsScreen.tsx`; tests
`apps/mobile/test/features/list-filters.test.ts`,
`home-layout.test.ts`.

## Addendum (2026-12-22): the workspaces and the places are a menu under Conversas

Changing workspace took four steps: the small mark in the bar, Você, a row halfway down it, then the list. Nothing on
the home said which workspace it was. What isn't a tab was in two different spots, a menu in the iPhone's toolbar and a
group in Você on Android. And the one gesture Conversas had, a swipe right, opened a single screen. ChatGPT, Claude,
Slack and Discord all keep what you switch between under the same pull from the left.

- **One menu, under the home** (`features/menu`): the workspaces, the places of the one you are in, and you at the foot.
  The home lies over it and slides off to the right. A strip of 78 stays in sight, the column its rows' faces stand in,
  and a tap on it, a pull to the left or Android's back brings the home over again.
- **Two doors**: a pull to the right anywhere on Conversas and a tap on the title, whose menu glyph stands first, at the
  side the menu comes from. An arrow down after the name promised a list under it and opened a panel at the left.
  Holding the title opens the workspaces as a sheet, which is also what a tap does in a wide window: there is no menu
  there, and there the arrow is what the title carries.
- **The pull.** The home is under the finger point for point, takes the screen's own corners over its first 20 points,
  and gives a little past its place. What is in the menu follows it, each row a little behind the one above. Past 104
  points letting go carries it through, said by one light tap (Android's segment tick) and by the mark of the workspace
  you are in, which opens its eyes; back under 80 it no longer does, with a tick. A short flick goes through too. Let go,
  it settles at the finger's own speed.
- **What it yields to.** It takes 12 points to the right (16 on Android) with less than 8 up or down, so a scroll stays
  the list's and a row keeps its left swipe. A shelf that scrolls sideways (the favorites, the widgets, the list's
  words) keeps its drags, less the one to the right at its start, where it would only stretch: that one is the pull too
  (`StartPull` in `src/ui`). On Android it never starts in the 32 points at the left edge, where the system's back
  gesture lives. A row waiting open on its swipe is closed first, and a finger that held a row, whose menu is open by
  then, moves nothing (`src/ui/held-touch.ts`). There is none in a pane, nor while the search is open.
- **What it lists.** What the bar at the foot doesn't have, first what is opened the most: Tarefas, Conversas em
  andamento, Calendário, Painéis, Aplicativos, Membros. Você's other work rows unfold under "Mais", so nothing is more
  than a pull and a tap away, and each opens as an ordinary screen. A place says what it holds now in quiet words, and
  has a count only for what calls for you.
- **Conversas' bar says where you are.** The workspace's mark and name are its title, in the bar itself, with no large
  title under it (`LargeTitleScreen`'s `barTitle`); it folds to the size of a bar's title as the list goes under it. A
  personal workspace is your name alone. Your photo ends the bar of every tab and opens Você. On the iPhone the rows
  dissolve under it as a conversation's do (`BarFade`, in over the first 16 points of scroll): iOS 26's own edge there is
  a gray box on a black page and ends in a hairline that cut them.
- **Something unread in another workspace is a dot over the menu's glyph**, in the ink: that is what leads to them. The
  counts are asked once the launch is over and again, when they are old, as a finger comes near the menu.
- **It costs the home nothing.** The tabs keep their elements while the menu opens and closes: only the panel draws, and
  what moves is a transform on the UI thread. The panel is made half a second after the launch, hidden, and reads what
  it shows from the first touch on Conversas, so the first pull has it there.
- **Reduced motion**: no slide and no lag. The home and the menu trade places in a fade.

Web: its sidebar is always in sight, with the workspaces at its head (ADR 0154) and the places in it.

Code: `src/features/menu/*`, `src/features/shared/tabHeader.tsx`, `src/ui/LargeTitleScreen.tsx` (`barTitle`, `tail`);
tests `apps/mobile/test/features/menu.test.ts`.

## Addendum (2026-12-22): a swiped row stands off its keys

A swiped row uncovered solid panes, the agents' color and a gray, each the height of the row: the loudest thing on the
list, in colors that meant nothing. And what is done to a conversation the most, marking it read, wasn't there: it took
a long press.

- **The iPhone's keys** (`src/ui/SwipeKeys.tsx`). The row slides off round plates that stand on the page itself, 44 by
  38 with a word under each, as iOS 26 draws its own lists' actions. Each comes in as the row uncovers it. The outermost
  is in ink, the others quiet, and red is only for what destroys (forgetting a memory, taking a rule away).
- **What a conversation offers** (`features/chats/row-keys.ts`): a channel's silence, the favorite, and at the edge read
  or unread. They are the long press's own actions, so they do the same and say the same to a screen reader.
- **A full swipe does the outermost.** Past 62% of the row's width its plate takes the whole way, felt as it does, and
  letting go does it; back under the line there is a tick and it no longer does. A row with nothing to mark has no full
  swipe and gives a little past its keys: a pull across it never does something else than on the row above.
- **Any other touch closes an open row** and does nothing else: another row pressed or swiped, the list scrolled, the
  screen pulled (`src/ui/swipe-open.ts`).
- **Android keeps Material 3's swipe to act** (SwipeToDismissBox), one action, the favorite on every row, past its 56. The
  way behind the row is quiet until letting go would do it, then takes the ink, with the system's segment tick.
- **The drag is the row's after 12 points** (16 on Android) with less than 8 up or down, where it took 24 and any drift.
  The row follows the finger on the UI thread from where it was caught, and never passes over its own place. The two
  swipes inside a conversation, answering a message and its times, take the same points, where they took 20.
- **A quick finger isn't left ahead.** The iPhone's gesture starts its own count over as it is taken, so what a quick
  one had gone by then was lost: a pull of 90 moved the home by 23, and a swipe across a whole row never did its action.
  Each drag of ours (a row, the menu, an answer, the times, the request over the field) now counts from where the finger
  came down (`holdFrom` in `src/ui/swipe.ts`).
- **At rest a row is itself and one gesture.** What stands behind is made when a finger moves it. The library's
  swipeable drew its wrappers and its panes with every row of the list.

Web: a conversation's row has its actions on hover and in the right click, which a finger doesn't have.

Code: `src/ui/swipe.ts`, `swipe-open.ts`, `SwipeRow.tsx`, `SwipeKeys.tsx`, `SwipeBehind.tsx`,
`src/features/chats/HomeRow.tsx`; tests `apps/mobile/test/swipe.test.ts`; the preview page `preview/kit/rows`.

## Addendum (2026-12-22): one bar at the foot, the search over the places

The two systems had two different bars. The iPhone's toolbar held a menu, the search and "New", and three of the four
places opened in a sheet. Android's held the places with a word under each, and its search was a place of its own, far
from the thumb once open. ChatGPT and Claude end their apps on the same two lines: the field you use the most, and the
places under it as icons alone. Here that field is the search.

- **One bar on every phone** (`features/tabs`). The search's field, on the page's 20 from the sides and 48 tall like a
  conversation's, over four icons: Conversas, Drive, Agentes, Caixa. It replaces the iPhone's toolbar with its sheets,
  UIKit's tab bar before iOS 26 and Material's bar on Android. A wide window (an iPad, an unfolded iPhone Duo) keeps the
  system's own tab bar. Every place is a tab again, with a stack of its own and where it was left, and what opens from
  the menu is an ordinary pushed screen. So every screen of the app has one route, where the sheets needed two, and
  expo-router sorts half as many for each link.
- **The field** is Liquid Glass on iOS 26, the rows passing behind its upper edge, and elsewhere the message field's own
  fill, edge and shadow. At its end stands the face of who is at work, in the aura that says so (it opens that work, or
  the task manager when there are several), then "+", the one mark in the ink. The "+" does what the place in front
  makes: a file in the Drive, an agent in Agentes, the app's "New" in the others.
- **The search opens where the thumb is.** A tap on the field opens it over whatever place is in front: the field rides
  the keyboard point for point and the page comes in as it goes. The place under it is never drawn again, and is there
  as it was when the search closes. The "+" turns into the one ×: it empties the words while they are being typed, and
  closes the search otherwise. A link to the search opens it over Conversas.
- **The conversations lead what it finds.** A letter used to bring three actions and every setting before anyone to talk
  to, with four rows over the keyboard. Now come my conversations, on the home's own rows with what they say there (the
  last message, or what waits on you), those whose name starts with the words before those with a word that does and
  those that only hold them, and last the ones found by a topic, a role or a handle, which their row then says. Then the
  agents and the people I have none with, the actions and the settings, which answer to the start of a word, and what
  the server finds, the words looked for in the ink instead of on a plate of colour.
- **The field never waits for what it finds.** The page follows it a beat behind: a letter shows first, those typed on
  its heels come in before anything is drawn for it, and what stood there stays until the new results take its place.
- **Every place's title is set as the workspace's name** on Conversas: bold on both systems. Android's large titles were
  Material 3's regular, and side by side in one bar the places read as two apps.
- **The places have no words**, and a dot in the ink instead of a count: how many is in the list a tap away, and a
  screen reader hears the name with it ("Caixa, 3 esperando você"). The Inbox's icon is its tray. A plate says which one
  is in front. It goes with a tap, stretching on its way, or under a finger that slides across them, with a tick at each
  place. A tap on the one in front takes its list to the top.
- **They step aside for a list being read**: 24 points down, back after 12 up, and always whole at the list's top. The
  field comes down onto their line, so reading loses the least. A list that runs out and bounces leaves them aside, as
  the system's own bar does. Never with Reduce Motion or a screen reader on.
- **A place is on screen on the next frame**, as with the system's bar, which changes tabs without JavaScript. Ours asks
  the tabs' native view first (`showTab`) and the navigation follows in a transition, which gives way to the next touch.
  Sent as a link (`router.navigate`), the change went through a queue, a match against every route of the app and one
  more render before the native side heard of it, and the plate got there up to half a second before the screen did. Our
  patch of expo-router drops that last render where the system's bar is hidden.
- **What isn't saved is asked about first.** With the places as tabs, a link takes a screen away only by taking it off
  the stack, and the router holds one with something not saved until its person answers (`useHoldScreen`). A
  notification or a link to another workspace or server takes them all, so each is asked, the one in front first, and
  the workspace changes only when all of them go (`leaveHeldScreens`). A screen that is sending has nothing to ask: what
  was tapped opens once it went through (`useHoldWhileBusy`).
- **Changing tabs draws no screen again.** A tab's screen used to be drawn whole as it came to the front and once more
  as it left. What follows the focus is now a leaf (`TabRoot`, `TitleFocus`), and the clocks ("2 min ago") beat together,
  one timer for each pace, and don't read the time again for a glance at another tab (`beats.ts`).

Web: its sidebar holds the places and the search is in its header, both always in sight.

Code: `src/features/tabs/*`, `src/ui/tab-foot.ts`, `TabFoot.tsx`, `src/features/launch/tab-root.tsx`,
`src/features/shared/beats.ts`; tests `apps/mobile/test/features/bottom-bar.test.ts`, `bar-control.test.ts`,
`beats.test.ts`.

## Addendum (2026-12-22): Android's way into a screen and out of it

Leaving a conversation on Android, what was in it could be gone on the first frame, and only the bar with its arrow went
on sliding over the list. The slide itself read as slow: half of its 400 ms went by before the screen was halfway in.

- **What leaves is held before anything takes it out.** A popped screen keeps its views while it slides
  (`Screen.startRemovalTransition`), and react-native-screens started that with a `post`. A frame already running mounts
  what was pulled meanwhile before any posted work gets its turn, so a pop that landed in one (an agent's line moving, a
  list settling) found the screen already empty. Our patch starts it in `willMountItems`, which React Native calls on
  the main thread right before the mount: whatever the order, the views are held first. That mount can also carry a
  transaction pulled before the pop, so the moves of the addendum of 2026-12-07 are still left out.
- **Most of the way at once.** 350 ms in and 300 out on Material 3's standard easing: two thirds of the way at 100 ms,
  where the old slide was at a seventh. Over the tabs, which stay where they are, the screen slides alone. Over another
  screen, that one gives way by 30%, as on the iPhone, where both used to move the whole width. Less motion is still a
  cross-fade (`pushAnimation`).
- **No holes on a tab's way in and out.** A Skia canvas draws nothing until its surface is up, and Android takes the
  surface away with every tab one leaves, so faces and the home's sky blinked out for a few frames both ways. Every
  living face in a tile has its still under its canvas (`StaticAvatarView`), which covers it whole, and the home's sky
  is no canvas any more (addendum of 2026-12-24).
- **What fades in always arrives.** Reanimated 4.7.1 starts an entrance as the change is read, and Android can put the
  view on screen only after that: on a busy or slow phone every frame of a 160 ms fade ran before its view existed, and
  the view then stayed invisible for good (the Drive with its title and filters and nothing under them). 4.7.2 holds the
  frames until the view is queued, so the app is on it ahead of the version Expo 58 names, with the same peers.
- **A screen opens with what it has.** A list already read is there as its screen comes in, on both systems: only what
  shows later, a list over its skeleton or a new section, plays its entrance (`LayoutAnimationConfig skipEntering` in
  the page frames). It used to come in empty and fade the list in once it was already in place.

Web: its conversations change in place.

Code: `patches/react-native-screens`, `src/lib/nav.ts`, `src/agent/AgentAvatar.tsx`, `src/ui/LargeTitleScreen.tsx`,
`src/features/shared/PushedLargeTitle.tsx`; tests `apps/mobile/test/nav.test.ts`.

## Addendum (2026-12-23): Android draws its agents in the window's own pass, and a conversation is placed once

A slow Android phone spent nearly all of its main thread on faces. Every living agent, aura and sky was a Skia canvas,
and there each canvas is a surface of its own: every frame of every one costs the main thread a change of GL context
and a buffer swap. The home with a few agents at work held sixteen. And a conversation was placed in steps: its list
went to one end, then aimed again for each thing learned meanwhile, behind the skeleton or, on a slow phone, in sight.

- **An agent's frame is one list of numbers** (`src/agent/drawing-numbers.ts`). The engine stays the only source, drawn
  into the recorder it already had. A native view of ours paints the list on a thread of its own, into a picture that
  shows with the rest of the window (`LiveAvatarView` in `modules/app-perf`). An outline is a layer wiped around it,
  because before Android 11 a clipped path has a jagged edge. An agent's aura is a view of the same module (`AuraView`)
  on the display's clock, which the app holds still with the faces at work. iOS keeps Skia, whose canvases are layers
  there and cost no swap, and so do the widgets' charts and every sky but Conversas' (addendum of 2026-12-24) on both
  systems.
- **A sky on a canvas rests while something moves.** It only decorates, so it holds with the idle faces: while a list
  moves, while a screen slides in and once it is scrolled out of sight.
- **What it gave**, both versions in one run on GitHub's emulator (Android 15, 4 cores, no GPU): a frame of the list
  under the finger went from 200 ms to about 115, 65% more of them in the same gesture, and what the app asks of the
  main thread in each from about 80 ms to under 1. A conversation, with few living faces, costs what it did.
- **What takes room is known before the list is placed**: the line over the new messages when their page is on the phone
  (on Android too), the pill of a request sure to be out of view, and the request that waited over the field the last
  time this conversation was open, with the room it took then. One decided meanwhile is gone before anything shows. A
  scroll with nowhere to go ends at once, where it waited for an event that never comes (our patch of Legend List).
- **A conversation's words are there before its screen slides**, or come in softly over it: ready within 50 ms of the
  screen they show at once, later they take 160 ms to come in, slide or not. All at once in the middle of the slide they
  read as the screen blinking. What was kept here shows without waiting more than 120 ms for what came since, which
  comes in under the "Novas" line, and the shapes of a conversation not here stand only past 450 ms. What makes most
  openings the first kind is ADR 0268's reading ahead.

Web: its canvases are the browser's, and its conversations change in place.

Code: `src/agent/{AgentAvatar.tsx,AuraFace.tsx,aura-layout.ts,native-still.ts}`, `src/lib/app-perf.ts`,
`src/agent/clock.ts`, `src/sky/clock.ts`, `src/features/chat/{ask-store.ts,dock-height.ts}`,
`src/features/chat/screen/{ChatList.tsx,rows.ts,useDockFollow.ts,useFollowEnd.ts}`, `src/features/chat/scroll.ts`,
`patches/@legendapp%2Flist`; tests `apps/mobile/test/{drawing-numbers,aura-layout,clock}.test.ts`,
`features/{asks,chat-prepare,chat-open-send}.test.ts`, `features/chat-reading.test.tsx`.

## Addendum (2026-12-24): the app opens on its sky, and a pull brings the right hand

The app opened on a game of hide and seek that took 1.7 s of its own before the home could be touched, over a page with
nothing in common with it. Conversas' sky was one flat picture that a pull only stretched, under a circle of small
faces. They are now one place: the sky the app opens on is the one that ends up behind the bar, and the agent on its
cloud is the right hand.

- **The sky is light, and it has depth** (`src/sky/pixel-sky.ts`). At rest it is a pale haze with two faint clouds, so
  what stands over it leads. Its clouds are at three depths, which a pull and the scroll leave behind one another, and
  more of them, over deeper tones, come from above the screen as the page is pulled. Under the list it folds to the bar,
  where clouds go up far slower than the rows and melt with them.
- **It costs the list nothing.** Each drawing is made once, a texel a cell, and the GPU draws it large
  (`PixelPictureView` in `modules/app-perf`): a whole screen of sky keeps about 100 KB. The finger moves them as
  transforms, and the clouds go by on a clock of the module's own, about ten steps a second. Nothing of it is a canvas,
  which Android takes away with every tab one leaves.
- **Opening** (`src/features/launch`) starts on the launch image to the pixel, which goes with no fade. The sky opens
  cell by cell out of the agent and a cloud comes up under its feet, both by the system's own animations, since
  JavaScript is busy with the first screen then. That first frame comes alone, with nothing but the first screen's read
  asked for: the app's own screens, drawn with it, held the launch image still for 0.4 s more. Once the app is ready that sky folds up into the home's, each cloud
  landing on the one it becomes, the page comes up after it, and the agent leaps into the right hand's field, taking its
  look on the way.
- **It keeps nobody waiting.** The least it takes is 0.42 s and 0.69 s to leave, and a touch reaches the home as soon as
  it starts to. It waits 1.2 s at most for a home not drawn yet. Over any other screen (a conversation a notification
  opened, signing in) the sky lifts off whole. Past 2.5 s one line says why it is still there, and with a server that
  doesn't answer the sky goes up to make room for the reason and its button, which stay through every new try until the
  app can open. The notice on Conversas does the same.
- **Its way out is seen.** By the wall clock an iPhone spent all of it inside the one frame that puts the home on the
  screen. It has a clock of its own on the UI thread (`foldTick`), which starts once two frames in a row came on time,
  200 ms later at most, and which a long frame holds.
- **A pull brings the right hand** (`src/features/chats/PullAgent.tsx`). It comes up from behind a cloud with its eyes
  on the finger, is off in the wind for as long as the news take, the sky rushing by, and lands glad only when they
  came. Its faces are thirteen stills drawn once, at free moments after the launch, and what moves is on the UI thread.
  The other places keep the circle of faces.
- **That pull is ours on both systems** (`src/ui/PullDown.tsx`). Android's own brings a disc down over a list that stays
  where it is, with nothing behind it. The iPhone's, on a page that makes room for its bar by itself, asked for the news
  only some 216 points down: an ordinary pull showed the agent and refreshed nothing. Both now take at 70 points, under
  the finger on the iPhone and on letting go on Android, as each system's lists do, and the page waits 82 down.
- **Reduced motion**: the launch image fades, the sky and the clouds stand still, and so does the agent.

Web: its first load already has a sky of its own (`BootSplash`), and the browser is what reloads a page there.

Code: `src/features/launch/{LaunchSplash.tsx,Opening.tsx,logic.ts,fold.ts}`, `src/sky/{pixel-sky.ts,PixelSky.tsx}`,
`src/features/chats/{HomeSky.tsx,PullAgent.tsx,pull-agent.ts}`,
`src/ui/{PullDown.tsx,pull-down.ts,pull-stage.ts,list-events.ts,LargeTitleScreen.tsx}`, `modules/app-perf`; tests
`apps/mobile/test/pixel-sky.test.ts`, `pull-down.test.tsx`, `features/{launch,pull-agent,pull}.test.ts`,
`features/launch-splash.test.tsx`.
