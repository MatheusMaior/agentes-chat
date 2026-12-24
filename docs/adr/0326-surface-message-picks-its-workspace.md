# 0326. A message from an outside surface goes to the workspace it is about

- Status: Accepted
- Date: 2026-12-20
- Extends: ADR 0187 (outside chat surfaces, §10 several accounts on one sender), ADR 0322 (several surfaces, replies
  in the app), ADR 0013 and ADR 0028 (the judge: Jev first, the small model when it is off or fails)
- Code: engine `packages/engine/src/surfaces/place.ts` (`routeSurfacePost`, `PLACE_SURE`, `PLACE_MARGIN`,
  `PLACE_CANDIDATES`), called by `postFromSurface` in `inbound.ts`; `switchLinkWorkspace` in `links.ts` takes the
  surface; the turn's line in `context.ts` (`viaLine`, `surfacePlacesLine`); server `apps/server/src/surface/app.ts`
  (`POST /messages` answers `workspace`; `surface_calls.routed_by` and `switched`, migration 0494); tests
  `packages/engine/test/surfaces-place.test.ts`

## Context

A person who can talk to several workspaces on a surface, through one account in several workspaces or several
linked accounts, talks to one place at a time: the current one, which they change with `/workspaces` on a chat, or
with "Answering in" in the app. Most people never learn the command. They write about the other workspace from
where they are, and the assistant of the wrong workspace answers that it can't see it. On a public surface (ADR 0322)
there is no command at all.

## Decision

1. **Who is judged.** When a linked sender's message arrives (`postFromSurface`) and they can talk to two or more
   workspaces there (every workspace `/senders/{externalId}/workspaces` lists: across their linked accounts, a member
   in good standing whose assistant may talk to them), one judgment asks which workspace the message is about. Never
   for a nudge's button (its place is core's own row), and never with one place.
2. **What the judge reads.** The message (2,000 characters at most), the start of the post it replied to or quoted
   (1,000, ADR 0322), and for each place, the current one first and 8 at most: the workspace's name, the first 300
   characters of its context, its agents' names and roles (12, the assistant left out), its channels' names (15,
   public ones and those the account is in), and its people's first names (15). Names in the person's recent
   messages there are not read: a query per place per message for little more.
3. **The question.** One `choice` (`surface_place`): one option per place, plus `none` ("small talk, thanks, an
   acknowledgement, or a request any of them could take"), asked of the shared judge in the current workspace's name
   as a calibrated request: Jev alone answers. Usage is recorded like every judgment (kind `router`, billed to the
   installation's Jev key, `billed_to = platform`). The small model is never asked: it would read other workspaces'
   sketches, other accounts' among them, on the current workspace's own key, and it answers every choice with
   probability 1, so any guess would clear the bar. With Jev off, failing, or the workspace past its platform AI, the
   message stays in the current place, and a server without Jev never routes.
4. **The pick.** The chosen place when its probability is at least `PLACE_SURE` (0.6, the bar other acting judgments
   use) and `PLACE_MARGIN` (0.2) ahead of the next option; otherwise the current place. `none`, a judge that fails, is
   absent or takes longer than `PLACE_WAIT_MS` (2.5 s, the message waits on it), and a message with nothing to read
   (fewer than two words and no word of 8 letters or more in the sender's own text, @handles left out: "ok", "thanks",
   an emoji, a file or a sticker alone, a voice note before its words) stay too; the last ones are never sent to the
   judge. The post it replied to is read by the judge but never makes a message judgeable on its own. A resend of a
   message already posted, or of a voice note waiting for its words, is found where it went, before any judgment. The
   post's limits (per sender a minute and a day, the surface's cap) are taken before the judgment, so a message they
   refuse costs none.
5. **Sticky.** A pick other than the current place moves the sender there once the message is in, with the same
   switch `/workspaces` makes (`switchLinkWorkspace`, `chosenAt` set), so replies, deliveries, approvals and the next
   messages follow. A manual choice stays the current place until the judge is sure about another one: an unsure
   guess never undoes it.
6. **What is recorded.** The message's `meta.via` carries `routedBy` (`judge`: its pick, the current place or another;
   `current`: it stayed without one), `routedP` and `switched`. The bridge's `surface_calls` row carries `routed_by`
   and `switched`, and the link and workspace the call ended on; never content. The right hand of the new workspace
   reads on that message that it came there because it looked like it was about this workspace, and the places line
   tells it that writing plainly about another workspace may move the person, while only `/workspaces` is sure (no Jev,
   an unsure answer or a slow one leave them where they are).
7. **The answer.** `POST /messages` answers `workspace: { id, name, linkId, switched }` (`linkId`: the sender's link that is current after it). A chat's service may say "Now in
   Acme" in its own line; a public surface's service never names a workspace and ignores it.
8. **Settings.** Nothing new. `/workspaces` and "Answering in" stay the manual way.

## Consequences

- People with one workspace are unaffected and cost nothing: the candidates are counted before anything is asked.
- Privacy: the sketches go only to Jev, never to a workspace's own model, the surface, the service or a public reply. The judge
  only picks among places the person may already talk to; it never grants one.
- Cost: one small judgment per message of a person with two or more places, about 1,000 to 2,000 input tokens
  (under US$ 0.0001 on Jev). Skipped when it can't matter (one place, nothing to read, a resend, a post the limits refuse),
  so a flood costs no more judgments than it posts messages.
- A voice note without a caption stays in the current place: its words come later, from the transcription job. Routing
  it there, before the job posts, is a known gap for a later step.
- A wrong confident pick moves the person; the assistant there knows why and can say so, and `/workspaces` moves
  them back. The bar and margin are the knobs if live use shows too many moves.
