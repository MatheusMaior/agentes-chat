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
- The agent engine stays single. `@agenteschat/ui` exports `./agent/engine` (the existing `engine.js`) and the DOM-free sky math. The app draws through a small adapter from the engine's `Ctx2D` subset to React Native Skia. The sky and the fuse in the app are a Skia shader whose output a test compares against the shared math.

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
    With something not saved on screen, the app's router follows it after all: that one action would take the sheet, and
    what was written in it, without a question. A notification or a link to another workspace or server asks first too
    (`leaveWorkspace`): each screen with something not saved once, and the workspace changes only when all of them go.
    A screen that is sending has nothing to ask: what was tapped opens once it went through (`useHoldWhileBusy`).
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
  is not listed again under Conversas. The field says so ("Search people, agents, messages").

## Addendum (2026-12-05): a swipe right on Chats opens You through the sky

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
transitions so that its content stays during the exit animation, and that starts on a `post` that runs before the frame
mounting the transactions pulled just before the pop. expo-router dispatches `back()` one commit after the state update
of the same press, so a press that changes a wrapper's `pointerEvents` or style (Fabric flattens or unflattens it, which
moves its child) or reorders keyed children, then goes back, left the moved view held by its old parent. Upstream keeps
it in Stack v4, so our react-native-screens patch handles it:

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
