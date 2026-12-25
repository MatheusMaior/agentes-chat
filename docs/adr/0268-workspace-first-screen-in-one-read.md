# 0268. A workspace's first screen in one read, and a return that reads only what shows

- Status: Accepted
- Date: 2026-11-28
- Code: server `apps/server/src/routes/app/boot.ts` (`GET …/boot`, `BOOT_PARTS`), `http/compress.ts` (`compressJson`),
  `client-vitals.ts` (`startup`); engine `blocks.ts` (`messageCards`: files and approvals), `approvals.ts`
  (`listApprovals`'s `ids`); client `api/queries.ts` (`readBoot`, `useBoot`, `unlessBooting`, `seedBoot`,
  `catchUpWorkspace`, `keptLive`, `messagesQuery`, `conversationKept`, `seedCards`, `notifyOncePerFrame`), phone
  `providers/query.ts`; tests `apps/server/test/boot.test.ts`, `compress.test.ts`, `message-cards.test.ts`,
  `packages/client/test/boot.test.ts`, `freshness.test.ts`; read ahead: `packages/client/src/api/read-ahead.ts`,
  `readNews` in `api/queries.ts`, phone `app/(app)/_layout.tsx`, test `packages/client/test/read-ahead.test.ts`

## Context

The phone opened a workspace with one request per list its first screen shows (channels, DMs, agents, people,
roles, presence, work going on, approvals, the inbox's count, threads, computers, the sidebar view), each with its own
round trip, and every one of them again on mounting when the saved copy of the workspace (`snapshot.ts`) was older
than its 30 s. Back in front after more than 10 s, the socket's catch-up marked everything cached and read again all
that was mounted: a phone keeps every screen under the one on top and every tab it opened, so 20 to 40 requests at
each return. A conversation read again its whole latest page (100 messages with their meta) however little had
changed, then one request per picture's details and per approval card. And no JSON answer was compressed.

## Decision

1. **`GET /api/app/organizations/{orgId}/boot`** answers the first screen's lists in one round trip: each part (`?parts=`
   picks some) is read in-process through the route that answers it alone, so its body, its checks and its errors are
   that route's, and the session is read once and kept (`sessionOf`). A part that failed carries its status; the app
   reads it on its own. The routes stay: they refresh each list from then on.
2. **The apps seed the lists' own keys** from it (`seedBoot`, the same unwrapping as each list's read), started while
   the signed-in layout draws (`useBoot`), before the screens mount; while it is on its way a list kept from before
   doesn't read again on mounting (`refetchOnMount: unlessBooting`). An older server answers 404 and each list reads
   as before.
3. **A return reads what shows** (`catchUpWorkspace`): everything is marked (`refetchType: "none"`) and reads when it
   shows next; the shared lists come in one boot read, and `me`, the open conversations and the inbox and thread lists
   read now.
4. **A conversation kept current reads only what is new**: its page, read whole while a screen kept it open and
   marked by nothing since (`keptLive`), asks `after` its newest message less a minute and adds what comes; a saved copy,
   a conversation closed in between, a long time away or more than a page read whole. Edits and deletions reach a live
   list through its events; nothing records when a stored message last changed, so only a live list may skip them.
5. **A page brings what its rows wait for**: `include=cards` also carries the details of the files the messages attach
   (the newest 40, as `GET …/artifacts/{id}` gives each) and the approvals their cards ask for (as
   `GET …/approvals/{id}`), which the apps keep under those reads' keys.
6. **JSON answers of `/api/app` are gzipped** for a client that takes it, from 1 KiB (`compressJson`); streams, other
   types, `no-transform` and encoded answers pass as they are.
7. **Speed reports may carry an app's start, step by step** (`startup`, with its build), summed up per platform, build
   and cold or warm start and written to the log once a minute; the usage report and the operator's vitals don't change.

## Consequences

- A cold start with a saved copy asks for the lists once (one request) instead of a dozen; a return after a while
  asks for about six things instead of 20 to 40; a picture-heavy conversation asks for its page alone.
- A screen kept mounted under another and not refreshed by its own events shows what it had until it shows again;
  screens that must be current when they come back on top read on focus themselves.
- A message changed in a conversation no screen kept open is read with the whole page when it opens, as before.

## Addendum (2026-12-23): the phone reads what came before the tap

- The phone loaded five conversations once, as the workspace opened. Something said after that in any of them left its
  copy without the newest words, and a tap on its row slid in an empty page whose words came all at once, in the middle
  of the slide. A pointer rests on a row before it clicks, which is when the web reads; a finger doesn't.
- **The likeliest conversations stay ready** (`useReadAhead`): the twelve unread or latest ones. When a row names a
  message its copy lacks, that conversation is read in an idle moment, with no list under the finger and no screen
  sliding. Lines said in a row are one read, two reads go at once, and one conversation is read at most every eight
  seconds, however much is said in it.
- **It reads only what is new** (`readNews`), as an open conversation does on a return: the messages `after` its newest
  one less a minute, added to the page kept here. That page stays marked, because an edit or a reaction on a message it
  already had isn't among them: the opening shows it at once and reads it whole behind. A conversation with nothing kept,
  or with more news than a page holds, is read whole. A copy on the device comes first and costs no read.
- Its words are parsed ahead too, for the first five, so the tap finds them drawn.

## Amendment (2026-12-23): a list with nothing kept waits for the read too

On a first visit nothing is kept, so every list was asked for on its own while the boot read brought it. Such a list's
read now is its part of the boot read on its way (`bootFirst`), and it asks for itself only when that part, or the
whole read, failed, or when the read left over three seconds ago: a server that doesn't answer is asked again the moment
the person asks. A list that is read again because something changed asks at once, as before. The boot read leaves
after what the page opening in the same turn asks for, so a conversation's messages go first.
