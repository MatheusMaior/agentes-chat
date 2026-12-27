# 0260. The sidebar: a tool column, the familiar list, each person's own sections

- Status: Accepted
- Date: 2026-11-27
- Amends: ADR 0240 §6 to §9 (sectors leave the sidebar; a channel's sector stays, on Equipe › Setores and in the
  sector pickers), ADR 0080 §1 and §6 (channel sections come back, each person's own), ADR 0083 §5 and §7 and their
  amendments (no Agentes part: agents sit in Mensagens diretas; "Fixar no topo" becomes Favoritos), ADR 0218 (the
  inbox's tool leaves the sidebar: what waits for the person is in Não lidas)
- Code: engine `packages/engine/src/sidebar-items.ts` (`SidebarView.favorites`, `.sections`, `.dms`,
  `sidebarViewOf`, `setMySidebarView`); db migration `0366_sidebar_sections`; server `routes/app/management.ts`
  (`SidebarView`); client `lib/sidebar-view.ts` (`favoritesOf`, `toggleFavorite`, `placeInSection`, `addSection`,
  `renameSection`, `removeSection`, `moveSectionBy`, `moveChannelBy`), `lib/recent.ts` (`dmList`); web `Sidebar.tsx`
  (the column, `useChannelSections`, `SidebarChannels`, `SectionNameField`, `InviteRow`), `hooks/useSidebarPins.ts`
  (`useSidebarFavorites`), `pages/UnreadsPage.tsx`, `routes/org.$orgId.unreads.tsx`, `layout.css`; ui `title-tips.ts`
  (`data-tip-side="right"`); phone `features/chats/pins.ts`, `logic.ts` (`pinnedRows`, `sectorSections`),
  `ChatsScreen.tsx`, `PinnedStrip.tsx`, `features/channel-sectors/PickSectorScreen.tsx` (Seção), `menus.tsx`

## Context

The sidebar had grown to seven tool rows on top, a part per sector holding its agents and its channels (ADR 0240),
an Agentes part, pins inside each part, and Mensagens diretas for people only. Channels started about 370px down. The
team asked for the layout people already know from team chat apps: the tools out of the list, then Não lidas, Threads,
Favoritos, Canais and Mensagens diretas, people and agents together, with channel groups only for someone who wants
them. Sectors grouped agents and channels for the whole workspace, so one person's arrangement reshuffled everyone's
list.

## Decision

1. **A tool column.** A team workspace's sidebar (web and the desktop app) is a 64px column at its left edge and the
   list beside it. The column has Ir para… (⌘K) on top, a line, Início, the tools the person keeps in sight
   (Personalizar's places, ADR 0159), Mais, and at its foot Agora and the collapse. Each tool is a 40px tile, icon
   only, its name in a tip on its right on hover and keyboard focus; the column is a vertical `toolbar` (arrow keys
   move between tiles). A tile's mark is a dot: ink for something unread, red for something for the person (a
   mention, something waiting). Collapsing hides the list and keeps the column; a tablet shows the column and its
   toggle opens the list over the page; a phone's drawer holds both. A personal workspace (ADR 0159) keeps its own
   layout.
2. **The usual order.** The list holds the workspace's header, then Não lidas, Threads, Favoritos, Canais and Mensagens
   diretas. The inbox's tool leaves the column (Não lidas holds what waits for the person, §6) and Threads moves into
   the list. No Agentes part and no sectors: sectors keep their agents, channels, colors, lead and backup on Equipe ›
   Setores and in the sector pickers, and show nowhere in the list. No colored marks in the list.
3. **Favoritos.** People, agents and channels, each by name on one line, in the person's order. A row's menu adds
   or removes it ("Adicionar aos favoritos"); a favorite leaves the part it would sit in otherwise. Alt+Shift+↑/↓ or
   dragging reorder them. At most 50. Stored as `view.favorites` (`agent:<id>`, `channel:<id>`, `person:<user id>`);
   never saved, it starts from the pins of before (the agents, the people, then the channels, in their order), else
   from the person's own agents (day one, as ADR 0083's pins did).
4. **Canais and each person's own sections.** Canais is one list, in the workspace's channel order (ADR 0080 §3),
   then the person's sections. Sections are each person's own (`view.sections`), none by default. A channel dragged
   onto a channel in none makes a section of both, its name field open and selected; dragged onto a section's header
   or onto a channel in a section it moves there; dragged onto Canais' header it goes back. The keyboard's way is the
   row's menu ("Mover para a seção": each section, Nova seção, Tirar da seção) and Alt+Shift+↑/↓, which moves a
   channel inside its section and a section among the others. A section opens and closes (closed, it keeps its
   unread channels and the open one in sight); its menu renames it, moves it and deletes it (its channels go back to
   Canais). A section with no channel left goes away. Migration 0366 starts everyone in a workspace whose sectors hold
   channels with one section per such sector, its name and order, holding the channels the person sees.
5. **Mensagens diretas.** People and agents together, one line each with the same 24px face and a quiet "IA" tag on
   agents: everyone in the workspace (a new member shows at once, an invitation not accepted yet as the invited
   address with "Convite enviado"), and every agent that talks to the person (who manages agents may list the rest,
   as before). The right hand first, then by the DM's latest message, then by name. Its menu shows everyone or only
   the conversations had (`view.dms`, default everyone). Convidar pessoas and Novo agente close the part, for who may.
6. **Não lidas** (`/org/$orgId/unreads`) is one place for everything waiting for the person: the inbox's items that
   wait for them or arrived unread today (approvals, questions, mentions, notices; each opens where the inbox opens
   it), then every channel and DM with unread messages, mentions and DMs first, each with its unread messages, an
   Abrir and a Marcar como lida, and Marcar tudo como lido. The inbox page stays (links, pushes, "Ver tudo").
7. **The usual marks.** An unread channel is bold with no count; a red count only for what is for the person: mentions
   of them, a DM's messages and, since 2026-12, replies in threads they follow (`mentionCount`). Web and phone alike. A muted
   channel rests dim. An agent at work shows it in its face alone (it moves, in its aura: ADR 0084 §25): no light behind its row,
   which read as the row chosen.
8. **The phone.** Conversas' strip of pins becomes Favoritos, reading and changing the same `view.favorites` in its
   order; its grouped view (Seções) lists the person's own sections, then the channels in none, then the DMs, with no
   sector's mark. A conversation's long press and swipe add it to Favoritos or take it off, and a channel's long press
   and ⋯ sheet open Seção, a pushed screen: Sem seção and the person's sections, Nova seção (named in a sheet) and its
   place in its section. The native patterns stay.

## Consequences

- Who manages channels no longer arranges the workspace's list for everyone: each person groups their own. The
  workspace's channel order (`channels.position`, `PUT …/place`) still orders Canais for everyone.
- `pins` stays in the view, read only to start Favoritos, so an app built before this keeps working; a view sent
  without `favorites`, `sections` or `dms` keeps the stored ones (`setMySidebarView`).
- Strings removed with ADR 0240 for channel sections come back, with Não lidas, Favoritos, Nova seção, IA, Convidar
  pessoas and Convite enviado, in the 14 languages.

## Addendum (2026-11-28): the list reads like the phone's home, the inbox heads it, a width of one's own

The list's first rows were Não lidas and Threads, and each agent carried the same "IA" tag, which said nothing about it.
Now:

1. **The inbox heads the list.** Não lidas and Threads leave the list: the inbox (`/notifications`) is its first row,
   with the count of what waits for the person, and leaves the column; Threads goes to the column like the other tools
   (Personalizar places it, never the inbox). The Não lidas page stays, reached from Mensagens diretas' ⋯ (and
   Agentes' ⋯, apart), the command menu and its address; a personal workspace, whose headers have no ⋯, has it in
   Mensagens diretas' right click and the sidebar's own.
2. **Two ways to list people and agents**, the person's choice on every device (`chatPrefs.listStyle`, the chat
   settings' "Lista de conversas"), in a team's list and a personal one alike:
   - `detailed`, the default, as the phone's home: a 40px face; on top the name, a tag and the time of the last message
     (`listTime`: the clock today, Ontem, the weekday this week, then the date); under them the last message ("Você:"
     before the person's own, from the DM's `lastMessage.mine`), or what an agent is on, why it is out or what it waits
     for; then the row's marks and the count beside them.
   - `compact`: one line, a 24px face, the tag at the row's end before the marks and the count.
3. **An agent's tag is its role** (its own words, "Dev", "Atendimento"), "IA" only for one with none; the right hand
   keeps its label. A long role gives way to the name and ends in "…".
4. **A row's marks sit beside the count, never under it:** a lock when only some may talk to the agent, a globe when
   everyone may, the pin, the right hand's "Novo". On hover the row's buttons stand over its end, hidden meanwhile, so
   nothing slides.
5. **A width of one's own:** a handle on the sidebar's right edge (`SidebarGrip`, the docked conversation's way, ADR
   0199) drags it from 272px to 480px in a team (232px to 440px in a personal workspace), the arrows a step, a double
   click back to the default; kept per person and workspace in the browser (`--sidebar-w`). Not on the rail, the
   tablet's floating sidebar or the phone's drawer.
6. **Shrunk, a team's column keeps the conversations:** under the tools, Favoritos, the channels by their initials and
   Mensagens diretas as the rail's faces, the counts on them, as a personal workspace's rail already did.

Code: engine `chat-prefs.ts` (`CHAT_LIST_STYLES`), `dms.ts` (`lastMessage.mine`); server `routes/app/schemas.ts`,
`routes/app/dms.ts`; client `lib/chat-look.ts` (`listStyleOf`), `lib/format.ts` (`listTime`); web `Sidebar.tsx`
(`ListLines`, `useLastLine`, `railList`), `SidebarGrip.tsx`, `ChatLookSettings.tsx`, `SidebarSetup.tsx`, `layout.css`.

## Addendum (2026-11-29): smaller faces, counts on the faces and on the tiles, agents apart on request

1. **A face as tall as its two lines.** In the detailed list a face is 32px, from the name's capitals to the last
   message's baseline, and every row with a face (people, agents, Convidar pessoas, Novo agente) is 48px tall.
2. **A DM's count on its face.** In the detailed list and on the rail, a DM's unread count sits on the face's bottom
   right corner, in the presence badge's place, which it hides while shown (the presence stays in the row's title).
   The face is hidden from screen readers, so the
   row says the count in words. The compact list's 24px face is too small for "99+": its count stays at the row's end.
   Avatar takes the count as `badge` (packages/ui).
3. **A tile's mark is a count.** The column's tiles show how many wait in place of §1's dot, as the list counts them:
   red for what is for the person (mentions of them in tasks), solid ink for what is only unread (tasks with an unread
   reply, threads with an unread reply plus missions waiting). Their labels say the number.
4. **Agents apart, a person's choice.** "Agentes na lista" in the chat settings (`chatPrefs.agentList`, every
   device): `dms`, the default, as above; `sections` lists the agents out of Mensagens diretas, in Agentes (the right
   hand first, the agents in no sector, Novo agente) and then a part per sector holding its agents, each in Mensagens
   diretas' order. A personal workspace has no such choice: its agents are its list. The phone already lists agents
   by sector in its Agentes tab.

Code: engine `chat-prefs.ts` (`CHAT_AGENT_LISTS`); server `routes/app/schemas.ts`; client `lib/chat-look.ts`
(`agentListOf`); ui `Avatar.tsx` (`badge`), `components.css`; web `Sidebar.tsx` (`useFaceCount`, `markOf`,
`agentParts`), `ChatLookSettings.tsx`, `layout.css`.
5. **Nothing after the last message.** The line under a name is the last message alone, in both lists: no lock or
   globe (who may talk to an agent is in its title and its profile), no pin, no right hand's "Novo", no "esperando"
   (what an agent waits for is its line in the detailed list and in its title). This replaces addendum §2's row end and
   the 2026-11-28 section's §4. The compact list keeps only the count at its end.
6. **A role is never cut.** An agent's role follows its name in the time's quiet words, no plate, in both lists (the
   compact list moves it from the row's end to the name). It shows whole or not at all: short of room it wraps onto a
   line the name's one-line box clips (`RowName`), so the name never gives way to it and it never ends in "…"; the
   row's title has it. Replaces §3's "ends in …". The phone's lists do the same (`Tag`, `ListRow`'s `titleAside`).
7. **The choices show what they do.** "Lista de conversas" and "Agentes na lista" are pictures, as the conversation's
   looks are: the list's own rows scaled down (`ListSample` in `ChatSamples.tsx`), with or without the last message,
   and the agents with the people or in their own part.

Code: web `SidebarLines.tsx` (`ListLines`, `RowName`), `ChatSamples.tsx` (`ListSample`), `chat/looks.css`; mobile
`ui/Tag.tsx`, `ui/ListRow.tsx`.

## Addendum (2026-12-02): the web at phone width keeps its menu in a top bar, with a count

The web app at phone width (≤ 760px) has no bottom tab bar. In a phone's browser the browser's own bar already takes
the bottom of the screen (Safari's address bar), so a tab bar of ours would stack on it, take room from the
conversation and have to hide whenever the keyboard opens. The phone app keeps its tabs.

1. **The ☰ is always on screen, in the same place.** Every page has a top bar with the ☰ at its left: the shell's
   bar (menu, workspace, search) on pages that aren't a conversation, the conversation's own header on chat pages
   (channel, DM, thread, mission, a task's conversation). The keyboard no longer pushes it off (`lib/keyboard-viewport.ts`
   holds the shell at the visual viewport's height while a field has focus).
2. **The ☰ counts what waits for me behind it.** One red count: the inbox's waiting items (the inbox row's count) plus
   the tab title's unread total (unread DM messages and mentions of me), plus mentions of me in tasks (Tarefas' red
   count), plus what Lodi's cursor dropped into the closed menu. Nothing waiting, no count.

Code: web `NavDrawer.tsx` (`NavToggle`, `NavCount`), `hooks/useInboxWaiting.ts` (`useWaitingTotal`), `responsive.css`
(`.nav-toggle`).

## Addendum (2026-12-02): Threads counts what waits on the person

The Threads tile read 99+ for anyone who follows many threads: every followed thread with an unread reply counted,
whatever it held. It now counts only what waits on the person, as the inbox does.

1. **Red for what waits.** The tile's red count, and the list row's, is the threads waiting on the person plus the
   missions waiting for them. A thread waits on someone when an agent's open question is for them (as "Precisa de
   você" reads it), an approval in it is one they may decide, or a reply in it mentions them and they haven't read it
   there. Missions' threads are left out of the thread count: the missions' own count holds what waits there.
2. **A dot for what is only unread.** A followed thread with an unread reply and nothing for the person is a dot on
   the tile with no number (§3 of the 2026-11-29 addendum, for Threads only); the list row goes bold, as before.
   "Marcar tudo como lido" clears the dot, never the red count.
3. **The phone the same.** Você › Trabalho's Threads row shows the same red count, or the dot, from the same read
   instead of counting the first page of the thread list.

Code: engine `threads.ts` (`countWaitingThreads`); server `routes/app/threads.ts` (`GET …/unread-threads` answers
`{ count, waiting }`; an older server's answer reads as none waiting); client `lib/unread.ts` (`UnreadThreads`,
`unreadThreadsOf`); web `Sidebar.tsx` (`markOf`'s `dot`), `layout.css` (`.sidebar__tile-dot`); phone
`features/shared/queries.ts` (`useThreadMarks`), `MeScreen.tsx`, `shared/parts.tsx` (`UnreadDot`).

## Addendum (2026-12-17): the phone's Seções lists the agents apart too

The addendum of 2026-11-29 (§4) left the phone out of "Agentes na lista": its Agentes tab already listed the agents by
sector. Whoever listed them apart on the web still found every agent in Mensagens diretas in the phone's Seções. Now:

1. **The same choice on both.** The phone's Seções reads the person's `chatPrefs.agentList`. `dms`, the default, stays
   as §8 says. `sections`, while the person sees a sector (§3), lists it as the web does: the person's own sections,
   Canais, then Agentes (the DMs with agents in no sector), then a part per sector, in the workspace's order of sectors,
   holding the DMs with its agents, then Mensagens diretas with the people. Each part by latest activity, an empty one
   left out, no sector's mark. Recentes groups nothing and stays as it was.
2. **A sector's part is like a section's.** It opens and closes, remembered on the phone (`sector:<id>`); closed, it
   keeps the agents at work or that wrote to the person in sight, with one count. Agentes, like Canais and Mensagens
   diretas, keeps nothing in sight when closed.
3. **Changed where the list is.** Conversas' view menu offers Setores after Recentes and Seções once the person sees a
   sector: Seções with the agents apart. Picking Setores saves `sections`, picking Seções saves `dms`, Recentes changes
   nothing (`homeViewChoices`, `homeViewChoiceOf`, `pickHomeView`). With no sector to show, Setores isn't offered,
   Seções leaves the setting as it is and keeps the agents in Mensagens diretas, as its check says, even when the web
   lists them apart: the phone has no other way to put them back (`listedSectors`). The web's sidebar has the same
   choice in Mensagens diretas' ⋯ (and Agentes' ⋯, apart), after "Mostrar", besides Aparência. It is one setting on the
   server, so changing it on one device changes the other's list too. It was first in Você › Personalizar Conversas,
   two screens away and off by default, where someone looking for the sectors didn't find it.

Code: phone `features/chats/logic.ts` (`sectorSections`, its `sectors` from `listedSectors`; the view menu's choices),
`ChatsScreen.tsx`, `features/me/HomeLayoutPage.tsx` (its list named as the view menu's check); web `Sidebar.tsx`
(`listMenu`).

## Addendum (2026-12-17): the foot is a voice panel across the whole sidebar

1. **One foot across the column and the list.** On the full sidebar (not the rail) the foot spans the tool column and
   the list: the column's tiles end over it. It holds the person's card and, while this tab is in a call or joining
   one, the call's card over it. The rail keeps its foot in the list's place as before.
2. **The person's card has the person's call audio and Settings.** After the name: the microphone and "Mute what you
   hear" (every voice in a call silenced on this device, the microphone with them), each with a chevron that lists the
   input or output devices, then the Settings gear. The column's gear shows only on the rail, so the sidebar has one.
   The microphone and the sound only show where calls do. Out of a call they are what the next call starts with, kept
   on the device (`call-audio.ts`). In a call, the line under the name says so.
3. **The call's card.** Its state as it moves (Connecting…, Connected, Reconnecting…, Couldn't reconnect), three bars
   from the connection's round trip (the milliseconds in their tip), the call's place (which opens the call), Leave,
   then the camera and sharing the screen.
4. **A personal workspace.** Its gear's line at the bottom gets the microphone and the sound before the gear, and the
   call's card over them.
5. **The phone.** No sidebar: the call screen's More has "Mute what you hear", and the call's bar says
   Connecting… while the call joins.

Code: `apps/web/src/calls/VoicePanel.tsx`, kit `VoicePanel.tsx` (`VoiceToggle`, `VoiceConnection`), `CallProvider.tsx`
(`toggleDeafen`, `setDevice`, `rtt`), `media-room.ts` and `media-sfu.ts` (`setDevice`, `rtt`), phone `session.ts`
(`setDeafened`).

## Addendum (2026-12-22): the phone's strip shows the favorites a person chose

§8's strip opened with day one's favorites, the agents the person made. Each of them is a row right under it, so on
most phones the strip said the list twice. The strip now shows only once the person starred something
(`usePins().chosen`), and the star beside a row's name follows the same rule. The favorites themselves don't change:
starring from a row still starts from day one's list, and the web's sidebar shows it as before.

The strip itself starts off (ADR 0035, addendum of the same day): the chosen favorites lead Conversas, each with its pin,
and in Seções and Setores they are a part of their own over the others and leave the one they would sit in, as on the
web (§3). Você › Personalizar Conversas puts them on their strip of faces instead.

## Addendum (2026-12-25): agents in one's own sections, and off one's own list

§4's sections held channels alone, and every agent the person can talk to stayed in their list.

1. **A section takes agents.** An agent dragged onto a section or a row in it moves there, dragged onto a channel in no
   section makes a section of both, and dragged onto Mensagens diretas (Agentes, apart) goes back. The agent's menu has
   the same ways as a channel's (each section, Nova seção, Tirar da seção), and Alt+Shift+↑/↓ moves them inside it. In a
   section, an agent leaves Mensagens diretas, Agentes and their sector's part; Favoritos still wins over a section. A
   closed section keeps in sight an agent whose DM has something unread, and counts it, and one that waits on the
   person; Canais closed hides the sections with it and counts those messages on its own header. The right hand stays
   first in Mensagens diretas, in no section. A personal workspace still has no sections.
2. **Stored beside the channels.** An agent is `agent:<id>` in the section's `channelIds`, the key Favoritos uses. An app
   built before this finds no such channel, shows the rest and saves the entry back as it was. A change saves only the
   parts of the view it touched, so a window that read the view before another device changed it doesn't undo that.
3. **An agent off the person's own list.** "Esconder desta lista" on their row, with Desfazer, takes them out of every
   part of this person's sidebar (`view.hiddenAgents`, at most 200, the oldest giving way), the personal workspace's too.
   Nobody else's list changes, the agent keeps working, and they stay in Equipe and in search. Their place in Favoritos
   or a section is kept, so they return to it. While their DM has something unread or is the open page, or they wait on
   the person, they are back in sight. Alt+Shift+↑/↓ steps past what isn't in sight, among the favorites, in a section
   and among the sections.
4. **The way back.** Personalizar a barra lateral lists who is hidden, each with Mostrar, and a hidden agent's own menu
   (their conversation's ⋯, their card, their row while in sight) has "Mostrar na minha lista". Moving one to a section
   or to Favoritos brings them back too. The right hand can't be hidden (ADR 0137).
5. **The phone** reads neither yet: it lists such an agent where it did before.

Code: engine `sidebar-items.ts` (`hiddenAgents`, `SIDEBAR_HIDDEN_LIMIT`); server `routes/app/management.ts`; client
`lib/sidebar-view.ts` (`hideAgent`, `showAgent`); web `Sidebar.tsx` (`useChannelSections`), `hooks/useSidebarPins.ts`
(`hiddenEntry`), `SidebarSetup.tsx`.
