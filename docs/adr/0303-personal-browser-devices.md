# 0303. A browser profile as a personal device

- Status: Proposed (addendum 2026-12-22: the code carries the owner's agents, and the app
  hands it to the extension, see the last section)
- Date: 2026-12-12
- Builds on ADR 0025 (connected computers), ADR 0040 (the agent's browser), ADR 0110 (shared profiles) and ADR 0250 (who wrote a message)
- Amended by: ADR 0304, addendum of 2026-12-14 (§5: every site is the installation's own, and local origin approval
  only asks for a site the person keeps from the extension in the browser); the addendum of 2026-12-22 below (§1: a new
  browser starts with the owner's agents allowed)

## Context

A person wants help with a tab in the browser where they already signed in. Copying the profile would expose
unrelated accounts. Giving the extension a computer token would also give a browser access to operations designed
for a runner. The person may have several browser profiles or use a different device to ask for help.

## Decision

1. Each installation pairs with one workspace as a personal browser. A member with `pair_computers` creates a
   five-minute single-use code in Settings › Devices. The browser exchanges it for its own bearer credential.
   Both secrets are random and only their hashes are stored by the server. A new browser has no agent grants.
   Only its owner can see it, give it agents or disconnect it. Leaving the workspace deletes the browser.
   Deleting an agent revokes its grants and cancels its pending browser actions. A workspace reset
   ([ADR 0201](0201-resetting-a-workspace.md)) keeps the owner's pairing and clears all agent grants and calls.
2. The person asks an authorized agent in their direct conversation in the app. The browser credential gives
   no access to messages, account settings, files, terminals, runners or the model API. The extension handles
   tab sharing, approvals and taking control back. The agent uses `personal_browser` through the Tool Gateway
   with `browser:use`, only on the owner's request in that DM. A routine, a shared channel, another person's
   request or a relayed message cannot borrow the profile. Ordinary `browser_*` tools stay on the agent's computer.
3. One authenticated long poll at a time reports presence. An action has a random id, a two-minute deadline and
   a single transition from pending to offered, then to started after local checks. A rejection can end the
   offer directly. The extension needs fresh server authorization before every action. Cancellation, expiry,
   disconnection, pausing and removing the agent invalidate pending work. An ambiguous failure does not trigger
   automatic replay. The browser may already have acted before a cancellation arrived.
4. Replicas exchange wake-ups by id. The command and reply are sealed separately with a purpose-specific key
   and the workspace, browser, agent, run, call and direction as associated data. The unlogged mailbox holds one
   call per browser. Its row is removed on completion, with the grant or by the expiry sweep. The usual tool
   transcript and audit rules still apply. Text from a page is untrusted. A requested screenshot is a tool image.
5. The extension limits each agent to the tabs the owner shared with it or allowed it to open. The agent's site
   list and local origin approval both apply. Page code is packaged with the extension. There is no remote script
   or general browser protocol command in the contract. The person sees which agent is acting and can take over.
   The sharing gesture authorizes routine actions in that tab, subject to the checks in
   [ADR 0304](0304-browser-autonomy.md).

## Consequences

The browser must be running and able to reach the server. A local install can use a loopback server. Other
connections require HTTPS. The browser keeps the site's login. Content the person authorizes the agent to read
may reach the workspace backend and its configured AI provider. A person who wants to keep a page private
leaves that tab unshared.

## Addendum 2026-12-22: on by default for the owner's agents

A new browser had no agent grants, so a person who paired it and closed the dialog, or paired with a code from another
device, had a browser no agent could use. This replaces "A new browser has no agent grants" in §1. Everything else is
unchanged.

- Pairing grants the browser to every agent its owner may give it (`eligible`: agents the owner can talk to, with
  `browser:use` or a `personal_browser` grant and no `personal_browser` deny). The extension gets them in the pairing
  answer, and the Devices dialog opens with them switched on. The owner switches any of them off there.
- Who can drive it does not change (§2): only the owner's own request in their DM with the agent. Other people's
  messages, shared channels, routines, webhooks and relayed messages still cannot. The agent's site list, the
  critical-action checks, the tab group, the cursor, Take over and Pause still apply.
- An agent created later is not added on its own: the owner switches it on in the browser's settings.

## Addendum 2026-12-22: the code carries the owner's agents, and nobody copies it

Agents were chosen after pairing, and the extension sent the person to the web app for it. Somebody who uses a server of
their own through the desktop app is signed in there and not in that browser, so the last step of connecting ended at a
sign-in page. This builds on the addendum above: the owner sees and changes the agents before the browser connects.

1. **The agents come before the code.** Settings › Devices shows them first, all on, and makes the code with what the
   owner leaves on (`agentIds` in `POST …/browsers`). The server checks them as it does for a connected browser and keeps
   the grants on the pending row, and the exchange returns the ones still allowed then. The browser is ready as it
   connects. A code that names no agents (an older app) carries every agent its owner may give, as in the addendum above.
2. **A pending code is no browser.** Its row already holds grants, so the agents' tools skip every row whose code was not
   used yet (`browsersForRun`). An expired code takes its grants with it.
3. **The way back to the app is the app the person uses.** A code made in the desktop app says so (`desktopApp`, kept on
   the row and returned to the extension with its profile). "Ask in the app" and "Manage access" then open the server's
   own `/desktop/back` page, whose fragment holds the app's link to that conversation or to Devices. The desktop app
   takes only a server it has, a workspace's id and an agent's id from the link, and builds the address itself. The page
   also offers the same place in the browser, for a computer without the app. A link carries no credential.
4. **The app's page and the extension find each other.** On the three pages that connect a browser (Settings › Devices,
   the apps page, `/connect/browser`) the extension adds a script of its own, in its isolated world, that writes on
   `<html>` that it is there and whether it is connected, with this browser's device id on its own server's pages alone.
   The page marks the button that opens the extension's panel, which the browser allows on the person's own click, and
   puts the code where the panel reads it. The names both sides use are in
   `packages/client/src/lib/browser-extension.ts`. **Pairing still takes the person's click inside the extension**, next
   to the workspace and the server's address: a site can offer its own server, and never connect a browser by itself.
5. **A page for somebody the browser doesn't know.** From the desktop app, "Continue in the browser" opens
   `/connect/browser` on the person's own server, with no sign-in. The invite (the code, the workspace's name and ids)
   rides in the fragment, which no server or proxy sees, leaves the address bar at once and stays in that tab for a
   reload. The page offers the extension, goes on by itself once it is installed, and at the end leads back to the
   conversation in the app. It goes by way of `/desktop/sign-in`, the one address of the site every published app
   already opens outside its window.
6. **From the extension, the server's address is enough.** It asks where the person uses agentes.chat and opens
   `/?open=browser` there: Connect a browser for somebody signed in, and for anybody else the way on in the desktop app
   (`agenteschat://desktop/signed-in?server=…&open=browser`) or the sign-in. A server the person has open in front is
   offered by its address.
7. **The code by hand stays**, for another browser, a browser with no side panel and an extension from before this. The
   extension tells a sign-in code ("Open on another device") and a server at a plain http address apart from an
   incomplete code. The app says beforehand that the extension needs an https address when the server has none.

The extension updates from the Chrome Web Store at its own pace and servers at theirs. A server without `desktopApp`
opens on the web as before, one that doesn't know `?open=browser` opens its home, and an extension that doesn't say it is
there leaves the app's own steps as they were: install, "I've installed it", then its panel reads the open dialog or takes
the code.

## Addendum 2026-12-22: allowed from the chat in one click

- A person's paired, unpaused browser that an agent may be given but isn't is offered by `request_permission` as
  `personal-browser:<id>`, only on that person's own request in their DM with the agent (`browsersForRun` with
  `granted` false). Anywhere else it isn't listed.
- Its card is theirs alone (`ownerApprovers`, `required` and `personal`): no admin, owner role or cover decides it.
  Allow writes the grant, the same row the Devices page writes, and the run goes on with `personal_browser`; Not now
  leaves it off with no reason asked. Who the personal browser serves is unchanged.

## Addendum 2026-12-22: a browser belongs under the computer it runs on

A browser may name one of its owner's own computers as the one it runs on (`browser_devices.machine_id`, null when
unknown). Only a computer its owner paired qualifies: never someone else's, a server running as a system service, the
workspace's computer or this server's own. At pairing the server guesses it from the request's platform
(`Sec-CH-UA-Platform`, else the User-Agent), and only when the owner has exactly one such computer of that system. The
owner changes it in the browser's settings. A browser with a computer and no name of its own is shown as "Chrome on
<that computer>" in the apps; the extension and the agent's `personal_browser` devices list get that computer's name, and
a removed computer's name is no longer used. The devices list nests it under that computer, as a phone is, and lists the other browsers after
every computer. The computer link changes nothing about who may use the browser: §1 and §2 still decide that.
