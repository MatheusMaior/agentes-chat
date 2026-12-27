# 0302. Public Drive access

- Status: Amended by [0309](0309-file-only-public-links.md) for file selection, by
  [0338](0338-asked-means-approved.md) for the approval of a link the person asked for, and twice on
  2026-12-25 (below)
- Date: 2026-12-13
- Supersedes [0300](0300-temporary-drive-links.md)

## Context

People need a page they can open without a workspace session. A publishing tool may need the bytes
of a JPEG at a URL ending in `.jpg`. Some workspaces run on a private network. A public handout
may need to stay available beyond a single review.

## Decision

Keep the selection, saved versions, permission checks, agent approval, token derivation, response
headers and logging rules in 0300. A single revocable credential controls all addresses for that
selection. The sharing control copies `/api/public-drive/<code>/view`, a standalone read-only
viewer. For a single file, `request_public_link` also returns `/api/public-drive/<code>/file.jpg`
or the corresponding suffix from the pinned media type. Other files download as attachments at
`/api/public-drive/<code>/file`. Collections have no direct file alias. Existing `/s/<code>` addresses
continue to serve media directly and open the viewer for other content.

An operator can configure `DRIVE_PUBLIC_URL` to point these addresses at a separate origin that
serves the public reads and static assets. It grants no sign-in or write permissions. The workspace
and the agent use the same configured origin.

The default is 24 hours from creation or renewal. Explicit durations from one minute to seven days
remain valid. Only an explicit choice of no expiration stores a null deadline. Changing the deadline
keeps the address and the selection. Expired links cannot be renewed. Revocation deletes the link,
including its saved item references. Each read still checks the publisher's authority and the
availability of the saved files.

The agent must obtain one-time approval even for a link that never expires. With
`ASKED_MEANS_APPROVED` on (0338), the words of the person who asked for that file's link are that approval. The reviewed snapshot
records the lifetime. Requests already pending when this change ships retain their original duration.

## Consequences

An unexpired URL can be forwarded. A link without a deadline may remain readable indefinitely.
Revocation stops future reads at all its addresses. Recipients can keep copies they already saved.
Reachability from outside a private network requires a publicly accessible host and routing.

## Amendment (2026-12-25): the operator ends one link

Whoever runs the server can end one link through the operator API (ADR 0056 §9) with a reason, and undo it.

- An ended link answers at every address as one that doesn't exist. The row stays, with when and why, because it is what
  refuses its file another link: publishing, changing the lifetime and revoking all answer `drive.link_ended` (403) with
  the reason. So revocation deletes a link only while the operator hasn't ended it.
- The row also outlives its own expiry and the cleanup. Deleting the file expires it instead of removing it: a restored
  file is still refused, and undoing the end never brings its access back.
- The sharing control shows whoever may share the file one line with the reason, and nothing to press. An agent that asks
  for a link hears the same, also when its approval was already waiting. The recipient learns nothing.
- A copy of the file, or the same file uploaded again, is another file. That is what a workspace's hold is for. The link
  still goes with the account that made it: once that account is deleted for good, so is the end.

## Amendment, 2026-12-25: an address that serves nothing else

What people and agents publish should never answer from the address people sign in on: a harmful file
there costs the whole app its good name, and any site could embed its pictures. `DRIVE_PUBLIC_URL`
used to change only the address written in a link, while every link kept working on the app's.

- **Old links move.** With the setting on, a GET or HEAD of `/s/*` and `/api/public-drive/*` on any
  other name (the app's, a registered host's) answers a 307 to the same path and query on the content
  address, `no-store`. The target's origin is the setting's, never the request's.
- **The content address serves nothing else.** The first middleware of the app answers a plain 404 to
  every request there but public links, the app's built files (`/assets/*`, which hold no data),
  `/robots.txt` (disallow all), the report form and a first page that says what the address is.
  WebSocket upgrades are refused too. It holds whatever the web server in front sends, and a `Host`
  nobody can read counts as that address, never as the app. An address the app itself is opened at (`PUBLIC_URL`,
  `EXTRA_TRUSTED_ORIGINS`) is never closed this way: set there, `DRIVE_PUBLIC_URL` only names links.
- **Nothing answers at a name under it.** A wildcard DNS record would otherwise open the whole app there, sign-in
  included. The app's own addresses (`PUBLIC_URL`, `EXTRA_TRUSTED_ORIGINS`, `LANDING_URL`) stay open even when they are
  under it. A registered host is not one of those: one that stops opening is named in the log at start.
- **It depends on `Host`.** A proxy that sends its own `Host` hides which name the visitor asked for, and
  a link then redirects to itself. The redirect can't tell, so the log warns, at most once an hour, when a
  link comes with a `Host` that is neither the app's nor a registered one. A host registered earlier with the
  content address's name, or one under it, stops opening the app; a new one is refused.
- **Limits.** Every request to that address counts to 300 a minute per network, refused ones and the
  report form included. The built files have 300 of their own: a presentation's first visit loads some
  70, and people behind one network would use up each other's links.
- **A notice on top.** Every page of a link starts with "Made by a user or an agent. Not verified by
  agentes.chat.", with no way to close it. The server writes it into the page's HTML, in the
  browser's language. The product's logo is gone from the page, and its title is the file's alone. The
  page follows the system's light or dark theme through one inline script, allowed by its hash.
- **A person sees the page, a program the bytes.** `/s/<code>` and the direct file address no longer
  answer a picture, a video or a sound to a browser's own navigation: it gets the viewer, under the
  notice. An `<img>`, a connector or curl gets the bytes as before. `?download` always sends the file.
  Without `Sec-Fetch-*` headers a browser is known by `application/xhtml+xml` in `Accept`: programs that
  fetch a file often list `text/html` too.
- **Report.** With `CONTENT_REPORT_EMAIL` set and email on, the notice ends with Report: a form on the
  same address that takes one JSON POST from its own page, with no session, limited by network, link and
  workspace and in all. Past a link's limit the visitor is thanked and no email leaves: whoever reads them
  has 20 of that link already. A link that was revoked, ended by the operator or never was offers no Report. It becomes one
  email with the link, the choice, what was typed as inert text, and the ids of the workspace, the file
  and the person who shared it. The link's code reaches the form after a `#`, so no log keeps it.

Without `DRIVE_PUBLIC_URL` links stay on the app's address, with the notice, the pages and Report.
A direct file address given to a program still carries no warning, and neither does a download.
