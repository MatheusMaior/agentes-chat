# 0265. The desktop app in one window

- Status: Proposed (in progress: built in steps on one branch; this record says what is built as each part lands)
- Superseded by [0311](0311-local-install-access.md) for the local setup screens and access confirmation in §§3–4
- Date: 2026-11-26
- Amends: ADR 0036 (desktop app: its windows and Preferences), ADR 0066 §1 (the first run) and §7 (agentes.chat on
  this computer: reach through Tailscale)
- Builds on: ADR 0025 (connected computers), ADR 0035 (connect links), ADR 0154 (workspaces of every server in one list),
  ADR 0158 (the server here: stop, sign-in without e-mail)

## Context

The desktop app grew three windows of its own, each with its own size: the welcome window (where the workspace lives,
Connect, Install, Run here, the offer to let agents use this Mac, macOS permissions, the iPhone setup, connect and pair
links), Preferences (General, Servers, Folders, Tools, Activity, Advanced, Updates) and the main window, which loads the
server's site with the app's cover over it. A first run jumps between them: a place is picked in the welcome window,
sign-in happens in the main window, then the welcome window comes back twice, for the offer and for the permissions.
Settings live in two places (the site's workspace settings and the app's Preferences), and Preferences' tabs about this
computer appear only once a workspace uses it.

Running agentes.chat on this computer for a phone and a team asks for homework outside the app: download and install
Tailscale (the Mac App Store variant may never share), create an account, connect it, come back to a switch that was off
and grey, then allow HTTPS in the tailnet's admin page within three minutes. On Linux the terminal is part of it
(`tailscale set --operator`, `tailscale up`). The address is this computer's own name on the tailnet, so it changes when
the computer is renamed, and with reach on the main window opens the tailnet address: a tailnet outage locks out the
person sitting at the computer that runs the server.

What keeps it all working (open at login, the macOS permissions that macOS takes back with updates and about once a
month, reach, the nightly backup, updates, staying awake, starting after a power failure) is spread over the popover, the
cover, General, Servers and Updates, and some of it can be skipped once and never seen again.

## Decision

### 1. One window

- The main window is the app's only window. The tray popover and the notch stay as they are (they are the menu bar and
  the notch, not windows people manage).
- The welcome window, Preferences and the offer/permissions sheets become **the app layer**: a local webview in the main
  window carrying the app's own bundle, as the cover does (ADR 0036, the cover's two layers). It shows full window (the
  first run; everything else when the site isn't there, and on Windows and Linux, where one web view can't be drawn
  over another), or as a card over the site (This Mac's settings, getting this Mac ready, a connect or pair link). The site never gains a command for this computer: a click in the layer is the app's, as a click in
  Preferences was.
- `Cmd+,`, the menu bar's settings item and the popover's "This Mac settings" open the layer on This Mac's settings.
  They work in every state (offline, a server that doesn't answer, signed out, before any server is chosen): the layer
  is the app's, so it never waits for the site.

### 2. The first run signs in first

- The first screen is sign-in to agentes.chat (Google, Apple, e-mail), with two rows under it: run agentes.chat free on
  this computer, and sign in to a company's server by its address. A server found on this computer or the person's
  tailnet shows on top with Sign in. Installing on a server is a line at the end. Amends ADR 0066 §1 (the three places
  side by side).
- Google and Apple go through the browser as today (the desktop sign-in hand-off); the window says so and follows by
  itself.
- Every screen of the first run is one card over the team's sky, which fills the window: the team drawn small at the
  card's top, then the step, the title, what it asks and its buttons on the card's own edges (Back on the left, one
  filled button on the right). The sheets (§1) and This Mac's settings (§6) are the same card over the site, so the app
  reads as one set of dialogs with one type scale, one icon column per surface and no card inside a card.

### 3. Running agentes.chat on this computer in three steps

- Who owns it (name and e-mail), where it will be used (this computer, or the phone and the team too; the second is
  chosen when the system's Tailscale is already connected), and how the phone and the team get here (only with the
  second, and skipped when the system's Tailscale is already connected). Then the setup's steps, and at the end the
  phone's QR code and its three steps.
- Waiting on the person elsewhere (installing Tailscale and signing in to it, its HTTPS approval) has no time limit:
  the screen says what is left in plain words ("one click left") and goes on by itself.

#### Optional programs for agents (2026-12-18)

The three questions decide where the server runs and who can reach it. On a fresh install, before starting the
server, the desktop app also looks for the agents' programs. It offers only what's missing, with a choice of browser,
Claude Code, Codex, developer tools (Git, ripgrep, Python 3, Node.js) and the Linux virtual desktop (TigerVNC and
XFCE). Each choice is optional. Folders and tools offers the same installation before and after pairing, with the other
coding programs there too. Permissions stay separate from downloads. Workspace controls appear after pairing.

Only the app's local layer can ask the bundled runner for a named program (`app-programs`). The runner chooses the
packages and executables. It uses Homebrew, WinGet or the system's graphical authorization for APT. It checks the
result on disk and offers a retry for the remaining programs. Continuing during a download leaves that one running
and skips the queue. An incomplete computer sync, including a refused host token, fails the computer step. A newly
created owner with no workspaces yet is a valid sync.

The app's copies of the coding programs and Chrome for Testing live under `~/.agentes-runner/programs`, outside
workspace folders. Only executable files are reused. Accounts and browser profiles stay with their workspaces.
In app mode the runner uses the pinned builds and checksums shipped with the app, including for a later sign-in or
turn. A server the person connects can't supply a different download. Standalone services continue to accept their
server's pin list (ADR 0228 §6).

### 4. How the phone and the team reach it: the person's choice

- The app carries no network software of its own. Reach is one of two ways, chosen in the first run's third step and
  changed any time in Settings › This Mac › Server on this Mac:
  - **Tailscale**, installed by the person from Tailscale's own download page (on a Mac its standalone download: the
    App Store variant can't share). The app reads the system's Tailscale; when it is missing or signed out, the step
    says what to do there (download it, open it and sign in; on Linux and a Mac with only the command-line tool, the
    command to copy), waits with no time limit and goes on by itself once it is connected. The server is shared with
    `tailscale serve` over HTTPS (never Funnel), as before.
  - **An address of the person's own**: a tunnel or proxy running on this computer that leads to
    `http://127.0.0.1:<PORT>` (the step shows the port, with Copy). It must be `https://` and an origin only. The app
    confirms it leads to this very server: in native mode the server answers `GET /api/native/here-id` with a random
    id made when the process starts, for any Host (the one exemption from the 421 guard of §5, GET and HEAD only, no
    cookies, `no-store`), and the app compares the id through the address with the id at the loopback address, before
    and after `PUBLIC_URL` moves to it. A miss names the reason (not https, doesn't open, another server, an error).
- Both set `PUBLIC_URL` to the address for people; the main window on this computer stays at loopback (§5). The way is
  saved with the server here (`way`: `tailscale` or `address` with its URL). The app checks it every minute; three
  misses in a row are "1 thing needs you" with the fix (§7).
- Nothing third-party is bundled or redistributed for reach: no daemon, no license notices, no extra build job.

### 5. The computer that runs the server opens it directly

- The main window on the computer that runs the server loads it at its loopback address, never through the address for
  people. The phone, the team and links use the address for people (§4). Cookies are per origin, so each address keeps its own sign-in.
- The server (native mode only) trusts `http://127.0.0.1:<PORT>` beside `PUBLIC_URL`, computed on every start and
  never written to `.env`; answers 421 to any other name, serves `127.0.0.1:<PORT>` as itself (no redirect, no HSTS)
  and sends a page opened at `localhost:<PORT>` there (`http/native-hosts.ts`). On that host its sign-in cookies are
  named `agentes-<PORT>.<name>` without `Secure` both ways (`http/loopback-cookies.ts`), so reach turning on or off,
  or another server on 127.0.0.1, never signs the window out; the address for people keeps Better Auth's own names.
- Redirects within one browser are paths (the sign-in page, its errors, the API's error pages), so they stay at the
  origin asked. A provider's sign-in (Google, Apple, GitHub) can't start at the loopback address while `PUBLIC_URL` is
  another: its return lands on `PUBLIC_URL`. `auth-config` names `publicUrl`, and every link the site hands out (copy
  link, share, invitations, commands for another computer) uses it.
- An MCP server's sign-in started at the loopback address comes back there (RFC 8252): the client registered with its
  authorization server lists both callbacks, and the state keeps the one used. Apps configured by environment and
  Composio return to `PUBLIC_URL` alone.
- The loopback origin gets no extra privilege: nothing trusts a loopback Host, a 127.0.0.1 peer (Tailscale and a tunnel on this
  computer both forward people's requests from there, and set any Host they are given), `X-Forwarded-For` or
  `Tailscale-User-*`.
  The Host only picks which of the server's own origins answers.

### 6. Settings › This Mac

- Preferences becomes This Mac's settings, in five sections: Overview (who uses this computer, and "Always on"), Folders
  and tools, the server here (only when it runs here), Activity, and the app's settings (notifications, menu bar, notch,
  language, compatibility mode, the advanced limits). Updates are the Overview's version line and the app menu's Check
  for Updates; the list of servers is the site's workspace switcher (ADR 0154) and Add in the Overview.
- They open as a dialog over the site: a card with the sections in a list beside the page, the site dimmed behind it,
  closed with ×, Esc or Cmd+W back where the person was. Inside it one surface: groups without a card, icons without a tile.
  The page keeps a fixed head, the open section's name on the list title's line with × at its end, and scrolls under it,
  fading at its ends as every dialog's body does (`ScrollArea` in `packages/ui`).
- The dialog holds This Mac alone. The workspace's own settings stay on its page, whose list has a This Mac group that
  opens the dialog on that section; the dialog leads to the workspace's settings only where one of its rows needs it
  (inviting people to the server here), by the workspace in the page's address.

### 7. The essentials stay on, and say when they fall

- Open at login, the macOS permissions agents need, reach, the nightly backup, installing updates by itself (ADR 0036
  §9) and staying awake while serving are on by default; starting after a power failure and signing in by itself after a restart are
  macOS's own settings, a button away.
- They are read when the app opens and whenever its window comes back. One that fell is "1 thing needs you" in the
  popover and beside Overview, and a system notification, each with the one action that fixes it.
- The permissions step asks for notifications, Screen Recording and Full Disk Access, each read live while the person
  turns it on. Local Network (Android phones over Wi-Fi) is asked only when an Android phone is connected.

## Consequences

- One window to learn, one size, one place for settings, and a first run that never leaves it.
- A phone and a team reach a server on someone's computer through the Tailscale they already trust, or a tunnel of
  their own; the app guides the first and checks the second, and carries neither.
- Tests and help pages about the welcome window and Preferences move to the layer and This Mac's settings.

## Addendum 2026-12-03: the address people saved keeps working

A server shared through Tailscale on 8443 (443 was taken then) came back after a restart on 443 once 443 was free,
while Tailscale's old share on 8443 still led to it. Every device that saved the 8443 address got the guard's 421 (§5),
and the desktop window loaded it again and again with no explanation.

- The port is sticky: sharing again after a start keeps the HTTPS port of the current `PUBLIC_URL` while nothing else
  is shared there (`tailscale.rs` `https_port`), and moves only when that port is taken.
- The guard answers `PUBLIC_URL`'s own host name on another port (only an https `PUBLIC_URL`, never another name, so
  DNS rebinding is still refused): a page (an HTML GET) gets a 308 to `PUBLIC_URL` with its path and query, anything
  else a 421 `{ "code": "server.moved", "url": "<PUBLIC_URL>" }` that pages of the apps may read.
- The apps follow it: `checkServer` (`@agenteschat/client`) asks the new address once when the saved one says it moved
  there, only another https port of the same name. The desktop cover, over a page that hasn't painted, asks the server
  once a showing: moved, the app's list keeps the new address in the old one's place and the window opens it
  (`cover_moved`; the redirect itself, while the cover is up, is never sent to the browser); something other than
  agentes.chat at the address is said with a way out (another server, Try again), never loaded again and again. The
  phone moves every place, session and account on the old address to the new one when its server check finds the move.

## Addendum 2026-12-18: another computer's code, and the site's language

Someone opening the server here from a second computer met the sign-in page's "Type the code" with nowhere to find
it: the code lived three pages deep in the site's account settings, and the server's page on the computer that runs it
showed only the phone's QR code.

- The server's page says how to use it elsewhere in three tabs: the phone (the QR code and the app's stores), another
  computer (the code its sign-in page asks for under "Have a code?", with the sign-in link to copy) and someone from the
  team (an invitation, and this computer shared in Tailscale). Each tab makes its own one-time sign-in when it first
  shows and keeps it while another tab shows; `local_server.rs` passes the server's code along with its link.
- The site's account menu opens "Open on another device" in one click, and the sign-in page's words say where it is:
  click your name, then Open on another device › Computer (or Phone, on the phone).
- The app's own windows speak the language the site shows. The site says it with `this_mac` `locale`, only to an app
  that says `locale` and only as one of the app's languages (`APP_LOCALES` in `main_window.rs`); the popover keeps it
  for every window (`agentes.desktop.siteLocale`), and each window follows it while no language is picked in the app's
  settings (`systemLocale`: the pick, else the site's, else the system's).

## Addendum 2026-12-22: Accessibility in Prepare

- Prepare asks four things: notifications, Screen Recording, Full Disk Access and Accessibility (for the person's apps, ADR 0258). Accessibility is read without a prompt (`accessibility_access`, `AXIsProcessTrusted`) and, like Full Disk Access, its Allow opens its System Settings pane; it applies without Quit & Reopen. It isn't one of the essentials Overview watches.
- The pairing card names five things agents get: their own browser (and that the person can connect their own Chrome in Devices), the person's apps, commands and coding tools, folders with the person's OK, and opening at login.

## Addendum 2026-12-24: started at login, the page runs hidden

Started at login, the app made no main window until the person opened it, so no page ran: no notification, no sound
and no ring, while the tray icon made it look like the app was listening.

- Started at login, the app makes the main window on the server open now, hidden (`main_window::load_hidden`, `launch`
  in `lib.rs`). Its page runs as it does closed to the tray: conversations live, notifications, the badge, the other
  servers' news. The popover and the tray are as before, a Mac keeps the app out of the Dock, and the window takes no
  focus as it is made. Opening the app shows the page already loaded.
- At login the network is often not up yet. Until the page is there, the server is asked every 5 s and the page loads
  again (`load_until_there`): at once when the server answers after it didn't, else after 15 s, then twice as long each
  time. The server here says itself when it is up. A click on a notification of a page that runs out of sight goes to
  its conversation in the page, without loading it again: a call it rings goes on.
- Out of sight nothing is read: the site marks the open conversation or thread read only when the window can be seen
  (`onInView`). On Windows the page of a hidden window says it is visible, so there it counts as out of sight until the
  app says otherwise (`followWindowSeen`, ADR 0228), from the page's first moment.
- A call's notification skips the 3 s gap between notifications, and counts toward the 60 an hour.
- A window made hidden marks its opening (`cover::opening`) when it first shows, unless its page painted before: out of
  sight a page may never paint (macOS and Linux draw nothing for a window that isn't on screen), and the mark would
  have the next opening clear the web cache and, on Linux, give up the graphics card. On Linux, a page that arrived
  from its server on the graphics card before the window showed is marked arrived (`cover::window_shown`), so a window
  that then stays black still falls back at the next opening. Not with the app's settings over it, where it can't paint.
- Out of sight the page's lost connection comes back as fast as in sight (`reconnectsSlowly`). A browser's background
  tab waits up to a minute, so that old tabs don't all dial at once after a restart, and a ring is over in 45 s.
- Memory: from login on, the app holds the site's web view processes (WebKit's web content process on macOS and Linux,
  WebView2's renderers on Windows), the same as a window opened once and closed to the tray. Before, that memory was
  spent only from the first opening. The window's vitals report it (`webview_bytes`); it was not measured for this change.

## Addendum 2026-12-24: a ringing call brings the window in front, without the keyboard

A call ringing someone whose window was closed to the tray, minimized or behind other windows had a sound, a
notification gone in seconds and a bouncing icon: Answer was in a window nobody saw.

- **The rule: the window may come in front by itself for a ringing call, and for nothing else. It never takes the
  keyboard.** What the person types goes on to the app they type in, until they click in the window or open it.
- The page tells the app of its ring (`this_mac` `ring`: `on`, then `over`, `declined` or `answered`), and the app moves
  its main window (`ring.rs`): shown on the desktop in use, in front of the ordinary windows, not above them for good.
  The page's own dialog rings, so there is no other window, page or permission.
- A ring that ends without an answer here puts the window back: closed to the tray, minimized, or behind the same
  windows. A press on Decline gives the window the keyboard, and gives it back to the app it came from. Answered, or
  opened or clicked by the person meanwhile, the window stays, also when they are back in another app by then. A page
  that loads again in a ring ends it, and one that dies is put back after 75 s. Another call in the ring's place moves
  nothing.
- **A click meant for the app in use is no answer.** The window can appear under the pointer of someone clicking. When
  the page didn't have the focus as the call began to ring, it takes no press for the half second after the window came,
  and a press beside the ring dialog never silences the ring (`ringCameToThem`), as it does for someone who was there.
  On a Mac a minimized window grows out of the Dock for about half a second, and a click could take hold of an edge on
  its way and resize it: for its first 800 ms clicks go to what is under it, however the ring goes on. A click that
  brings the app in use over it then doesn't leave it there: it comes in front once more as that time ends.
- **How each system does it.** macOS: `orderFrontRegardless`, which also brings a minimized window out of the Dock and
  leaves the app in use active. A Mac spends the first click on another app's window on activating it, so while it rings,
  and only then, the site's web view takes that click too: one click on Answer is enough. Windows: the "no activate"
  forms of `ShowWindow` and `SetWindowPos`. A process that isn't in use may not go over the window in use by
  `HWND_TOP`, so the window is put on top of all and off it at once. Linux: on X11 the window appears asking for no focus,
  and the window manager may leave it behind. On Wayland a window can ask for neither, and one that appears may be handed
  the keyboard, so it stays where it is. On X11 the order of the windows isn't kept: a window that was behind others goes
  below them all when the ring ends, and stays in front after Decline.
- **When it doesn't come,** and the ring keeps its sound, notification and icon: the app's notifications are off, its
  settings cover the page, the window is full screen on another desktop or floats for another call, or the system says
  not to interrupt. On Windows that is `SHQueryUserNotificationState` (a full-screen app, a presentation) and Do Not
  Disturb; on Linux, GNOME's and Plasma's Do Not Disturb. On a Mac another app's full screen shows no window of ours,
  and the app doesn't ask to, so a window that didn't reach the desktop in use isn't moved at the end either. A
  minimized one would still fly over that full screen out of the Dock, and again at the end, so it stays in the Dock:
  the app first orders in a window that nobody sees, and asks whether it got there. It asks in its own window's place:
  with two screens each has a desktop of its own, and only a full screen on the window's own one keeps it in the Dock.
  macOS doesn't tell an app that a Focus is on and holds back notifications alone, so there the window comes, as the
  ring sounds.
- Out in front for a ring is not read: until the window has the focus, the open conversation keeps its unread mark
  (`onInView`).
- An older app refuses `ring`, and an older page never says it: both keep the notification and the bouncing icon.
- Not done: a window that was on another desktop of a Mac goes behind the windows of the one in use, since macOS has no
  public call to send it back.

## Addendum 2026-12-25: a Mac's notifications go through the centre their permission is in

On a Mac none of the app's notifications showed. The app asks and reads their permission through
`UNUserNotificationCenter`, which it does at every start, and sent them through the notification plugin, which uses the
older `NSUserNotificationCenter`. macOS takes nothing the old way from an app that has used the new one since it
started: it writes "You can't mix modern clients with legacy clients" in its own log and drops the notification, while
the app hears that it was sent.

- **One function shows a notification, whoever sends it** (`notices::show`): the site's, a call's, the server here's, a
  finished download, the first close, a permission that fell. On a Mac it uses `UNUserNotificationCenter`, on Windows
  and Linux the plugin, as before. Nothing else in the app may use the plugin: on a Mac it would show nothing.
- Its click opens the page it was sent with and brings the window, also from behind another app's full screen, and Stop
  stops the phone's use without bringing the window. What a click needs is in the notification itself, so one clicked
  after the app quit or updated opens the app on its page. The app hears clicks before it finishes launching
  (`notices::listen`), or macOS would drop the one that opened it. One of the server here opens the popover, however
  macOS tells the click (the window's focus and the app reopened, in either order). When the window comes for something
  else in those seconds (a message's click, a link, the menu), it comes alone, with no popover over it.
- **The first notification asks.** While macOS was never asked for this app, it asks as the first one comes, and shows
  that one once the person allows it, if they do within a minute: what waited longer (a call that rang) is no news.
  Someone who said no, or closed the question, which macOS takes as a no, isn't asked again, by the app or by macOS.
  Prepare and the settings ask as before.
- **An update keeps the answer**, a no as well as a yes: macOS keeps it by the app's identifier, also for builds with no
  Developer ID, whose signature is another with each version. Should it forget, the next notification asks again.
- macOS shows nothing of an app in use unless the app says so, and it is in use with its window closed too. It says so.
  The site's notifications still don't show while the window has the focus.
- They are silent, as before. One that isn't shown leaves its reason in the app's log (`window.log`), once until the
  reason changes, with the permission as it reads: "not allowed" beside `Granted` is macOS refusing the app itself,
  beside `Denied` the person's own no.
- A development build outside a bundle has no `UNUserNotificationCenter`: there the plugin sends, in the terminal's name.

## Addendum 2026-12-26: notifications of every workspace

The window shows one workspace and notified only of it. It now notifies of every workspace of the person on that server,
named after its workspace, and a click opens it there: ADR 0071, amendment of the same day. The page asks for them with
the `notify` it already had, so the app needs no update. Other servers and accounts stay a count.

The app shows no notification within 3 seconds of the one before it, a call's aside, nor more than 60 an hour
(`notice_fits`). With every workspace sharing that, one's would silence another's, so the page sends them in turns a
little over 3 seconds apart (`notifyInTurn`): the open workspace's and what waits on the person first, another
workspace's news after them, a call's at once. At most 10 wait; a longer burst loses its last ones. Once the window has
the focus, where the app shows none, what still waited is dropped. The 60 an hour stay, for all
workspaces together, so another workspace's news stops once 30 were shown in the last hour (`NEWS_AN_HOUR`): the other
half is kept for what waits on the person, their direct messages, mentions and missed calls anywhere, and the workspace
on screen. Past the 60 the app shows nothing until the hour frees one.
