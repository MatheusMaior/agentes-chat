# 0310. Holding a message, an album and the picture viewer on the phone

- Status: Proposed
- Date: 2026-12-15
- Builds on [0035](0035-mobile-app.md), [0199](0199-a-files-conversation.md) and [0208](0208-comments-on-pictures-videos-and-pdfs.md)

## Context

Holding a message behaved differently on each system. The iPhone showed its own context menu over a copy of the
bubble, which could not show large reactions or a second level of our own. Android opened a sheet from the foot of the
screen that hid the conversation. Neither let the finger slide onto a choice in the same gesture on both systems.

A tap on a message's mosaic of pictures opened a sheet that listed file names. The viewer showed the picture and a
close button: who sent it, its words and a way to answer were somewhere else.

## Decision

**Holding a message.** One overlay of the app's own on both systems, in place of the iPhone's menu and Android's sheet:

- A finger resting 380 ms lifts a picture of the message's row where it was, taken at that moment, over the
  conversation blurred and veiled in the theme's ground, without the empty gap above the row. In bubbles the face
  beside someone's message stays behind.
- The quick reactions sit in a capsule above it, as large as a finger, with "+" for the whole emoji picker. The
  actions sit in a card under it, drawn as each system draws its menus (glass, rows of 44 on iOS; Material 3's
  surface, rows of 48 on Android). The message moves only as far as both need to fit; a message taller than the room
  shows its start, and one taller than the screen lifts as a card with its first lines.
- The same finger may slide onto a reaction or a row and lift there to pick it, felt at each one. It picks only once
  it moved past a small dead zone, so the menu opening under a still finger picks nothing. A tap picks too.
- Up to six actions show, Reply first, in groups of three, five on a message with an album. A tall message gives rows
  to More, down to three, so the whole of it stays in sight. The rest go behind More, a second card over the menu, and
  More never holds a single action. A message with two or more pictures or videos adds See all and Save all.
- Back, a tap outside and the screen reader's escape close it, and the message lands back in its row. With a screen
  reader on, the row's own long-press action opens the same menu with nothing to drag.
- A move before the hold lets the list scroll and the swipe to answer start as before. The swipe waits for the hold to
  fail, so the two never both start. A picture inside a held row has no hold of its own.

**An album.** Four or more pictures and videos on a message open the album's own screen at the one tapped, every item
at its own shape one under the other. Two or three open the viewer straight away.

**The viewer.** Its bars are drawn as each system draws them. The top says who sent the pictures, when and which one of
how many. The bottom shows the message's words, the album's strip, the file's conversation and Reply, which quotes the
message in its conversation's composer. The ⋯ menu holds saving, copying, downloading, the Drive and sharing.

## Consequences

The hold is the same code on both systems and owns its look, its haptics and its accessibility. The lifted message is
a picture taken at the hold, so a reaction arriving meanwhile shows once the menu closes. Android blurs a picture of the
app taken at the hold, while iOS blurs the live screen. The `message-bubble` preview kept in the router's patch serves
no message now and goes with that patch's next change. The decisions are values in `features/chat/hold/logic.ts`,
held by `test/features/message-hold.test.ts`.
