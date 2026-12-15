# 0307. Dashboard widgets on the phone's Home Screen

- Status: Proposed
- Date: 2026-12-14
- Extends: ADR 0135 (dashboards and widgets), ADR 0210 (the iOS widget extension)

## Context

The widgets on My Home and on shared dashboards already have data, access rules and a refresh schedule. Seeing one
today means opening the app. A phone can display several widgets from the same app, even when the app is closed.
Someone else looking at the phone can see those too.

## Decision

1. A person chooses a widget from its detail screen, including on a board they can only read. The choice belongs to
   this phone, server, account and workspace. It neither changes the board nor starts an agent run. The same screen
   lets the person stop sharing the data with the Home Screen. The system controls placement and removal.
2. On iOS, reuse the WidgetKit extension and app group that ship the Live Activity. The person adds agentes.chat
   through the widget gallery. On iOS 17 and up, Edit Widget lets them choose a different card for each instance.
   On iOS 16 the static widget follows the most recent choice. On Android, ask the launcher to pin the chosen card
   and also support adding and configuring one from the widget picker.
3. The app gives the system only a compact, localized view of the chosen cards. Each has an opaque local identifier.
   A tap takes the person back to the widget in the app. The session, prompts, history and the rest of the dashboard
   stay out of the widget store. The native views work without a running JavaScript process.
4. Read through the signed-in app. Refresh the display when the app returns and as the data changes. With at least
   one choice in this workspace, register one Expo background task for the phone. Ask for at least 30 minutes between
   runs. On each wake, check the session and membership before reading only the widgets already on display. Discard
   results if a newer reading, a withdrawal or a workspace change came first. Show the time of the data on the card.
5. On a change of server, account or workspace, withdraw the previous cards. Signing out, losing access, deleting
   the widget or withdrawing a choice clears its data. A configured widget whose choice is gone must never silently
   show another card.

## Consequences

Both platforms need a native build. The system decides when to wake the app and when to redraw the widget.
If background work is unavailable or the phone is offline, a card can show the last data it received until the
app next checks access. No extra credentials, server endpoints, agent budget or push registrations are needed.
