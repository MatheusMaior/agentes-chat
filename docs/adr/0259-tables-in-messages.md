# 0259. Tables in messages fit before they scroll, in the code card's frame; message text with a rhythm

- Status: Accepted
- Date: 2026-11-27
- Code: `packages/client/src/lib/table.ts` (`tableColumnKinds`, `tableCellRead`, `linkSite`, `tableTsv`, `TABLE_PREVIEW_ROWS`, `tablePreviewed`), web `apps/web/src/components/TableCard.tsx`, `apps/web/src/lib/markdown.tsx`, `apps/web/src/layout.css` (`.table-card`, `.table-viewer`, `.md--message`), phone `apps/mobile/src/features/chat/MessageSpans.tsx` (`Table`), `TableCard.tsx` (`TableCard`, `TableScreen`, route `/table`), `logic.ts` (`fitTableColumns`, `blockGap`, `TEXT_RHYTHM`), `MessageText.tsx`, `MessageRow.tsx` (`wideBubble`)

## Context

Agents answer with Markdown tables more and more: suppliers, prices, people, results. On a phone a table took its message's width and each column grew up to 280 points, so a table of three columns showed two and cut the third in the middle of a word, with nothing saying it scrolled. The web fitted a little better but showed a bare address in full, ran its header on a band, faded the whole edge (a standing column could not exist) and had no way to read a long table whole or take it to a spreadsheet. Code already had a card with Copy and Full screen; tables had none.

A message's text had one gap for everything on the phone (8 points between a paragraph, a list item and a heading alike), a heading at the text's size, a heavy bold and code with no plate; on the web a quote still had a bar on its left edge.

## Decision

1. **The code card's frame.** A Markdown table in a message or a document is a card like the code card: the same corners, hairline and 38-point head, which reads "Table · N rows" with Copy and Full screen. Its header has no band: faint words over a hairline. Rows are split by hairlines, numbers stay on the right in tabular figures.
2. **Columns by what they hold** (`tableColumnKinds`, shared). The first column of counts ("#", 1, 2, 3…) is an `index`: narrow and faint. A column whose cells are mostly a single link is a `link`: each cell shows its site's icon and name (`linkSite`: no scheme, `www.` or path), or the link's own words, on one line cut at its end, and opens the full address. Numbers with a short unit are `number`, cells of up to 18 letters `short`; neither wraps. Anything longer is `text`, which wraps at its words. A message's or a file's link, and a known service's address, keep their pill.
3. **Fit before scroll.** Each column starts at its widest cell. With room to spare the text columns take it, so rows run the card's width. Too wide, the text columns give way first (down to 120 points on the phone, 160 px on the web), then the links (down to 112 points); counts, numbers and short words never do. Only a table that still can't fit scrolls sideways (on the phone `fitTableColumns`; on the web the browser's table layout with those minimums).
4. **Scrolling sideways.** The first column stands still (the one after a count too), with a hairline at its edge once the rest has moved under it. A scroll comes to rest where a column starts, after the standing ones. The side that hides columns fades into the card's color. On the phone all of it follows the scroll on the UI thread.
5. **Long tables.** In a message, a table with more than ten rows shows eight and ends with "See all N rows", as long code ends with "See all N lines". That and Full screen open the whole table: on the web a dialog that grows from the card, on the phone a pushed screen with the system's back (`/table`) that turns with the phone (the app stands upright everywhere else, ADR 0212). Both keep the header and the standing column still. Documents show every row.
6. **Copy** takes the table as a spreadsheet takes it from the clipboard (`tableTsv`): cells split by tabs, rows by line breaks, so each value lands in its own cell; an address alone in a cell is copied whole.
7. **Room on the phone.** In the bubbles look, someone else's bubble that holds a table or code reaches the screen's margin (16 points), as the web's bubble takes its full width.
8. **A message's text** (the web's `.md--message`, the phone's `MessageText`): 12 between blocks, a list's items 6 apart and 8 under the sentence that opens them, a heading a step over the words with 20 above and 4 below. Numbered lists draw their numbers faint and tabular, right aligned before the words; the phone takes the web's small square marker. A quote is a plate with no bar. On the phone bold is 600 and inline code sits on the plate; on the web a link in a sentence keeps the sentence's weight.

## Consequences

- A three-column table reads whole on a phone; a wide one keeps its first column in view, and any table goes to a spreadsheet in one tap.
- Kinds are read from the cells, so a column of short names written as text stays on one line even when a longer header wraps above it; a column of mixed long and short text wraps as text.
- The chart's table view keeps its own box (`TableBox` on the web) but, on the phone, shares the fitted columns and the standing column of `Table`.

## Amendment (2026-12-10): reading in a bubble

A long reply in someone else's bubble read badly on a phone. Measured on a 430 pt wide phone: the bubble stopped 60 pt
from the right edge, so the words had a column of 322 pt (about 40 letters a line), 32 pt from the left edge and 76 pt
from the right. A table inside it sat on a second gray (the sunken plate) and its links on a third. The line height
(17 on 24) was fine.

- Someone else's bubbles stop 40 pt from the right edge on the phone (`BUBBLES_END`), and a table or code widens its
  bubble only to that line. Never to the screen's edge: a bubble there read as a page, not a message.
- A bubble's face: its own color a step lighter at the top left and a step darker at the bottom right (135°), never as
  far as white. On the phone `bubbleFace` in `apps/mobile/src/features/chat/logic.ts`; on the web the same mix in
  `apps/web/src/chat/looks.css` (`--face-up`, `--face-down`). A solid bubble and the dark page move less, so the words
  keep their contrast; a mention's amber stays flat. The cards that are parts of a bubble take the same face. The
  phone's gray goes from #efefee to #f1f1f0, so its face runs #f6f6f5 to #ebebea.
- In a conversation of bubbles a table or code card on the phone is a sheet in the page's color with a hairline
  (`useWordsCard`), as the web's already was; an address's pill has no plate there (on the web too), but on a solid
  bubble of mine on the phone, whose dark words a pill keeps on its plate.

## Amendment (2026-12-13) on grouped messages

A group needs to identify each speaker while leaving enough width for a reply. Web and phone now use the
same grouped bubbles by default in channels and direct messages. A saved choice of layout or tone still wins
independently for each kind of conversation. Existing memberships need no update.

- In a group, the speaker's name lines up with the first bubble's text. The avatar sits beside the bottom of
  the last bubble, above any reactions. The rows keep the same left edge as the turn grows. Long names truncate
  on one line and keep their full accessible label. In direct messages the sides identify the speakers.
  A swipe on the phone or focus or hover on the web reveals each message's time.
- Only the latest outgoing text bubble keeps its delivery or read check visible. A reply leaves it in place.
  Sending another message retires it. The check sits inside the rounded corner, with extra padding on that side
  only when the check is present. On the web, hovering or focusing an older message reveals its receipt without
  moving its text. A tap or click opens the receipt details.
- Flat fills replace the gradient described above. My words use the theme’s action colors by default. The light
  and strong tones are still available. A table or code block keeps its own reading surface.
- Consecutive bubbles stand 4 points apart. Only adjoining corners on the speaker’s side tighten from 18 to 6.
  A new turn has 16 points of space. A divider starts a new turn, and a reaction or attachment interrupts the
  join without repeating the speaker.
- A standalone event is centered as a unit. Wrapped lines start under the first word. Its mark and time remain
  on the first line. A join that names the inviter uses one sentence, such as “Lia added Ada to the channel”.

## Addendum (2026-12-14): one material for a turn's bubbles and cards

A turn mixed three materials: someone else's bubble, gray with no line; a card in a message (a request, a file, a
block, a poll, a hand-off), white with a hairline; and what the card held (an option, a file's tile, a block's parts),
a third gray. Beside iMessage and WhatsApp the turn read as broken. On the web and the phone, in every look:

- A card in a message takes someone else's bubble's gray, with no line (web `--msg-card-face` from `--msg-bubble`,
  `--msg-card-edge: none`; phone `cardMaterial` in `features/chat/logic.ts`, through `useMessageCardFrame`). Away from
  a message a card stays raised.
- What a card holds stands on wells of the page's color, 10 round, 8 from the card's edge: inside `.ac-msgcard` the
  web's `--sunken`, `--raised` and `--msg-well` are the page's color, and the phone's frame gives its `well`.
- Where rows show a hover plate (Confortável, Esquerda, Compacto) the card is a tint over its row, so the plate
  darkens it too. Over a conversation's background it is lifted as the bubbles are.

Code: `packages/ui/src/styles/tokens.css` (`--msg-bubble`), `components.css` (`.ac-msgcard`), the token generator in
`packages/tokens`; phone `features/chat/look.ts` (`useMessageCardFrame`), `logic.ts` (`cardMaterial`),
`shared/parts.tsx`, `blocks/SpecBlock.tsx`, `blocks/PollCard.tsx`, `files/MessageFiles.tsx`; tests
`apps/mobile/test/features/card-material.test.ts`, `chat-bubble-cards.test.ts`.

## Addendum (2026-12-14) on albums and captions

In a bubble the photo comes first and its caption sits below it on the same side, with a short join between the two.
A lone picture fits in the same height as a four-tile album at the available width. Photos taller than 3:4 use
a centered portrait crop in the conversation, including during upload. The viewer opens the complete image.
A quote, another kind of attachment or a separate voice message keeps the ordinary reading order. A voice message
keeps its transcript under the player. On the phone an uploaded document in a bubble shows its name, type and size
in one row. The person can open the file for the full preview.

Two or more photos or videos in one message share a frame. A pair splits it down the middle. In a group of three
the first takes the left column. Four fill two rows. The other files keep up to two rows below the frame. The layout
uses the attachment references, so the phone can draw the same slots while uploading and once the message arrives.
A video has a still, a play mark and its duration when known. A single video keeps the inline player.

A tap opens the chosen photo or video. Paging visits just the media in send order. When the message has more media
than fit, the last tile shows how many more there are. That count and the extra files button open one list of all
available attachments in send order, including documents between photos. On the phone the list is a sheet. On the
web it is a dialog. Choosing a photo or video there starts the same viewer at that item. The conversation loads only
the visible previews and the list bounds its thumbnail requests.

The shared split lives in `packages/client/src/lib/artifacts.ts` (`messageAlbum`). The phone lays out the cells in
`features/files/mosaic.ts`. On the web `MessageFileCards` and `ImageSet` share the viewer order.

## Addendum (2026-12-15) on requests and background work

A request or a background job can be the speaker's entire message, or follow a sentence in the same message.
In Bubbles the web and phone count each of those parts when joining the turn. The middle card of a three-part
reply has both corners on the speaker's side tightened. A card that ends the turn keeps its bottom corner round.
The same four-point gap separates the parts in either case.

The first bubble carries the name and the last carries the avatar, above any reactions or thread link.
Each decision remains a separate action. Its outcome keeps the same place. The time of each message is still
available on a pull or on hover or focus. A job shows its title, status and optional update. Stop stays at the
trailing edge of the first line, even if the update wraps.
