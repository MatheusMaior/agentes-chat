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
app taken at the hold, while iOS blurs the live screen (both live since the second addendum of 2026-12-22). The `message-bubble` preview kept in the router's patch serves
no message now and goes with that patch's next change. The decisions are values in `features/chat/hold/logic.ts`,
held by `test/features/message-hold.test.ts`.

## Addendum (2026-12-16): the album holds its files alone, More is a solid card

- The album's screen lists its pictures and videos and nothing else: the message's words stay in the conversation and
  under a picture in the viewer. Its bar is the system's, with words alone for its title, what it holds ("9 photos",
  "9 photos, 2 videos"), known from the link as the screen opens; who sent them and when are on the viewer's bar. On
  iOS a soft edge of the app's own, the conversation's, runs under the clear bar down to where the first item rests.
- More's card is the frosted blur on iOS, not Liquid Glass: clear glass over the menu let the menu and the message read
  through it. It takes its own width, a gap in from the side the menu lines up with and its foot a gap above the
  menu's, and its rows scroll where the screen is too short. Under it the menu steps back: its rows fade and blur, its
  own glass kept whole. On iOS the menus widen as far as the screen allows, so a row never wraps under a large text
  size.

## Addendum (2026-12-16): Select text opens the message in a sheet of its own

- More › Select text opens the message alone in a sheet: who wrote it and when, over its words as a conversation draws
  them (bold, headings, lists, code, a quote in from the edge). Nothing is selected when it opens.
- The words are in the system's own text view (`UITextView`, Android's selectable `TextView`), through a module of the
  app's own (`modules/selectable-words`), so the system selects them as anywhere else: a hold on a word, the handles,
  the loupe. Its menu over the passage keeps Copy, Look Up, Translate and Share, with Quote right after Copy. React
  Native's text can't add to that menu, and its field showed the words as plain text, with a bar of our own over the
  composer covering what lay under it.
- Quote closes the sheet and puts the passage in the field as a quote once the sheet is gone. Where I can't write the
  sheet opens too, to copy, and its menu has no Quote.
- The words opening in place as a field of plain text, and the bar over the composer, go. A build made before the
  module shows the words as plain text to select, without Quote.
- What the view draws is worked out in `features/chat/select-words.ts`, held by `test/features/select-text.test.ts`.
  The web selects a message's words in place, as a browser does, so it has no twin of this.
- The sheet takes the height the words measure as it opens. On Android `@lodev09/react-native-true-sheet` 4.1.0 lost
  a content height that arrived while the sheet slid in, and opened short; a patch reads it again once presented, as
  4.2 does (`patches/@lodev09%2Freact-native-true-sheet@4.1.0.patch`). Drop it when the app moves to 4.2.

## Addendum (2026-12-22): a message answers the finger before it lifts

- For 380 ms nothing said the hold was on its way. From 120 ms the message gives way under the finger: its edges come in
  by ten points across its longer side (a short one goes to 95% at most), around the finger, so the words under it never
  slide. A tap and the start of a scroll are over before that, and a finger that moves or leaves lets it back at once.
- The lifted copy starts from there and grows to its size as it rises, one motion with its reactions and its menu.
- Words that stand on the page itself (ADR 0259) lift on a ground of their own, 12 past them above and under and 8 from
  the screen's sides, where the reactions and the menu start too: over the blurred conversation, words with nothing
  behind them read as part of it. The line that names who said them stays where it is and fades. My own bubble is its
  ground, and its menu lines up with it.
- The menu's views are read while the message gives way, the first time. Reduce Motion lifts it as before.
- The reactions come into their capsule one after the other, 18 ms apart, from the side the message stands on, each a
  little past its size and back.
- A reaction picked leaves the capsule itself and flies to its pill under the message in 440 ms, as the menu closes: up
  off the capsule, then down onto the pill, whose own emoji waits for it (someone's pill that already stood there keeps
  its own). It lands with a few pixels in the agents' tones. The pill is looked for a few times on the way, as the list
  makes room for it. A reaction taken back, one picked in the whole grid and Reduce Motion fly nothing.

## Addendum (2026-12-22): Android blurs the screens themselves

- The picture of the app Android blurred was drawn on its main thread, right as the menu came in: the menu stopped
  halfway on a slow phone. Drawn by software it also showed the screen under the conversation in the status bar's
  strip, and the header's title lower than it stands.
- From Android 12 on the system blurs the app's screens as they are drawn, on its own thread, more as the menu comes in
  (`HoldBehind`, React Native's `filter`). Nothing is asked of them while no message is held.
- An older Android has no such blur: there the veil alone stands between the menu and the conversation, deeper.

## Addendum (2026-12-24): a control's own hold keeps the finger

- A request that asks for a hold ("Hold to approve", 700 ms) sits inside a message whose own hold takes 380 ms: the
  menu opened halfway through and the approval was lost. While a finger is on such a control the message's hold is off
  (`holdFree`, `ui/HoldButton.tsx`), turned off on the UI thread where the finger lands, so a busy app doesn't let the
  message win either. The message gives no sign of its own hold meanwhile.
- Android ends a gesture turned off with the finger down. On an iPhone `react-native-gesture-handler` 3.3.0's pan that
  waits for a long press went on waiting and said it was active all the same, so the message sank and its menu opened
  over the hold. A patch ends it there (`patches/react-native-gesture-handler@3.3.0.patch`). Drop it when the library's
  own does.
- The same pan went on waiting after a quick tap too, until UIKit got to reset it. A tap that asks for a system alert
  ("Decline") keeps the phone busy for longer than the 380 ms, and the message's menu opened under the question. The
  patch has the wait's end check that a finger is still there.
- A plain button of a request held for longer than a tap still opens the message's menu.
- The hold runs on the UI thread from its own gesture, so a phone busy with the conversation fills on time. A frame
  counts for 100 ms at most: a phone that stood still under the finger confirms nothing the person didn't see go by.
  Full, it stays full until the card shows the answer.
- The finger may roll 24 points while it holds. After 300 ms on the button it is the button's alone: the message's own
  swipes start at 12 points, took a thumb that rolled and the approval was lost. A finger that leaves before that swipes
  and scrolls as from anywhere else.
- A finger that lands on a list going by only stops it: what came under it is neither held to approve nor lifted with
  its menu (`ui/list-glide.ts`). Just let go, the list counts as going by until it was seen in two places. Slower than
  60 points a second, about to stop, it answers as at rest: by then the finger lands on what the person went for.
- A decided request's button goes away under the finger. React Native 0.88.0 never told its own touch system of the end
  of such a touch, so the next tap, wherever it fell, was lost with it. 0.88.2 tells it: that change alone is brought in
  (`patches/react-native@0.88.0.patch`). Drop it when the app moves to 0.88.2.

## Addendum (2026-12-24): the lifted copy's words stand where the message's do

- On Android `@shopify/react-native-skia` 2.14.0 drew each view of the message moved by the view's own padding besides
  its place. In the lifted copy the words of "Hold to approve", which carry a padding, stood 4 points lower than in the
  message they came from. A patch draws every view where it stands
  (`patches/@shopify%2Freact-native-skia@2.14.0.patch`). Drop it when the library does.
