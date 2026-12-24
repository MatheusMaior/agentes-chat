# 0304. Work autonomously in a shared browser tab

- Status: Proposed (addendum 2026-12-14: the agent decides where to go, see the last section)
- Date: 2026-12-12
- Amends ADR 0303. Agent approval levels remain as defined by ADR 0173.

## Context

A person who shares a tab and asks for a task in the app should be able to stay in the conversation while
the agent works. Confirming every field, click and key makes the owner operate the page step by step.

## Decision

1. Granting a tab to one agent on one origin covers reading, scrolling, interacting with controls, navigation
   within the origin, focusing, capturing and closing it. The extension describes this access at sharing.
   Normal work requires no further local approvals. The authenticated request, agent permissions, workspace
   policy, site list, expiry, fresh server authorization and document checks still apply on each call.
2. A toolbar gesture grants access only in the current tab. Expanding access requires a decision when opening
   or navigating to a site outside the active grant. The native host permission alone cannot cover a different
   agent or origin. A new tab on a site already in use can reuse an existing host permission for that agent and
   exact origin. The last grant ending releases temporary host access. Cross-origin links and form submissions
   require confirmation before the action. A redirect never silently grants the next origin.
3. Before the final action, the isolated page inspects the live control, its destination and its form or dialog.
   A likely financial commitment, account access change, irreversible loss or private disclosure requires
   a single local decision. The tool may add a `risk` for consequences it understands from the task. There is
   no flag that disables the document check. Check the same node, risk and target again just before acting.
   A refusal, timeout, changed target or takeover does not authorize a retry.
4. A screenshot is part of the tab grant. The extension brings the shared tab forward for capture and checks
   the document, visible private fields and embedded frames before and after the window-scoped capture. It
   discards the image on an observed tab switch or navigation. It never asks for permanent access to all sites.
5. The local indicator, cursor, pause and takeover controls remain available. The panel can follow the task
   without making the person switch away from the app to approve a routine step.

## Consequences

Labels and context are evidence, not proof of a site's effects. A custom control, script or language may hide
a risk or trigger a false alarm. Page text and screenshots can reach the configured model. Share only tabs the
agent may see and change, and take over for secrets. No migration or new browser permission is required.

## Addendum 2026-12-14: the agent decides where to go

People had to confirm each new site in the extension ("Permitir acesso a este site?") and each link to another site
("Continuar em outro site?"), and a link they allowed still cost the agent its tab on arrival. The person already asked
the agent for the task, and where to go is part of it. This replaces §2, the last sentence of §4 and the local origin
approval of ADR 0303 §5. §1, §3 and §5 are unchanged.

1. **Every site is the installation's own.** The manifest asks for `<all_urls>` in `host_permissions`, so the browser
   grants it with the installation, and to an unpacked folder each time it is loaded or reloaded. A screenshot no
   longer needs the toolbar gesture on its tab. Only http and https pages are sites (`browserSite`), so file pages
   stay out even where the browser lets the extension read them.
2. **Opening and leaving a site is the agent's call.** Opening a site in a new tab and navigating its own tab to another
   site need no local decision while the browser lets the extension reach the site (`siteAccess` answers `site`). The
   agent's site list (`agents.browser_allowed_domains`), the workspace policy, the owner's own request in their DM, the
   fresh server authorization before each action and the document checks still apply on every call. The tool tells the
   agent that nobody confirms a site for it: it goes only where the person's request leads, never where a page sends it.
3. **The grant follows the agent's own action.** After the agent's click, key or choice on a page, the tab's grant moves
   with the tab to the site that action leads to, redirects included, until the agent's next command or for 15 seconds
   (`Grant.follow`, `followedSite`), when that site is in the agent's list and the browser lets the extension in. A
   link or a form to another site no longer asks. The person's own navigation to another site still ends the sharing,
   as do the app itself, a browser's extension store and a private window.
4. **Where the browser keeps the extension out, the person decides.** A person can limit the extension's site access
   in the browser (on click, on specific sites). A site outside it asks as before: the panel's question takes their
   gesture and grants that one site (`requestHost`), and a link to it asks before the click and the grant ends there.
   The question says how to stop it: allow the extension on all sites in its details. The browser refuses to let an
   extension remove a site its manifest asks for, so a site allowed this way stays, like the sites the person chose,
   and the person changes it in the extension's details. The extension no longer gives sites back
   (`releaseUnusedHosts` is gone, and disconnecting leaves site access alone). When the person limits the access, the
   worker asks the browser what it still reaches (`removed`): the device stays connected while the app's site is
   allowed, and only the shared tabs it no longer reaches stop.
5. **What still asks.** §3: a likely payment, account access change, irreversible loss or private disclosure the page
   shows, and any `risk` the agent sets, ask once in the panel. An agent whose approvals are "Sempre perguntar" asks in
   the conversation before every change in the browser, a new site included (ADR 0173, `asksAtAlways`).
6. **A command waits for the page its last action loads** (`loaded`): up to 15 seconds for the page and 3 more for its
   new document's grant, before its own checks, instead of failing as if the person had stepped in.

Consequences:

- A page's text can try to lead the agent to another site where the person is signed in. The agent's judgment, its site
  list and the critical-action checks are what stand there now. A person who wants a say on each site narrows the
  agent's site list, sets its approvals to "Sempre perguntar" or limits the extension's site access in the browser.
- The browser shows the extension as able to read and change every site. A listing in an extension store would carry
  that warning at installation. An unpacked installation gets the access with no prompt when its folder is replaced
  and reloaded.
- A link that opens a new tab leaves that tab outside the agent's grant: the agent opens the address itself.

## Addendum 2026-12-22: the agent never takes the front

Every screenshot brought the shared tab forward and focused its window, and every tab the agent opened came up in front.
While an agent worked, the person's own tab and window kept being taken from them, and their typing landed in the
agent's tab. This replaces the first sentence of §4. The rest of §4 and the 2026-12-14 addendum are unchanged.

1. **The agent's tabs stay in the background.** `open` creates the tab with `active: false` in the person's current
   window, in the agent's group. Clicks, fills, keys and reads work on a background tab through `chrome.scripting`
   as before. No `debugger` permission is added.
2. **A screenshot never brings a tab forward.** It captures only a shared tab that is already the active tab of its
   window, focused or not. A background tab answers that the agent should use read instead. The document checks and
   the discard on a tab switch or navigation stay as they were.
3. **Only the person brings a tab forward:** View tab in the panel, or the agent's `focus` action, which the tool
   tells the agent to use only when the person asks to see the tab. The tool also tells it to prefer read, and that a
   background page runs its timers slowly, so it reads again after waiting.
4. **The toolbar shows the work.** While an agent's command runs, the extension's badge shows "..." on a green
   background. A pending decision ("!") and a pause ("Ⅱ") still take precedence; otherwise it shows the shared tab count.

Consequences: an agent that needs to see a page's pixels asks the person to look at the tab, or works from read.
