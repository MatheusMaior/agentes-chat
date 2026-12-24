# 0324. Widget looks, the custom kind and per-widget display preferences

- Status: Proposed
- Date: 2026-12-15
- Amends: ADR 0135 (dashboards and widgets) and ADR 0307 (widgets on the phone's Home Screen)

## Context

Every widget is drawn the same way: the twelve kinds of ADR 0135 in the app's own card. People ask for widgets that
feel like theirs, and for things none of the twelve shows: the minutes left before the next meeting, a counter the
team presses, the days without an incident in large type with a button that resets them, who picks lunch today.
Some fit a kind but want another face; some fit none.

Some readers use colours to find a widget quickly. Others find twenty different colours on a shared dashboard
hard to scan. People who share a dashboard can have different preferences.

## Decision

1. **Two looks.** A widget is drawn in the standard look, today's card, unless it has a look (`look`): a ground, a
   voice, a texture and an optional reading layout. Ten grounds (`paper`, `graphite`, `night`, `sea`, `leaf`, `lime`, `sun`, `clay`, `plum`,
   `sand`), each with a light and a dark version for the reader's theme; four voices for its large numbers and words
   (`sans`, the app's own font; `display`; `mono`; `dots`); two textures (`plain` and `dots`, the kit's 2 px dither
   thinning from a corner). Data names only these words. The palettes are the apps', in one table every surface
   reads (`@agenteschat/ui/widgets/look`), so a ground stays legible in both themes and an agent can't pick an
   unreadable pair of colours. On the web and phone the countdown has three labelled columns. They show days,
   hours and minutes until the final day, then hours, minutes and seconds. The clock redraws when a displayed
   unit changes. Its separators stay still.
2. **Who chooses it.** Board editors can open Edit widget from the card menu or the widget detail. On the web,
   Edit sits beside the title. The menu holds the board's Organize shortcut and the other actions, leaving the
   message composer and history clear. The editor previews the title, footprint and look on the board and in the
   open widget. Save sends the changed fields, including the schedule, in one update. Cancel discards the draft.
   The editor keeps a person's choice of look, including a return to Standard (`dashboard_widgets.look_set_by_user`).
   Changing another field leaves the agent's choices alone.
   The agent can supply `look` on `create_widget` and on `edit_widget` when asked (`look: null` brings the standard look back), and on `update_widget` only on a first
   build or a change request, as with the title (ADR 0135 §17). The twelve kinds keep the standard look until
   someone asks for another. A custom widget (point 4) is made by its agent, look included.
3. **Per-widget display.** Each widget starts in Neutral on the dashboard. Anyone who can see a widget can
   switch that one card to Colorful, leaving its neighbors alone. The card menu and the open widget change
   the personal setting immediately. The editor previews a draft. Save applies it after any shared changes
   have succeeded, and Cancel discards it. A local change alone sends no shared update.
   Each browser or app remembers the colored widget IDs per account, workspace and server. Home and the
   dashboard use the same widget ID. This never changes the widget's saved look or what other people see.

   In Neutral, widgets keep their usual surface, type and ink. The fixed Home tiles and the
   strip on Chats always use this style. Charts carry a touch of the chosen colour. In Neutral, hovering,
   focusing with the keyboard, pressing and selecting tint
   a corner in 2 px cells on a 4 × 4 Bayer order. Eight steps take 240 ms and reverse on leaving. Reduced motion
   applies the change at once. The title is the keyboard target. Clicking a reading opens it too, leaving text
   selection, charts and each control to handle their own gestures.

   Colorful applies the saved ground, voice and texture. Standard widgets borrow a palette by kind just for
   this view. The palette stays with the kind through reordering. Compact scoreboards use the space below
   the speaker. Pairs with long values or units use plain figures so one column can borrow space from the other.
   A large agent portrait stays in the standalone view.

   A widget opened on its own, in a reply or on a phone's Home Screen shows the full palette. The agent appears
   beside its note, which becomes a speech bubble where there is room. A single number or countdown without a
   chart offers three layouts, saved as `look.layout`. Agent (`agent`, the default for a look) pairs a large
   portrait with the agent's actual note. A longer note moves beside the portrait to leave the full row above
   it for the reading. Scoreboard (`score`) uses split-flap plates. A short whole number gets one square per
   digit. A formatted amount keeps its sign, grouping and unit together. Simple (`simple`) keeps plain type.
   A `stats` pair without trends offers Scoreboard and Simple. Each label stays with its value. Charts and longer
   compositions keep the width for the data. Changing colour preserves the layout, type and texture. Choosing
   a layout on the standard card starts with Paper. If the data changes shape, the saved preference stays
   available for the next compatible reading.

   On the board the face stays beside the title, with a speech bubble below it when the agent has something to
   say. This spot stays the same during refreshes, failures, hover and keyboard focus. A standalone reading
   sits between the note and any controls. Where space permits, the note can take two lines. A pair of numbers
   shares one type size, with the labels below. A narrow tile puts at most two numbers in each row.
   Existing widgets get this arrangement in place. Their new optional `look` starts empty (Standard), keeping
   the same identity, data, history, board position, size, schedule and alerts.
4. **The custom kind.** A thirteenth kind, `custom`, for what the twelve don't show. Its spec is parts drawn top to
   bottom, at most two buttons at its foot, and `data`: named values the parts read and the buttons change. The
   parts are a number (with a prefix and a unit), a word, a caption (whose `{key}` reads a value), a countdown to a
   time, a progress bar, bars, a line, dots (a row or a grid of cells), a list, a checklist, people, stars and a
   striped tape along the foot. `validateWidgetSpec` checks it as it checks the other kinds: each part's fields,
   at most 8 parts, 2 buttons, 16 values, text clipped at a word's end, every key a part or a button names present
   in `data`. A person asks for it as a format ("Custom"), or an agent picks it for an ask none of the twelve fits.
5. **Buttons.** A button opens an `https` address (in a new tab, or the phone's in-app browser), goes to a place in
   the app (an agent's conversation, a channel, a board, the task manager, the inbox), asks an agent (its
   conversation opens with the words ready to send, so the person sends them and nothing is said in their name,
   ADR 0250), or changes the widget's own data: sets values, adds to a number, or picks one value of a list at
   random. A checklist's items tick. A change is the server's (`POST …/widgets/{id}/press`), in one transaction
   under the widget's lock, for whoever sees the board, like answering a poll: it changes only that widget's data,
   by the rule its spec states, and it is kept in the widget's history with who pressed. A refresh reads the data
   as people left it, and a value its agent leaves out of `update_widget` keeps what people made of it.
6. **The agent's tools.** `look` on `create_widget` and `edit_widget`, the custom kind's shape in the refresh
   run's manual (`WIDGET_KIND_MANUAL`), and `read_widget` says the look. A widget an agent makes in a conversation
   shows in its reply (`meta.widgets`), drawn with its look, for whoever sees its board; opening it opens the widget.
7. **The phone's Home Screen.** The compact view of ADR 0307 §3 carries the look's ground, voice and texture. iOS and
   Android draw the ground's colours for the system's theme, the texture, and the voice in the system's nearest
   design (rounded, monospaced). A custom widget shows its first number, word or countdown. When space permits,
   the card includes its caption or the agent's note. For the agent layout the app draws a transparent PNG of
   the agent from its appearance. A background refresh can reuse the portrait without loading the directory.
   A narrow placement keeps the smaller face beside the note. Both sides of a scoreboard use one type size,
   set by the longer formatted reading. Android measures the labels at the launcher's text size before
   drawing the plates. Large system type or small placements can fall back to text. The system clock runs
   while the hours fit in two digits, starting at 99:59:59. For longer intervals iOS shows the remaining
   time and Android shows the target date and time.
   Its buttons open the widget in the app (an `open` button opens its address). The session stays out of the
   widget store (ADR 0307 §3).

## Consequences

- Migration: `dashboard_widgets.look` (jsonb, null for the standard look) and `look_set_by_user`.
- One more kind everywhere a kind is switched on: the spec, the refresh run's manual, the apps' renderers, the
  history's headline, the Home Screen's summary.
- A press is a write by anyone who sees a board: it is bounded to the widget's own data and its spec's rules, never
  a tool, a run or a message.
- The board keeps the same layout during hover and while the panel is open. The portrait and scoreboard need
  no network, animation timer or interaction with an agent.

## Alternatives considered

- **Free colours, or a theme per board.** Hex colours from an agent fail contrast in one of the two themes; a board
  theme makes every widget the same again.
- **HTML widgets, like live blocks (ADR 0113).** A Home Screen can't run a page, a board of running pages is heavy,
  and a page can't be checked the way a spec is.
- **A press as the person's message to the agent.** Slow (a run per press), costly, and it would put words in their
  name.
