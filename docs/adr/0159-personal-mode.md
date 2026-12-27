# 0159. Personal mode: the same workspace, shaped for one person

- Status: Accepted (being built: the server, the shared client, the web and the phone app, in one change)
- Date: 2026-11-09
- Amends: ADR 0137 §6 (the onboarding asks what the workspace is for; the right hand's first run has a personal set of
  rows), ADR 0155 §6 (the first-run checklist), ADR 0147 (a conversation's default look follows the mode)

## Context

agentes.chat is built for teams: channels, people, roles, approvals, audit, a sidebar and a settings page sized for a
company. People who want agents for themselves (their calendar, bills, training, studies) meet all of that on the first
screen, and most of it means nothing to them. The features are still useful to them, so nothing should go away; what
they see first, and the words, should fit one person.

## Decision

### 1. One switch per workspace

`organization_settings.mode` is `team` (the default) or `personal`. It changes defaults, words and what is in sight,
never what exists or who may do what: every route, permission, table and tool works the same in both modes. Anyone with
`configure` changes it in Settings, both ways, at any time; the change is audited. A personal workspace may have other
members (a family): the mode is for the whole workspace, so everyone in it sees the personal shape.

### 2. Onboarding

The first question is what the workspace is for: "For me" or "For my company or team", two cards side by side, each
drawn with the app's own faces over the cards' horizon: the person signing up (their account's photo, else their
initials) in the middle of their agents, or on top of a small org chart of people and agents. "For me" asks no name or
logo: the workspace is created as personal, named in the person's language ("Personal"), with the browser's time zone.
"For my company" shows today's name, logo and time zone.

The right hand's first-run card (ADR 0155 §6) has four rows in personal mode: what the person wants help with (areas of
life, saved as the workspace's context), their agents, an AI, their apps. The people row is left out.

### 3. The apps in personal mode

The web app and the phone app read the same mode and the same shared helpers (`packages/client`), so both show the
same shape.

- **Sidebar:** the person's face and name on top (their menu: account, settings, switch workspace, sign out), with
  notifications and collapse beside it. Agents come first, with "New agent" under them: it asks in one sentence what
  the agent should do and sends it to the right hand, which proposes the agent (the full form stays one link away).
  Channels show as "Group conversations": with none to show, the section holds one row, "New group conversation"
  (for who may create one), and after the first the header's + creates the next. "More" closes the list: Home, "Go to…" and
  every tool start there (approvals show in the list while one waits); the sidebar's existing per-person choices still
  win.
- **A family:** every workspace has `#general`, and a personal one hides it, and the people with their direct messages,
  only while the person is its only member. Once others join, `#general` and the people show again.
- **Defaults from the server:** the server answers a person's sidebar order and tool places for the workspace's mode
  (the agents before the group conversations, the tools' personal order), in the same shape as a team's. Only a
  person's own choices are stored, so a workspace that changes mode shows the new defaults for anything nobody moved,
  and an order someone saved never reads as a default.
- **Chat:** every conversation opens in bubbles (DMs already did); a person's own choice still wins. The panels on the
  right of a conversation (the agent's panel beside its DM, a channel's members column) start closed at every width;
  the person's own toggle is remembered and wins.
- **Settings:** six sections in one list (Your account, About you, AI and usage, Connectors, Vault, Computers) and
  the rest under Advanced, collapsed. AI and usage also holds the plan and billing. People joins the list once others are members. Every section still opens by its
  address, from ⌘K and from the right hand's cards.
- **An agent's page:** its bar is Overview, Instructions, Skills, Memory, "Can use" (its apps and mailboxes), Settings
  (name, look and budget) and Advanced, with no "More". Advanced holds the rest, whole: Activity, Files and Usage a
  click away, then its owner and who it reports to, who may talk to it, its brakes, conversations, computer, archive
  and delete, and its built-in areas, databases and rules. Skills is a tab of its own since Skills became a page of its
  own (ADR 0020, amendment of 2026-11-25): what an agent knows is something one person looks for, not a setting to dig
  for. Every tab and section keeps its address: one that points into Advanced opens it there.
  Amended on 2026-12-23: since Settings shows one section at a time and the bar shows every tab that fits, the page has a
  team's tabs, names and sections, with no Advanced tab. Only Apps differs: its built-in areas, databases and rules are
  under one fold. An address into Advanced opens Settings.
- **On the phone:** the same, from the same shared numbers and helpers: the first question's two cards side by side
  with the same drawings (`@agenteschat/client/lib/purpose-scene`); an agent's brakes, who it reports to, its rules
  for good, its repositories and deleting it on an Advanced screen of its own, a row away from its edit screen and its
  access; creating one starts from the same personal agents.
- **Creating an agent by hand:** four steps (role, identity, instructions, review). Its apps, where and who, and its AI
  start filled in (every app, only its owner, Automático) and are passed over; the review still opens each one. The
  starting points are the right hand's personal agents (calendar, bills, training, meals, studies, writing, home,
  travel, clients), not a company's roles.
- **Roles and permissions:** only the view is simpler. Inviting asks one plain question (they use the agents, or help
  you run the workspace, which is the highest role the inviter may give that holds `administrator`), says which agents
  will answer the new person, and pickers of who may talk to or see something offer people, with roles only when a role
  other than the base and administrator ones exists or one is already picked. The access levels keep their words, and
  every granular control stays where it was (the page's own advanced part, or Settings › Advanced). What anyone may do
  never changes.
- **Words:** a personal workspace's name ("Personal") says nothing to anyone, so the apps never show it where it would
  stand for the workspace: an invitation's page goes by whose workspace it is (the invitation's preview carries the
  `mode`), the workspace's context reads as what the agents know about the person, and the workspace's own computer is
  named for the person's agents in every language. Channels are called group conversations in the sidebar, ⌘K and
  the dialog that makes one.

### 3a. The agents in personal mode

- A new agent answers only its owner unless an audience is given (`createAgent`): someone who joins later is not
  answered, nor shown its details, by every agent made while the person was alone. Agents already there keep theirs,
  and the right hand still answers everyone. *Amended 2026-12-25:* a team's workspace does the same (ADR 0085, addendum
  "a new agent starts private").
- The right hand's proposals speak of the person's agents: each agent it proposes lives in its DM with the person,
  where its routines report, so `propose_team` and `propose_agent` leave the channel out unless the person asked for a
  group conversation. In a team's workspace each agent of `propose_team` still names its channel.
- A new agent starts with broad access (`createAgent`): every app connected in the workspace (`connector:*`, as a new
  connection gives every agent) and its calendar, when whoever creates it may give access (`manage_agents`), so a
  family member's own agent starts as a team's does. The form's custom servers start at write too. Sensitive tools
  still ask a person on every call; mail, databases and the computer keep their own switches.
- Prompts, tool descriptions, emails, pushes and notices speak of one person and their agents. Names, schemas and what
  each tool does are the same in both modes, except that `propose_team`'s channel is optional in personal.

### 4. Switching

Settings shows the mode with a button to switch. Personal → team asks only for the workspace's name and says what
appears (channels and people, invitations and roles, delegated approvals and audit) and that nothing else changes.
Team → personal says what changes and that nothing is lost; when other people are members it says they will see the
personal shape too. Inviting someone in personal mode asks whether to stay personal or switch to team.

## Consequences

- One code path: components read `isPersonal(org)` and pick defaults or words; there is no second app.
- The phone app changes in the same change as the web app; a client that predates the mode reads every workspace as a
  team's, since every new field is optional.
- Strings are i18n keys in every language, personal variants included.

## Alternatives considered

- **A mode per person:** two people in one workspace would see different apps for the same data. Rejected: the
  workspace is the unit people set up and talk about.
- **A separate personal product:** two apps to keep in step for the same features. Rejected.
- **Hiding features in personal mode:** the user asked to keep every feature; only what is in sight changes.

## Amended 2026-11-09

Opening a personal workspace with no start place chosen (ADR 0108, "Início") lands on the last conversation that
browser showed there, else on the right hand's; the home only when there is neither. A chosen channel or "where I left
off" works as in a team workspace (web `routes/org.$orgId.index.tsx`).


## Amendment (2026-11-10): "New agent" opens the card (§3)

ADR 0164: the sidebar's "New agent" opens the same card as a team's, with the personal starters; the one-sentence ask
sent to the right hand is gone.

## Amendment (2026-11-10): the personal onboarding (§2)

"For me" no longer opens the workspace at once. It still creates the workspace as personal, named in the person's
language, and then goes through the onboarding's rail (ADR 0162, amended 2026-11-10) in its own words and with no
business step: its agents (bringing them from another app, or "Seguir sem agentes"), the plan where the workspace waits
for its first one, and connecting an AI, then the right hand's DM. On a billing hold the card's first row is "Ligue os
seus agentes.", before the four rows above.

## Amendment (2026-11-26): the personal onboarding asks its AI (§2)

ADR 0162 (amended 2026-11-26), ADR 0264: after "For me", the personal onboarding no longer asks about the person or
brings agents first. It asks how to start, in the person's own words: their AI (Claude, ChatGPT, Gemini or another)
finds the tasks that take most of their time, at work or outside it, and proposes an agent for each, or they start
from scratch with the right hand. A picked agent's first week follows, then the plan ("Hire <name>"), the team's photo
once paid ("Welcome to your team"), and connecting an AI; there is still no name and no people step. Its count is four
steps (how to start, asking its AI with the pick, the week, the plan), two from scratch. What the AI said about the
person becomes the workspace's context when it has none, what the person wants help with (ADR 0264).

## Amendment (2026-11-26): group conversations by their names and their agents

A personal workspace's group conversations read as conversations with people and agents, not as a team's channels.

- **Name as written.** A group conversation takes the name the person writes ("Viagem pra Lisboa"): spaces, capitals
  and accents stay, runs of spaces fold to one, a leading `#` is dropped, at most 80 characters on one line, never
  `dm-` (`personalChannelName` in `packages/engine/src/channels.ts`, used on creating and renaming). A team's channel
  keeps the lower-case name (`CHANNEL_NAME_PATTERN`). The name stays the channel's `name`, with no second field: the
  apps show it with no `#`, and a name differing from another only in case is refused (`requireChannelNameFree`).
  Wherever an agent or a person names a channel by typing it (posting, a routine's place, adding an agent, deleting
  it), the match ignores case (`namesChannel`, `channelNameIs`), so "#viagem pra lisboa" finds it.
- **Its face is its agents.** The channel list carries each channel's first four agents and how many it has
  (`agentIds`, `agentCount`). The web app draws them in the box of one face (`GroupFace`): two on a diagonal, three as
  two over one, four as two by two, more as three and "+N"; a group with no agent shows an empty tile. The face
  replaces the `#` in the sidebar (an agent row's size and height), in the header, where a DM shows its face, with
  who is in it under the name ("Você, Ana, Teo e Rita"), and beside the name while creating it.
- **A cover at its start.** The conversation opens, once its start is loaded, with the agent page's cover: the sky in
  the agents' blue, the group's face on its foot, the name and who is in it; while it is empty, the cover says how to
  call an agent instead of the empty state.
- **Faces at a team's size.** A personal workspace's agents in the sidebar have the message-size face a team's have
  (32px, was 40).
- **The phone app** does the same: the group's face in the conversation list and the switcher, in the header's pill
  (leading, with who is in it under the name), on the greeting of an empty conversation and as a cover above the
  first message once the start is loaded; the new conversation's field takes the name as written (capitals and
  corrections on, no `#`).
- **Servers and apps of any age.** The new fields are optional. An app tells a server that keeps names as written by the
  channel list carrying `agentIds` (`groupFaceOf`, `takesGroupNames` in `@agenteschat/client/lib/group-conversations`):
  from an older server a group conversation stays a channel with its `#`, and the phone's field stays lower case with no
  spaces, as that server requires. An older phone app on a newer server shows the names as written, with a `#` before
  them, and creates groups as before.

## Amendment (2026-11-29): every channel's face on the phone, its people too

On the phone a channel no longer stands as a `#`: a blue tile with a big `#` was the loudest thing on the list and
said nothing about the channel. Every channel, in both modes, shows who is in it in the group's face (`GroupFace`): its
agents first, then its people, four at most and "+N" past them. The channel list carries each channel's first four
people other than the reader and how many there are (`personIds`, `personCount`), beside its agents; a personal
workspace's group has only its owner, so its face stays its agents. Wherever the phone shows a channel where a face
would go (the home's rows and Favoritos, the switcher, Search, a channel's menu and options), it reads the face off the
channel list (`ChannelTile` with its `channelId`); until the list knows it, a quiet tile with the people mark, never a
`#`. The web keeps its `#` for a team's channels.


## Amendment (2026-12-13): Appearance, one place for how things look (§3)

How the app and conversations look was spread over Your account: a "Conversation" card that drew every choice as a
large picture (four styles, two ways a conversation opens, two sidebar lists, two places for agents), and "On this
device" below it. People couldn't find the theme under the pictures, and the card read as the page.

- **One entry, Appearance**, right after Your account, in a personal workspace's short list and a team's
  (`PERSONAL_SETTINGS`, `TEAM_SETTINGS`; the web's section `appearance`, `/settings/appearance`). The phone's twin is
  the Appearance page Você already had, so the phone's settings lists don't change.
- **What it holds, one control each:** On this device (theme, the app icon of ADR 0179, sounds, the desktop app's menus);
  Conversation (each kind's style as a select, Clara or Forte nested under a kind in Bolhas, the text size, the
  background, whole messages, where a conversation opens, how agents talk to you of ADR 0147); Sidebar (the list's look,
  and in a team where agents are listed).
- **One live preview per kind**, channels and DMs side by side above the controls (one over the other on a narrow
  card), drawn by the conversation's own code at the chosen size over the chosen background. No picture per option.
- **Your account keeps the person:** profile, e-mail, time zone and language (language joins the first card), what
  agents show under their replies, where the app opens, usage data, the phone, the password, plans and deleting the
  account.

## Amendment (2026-12-15): one picture for a group

The phone's conversation list and channel header use the same picture. The reader is outside the picture and
included in the title's member total. Two participants share one portrait. Three fill a mosaic with a tall first
column, four fill a two-by-two grid. Further participants count towards a badge on the picture, up to “99+”.
The web uses the same layout for personal groups. Team channels on the web keep their `#`.

On the phone, tapping the count in the list shows the participants outside the picture without opening the
conversation. From there the full member list is one tap away. In the conversation's header the picture stands
beside the name with no count on it (ADR 0035, addendum of 2026-12-22), and a tap on either opens the full list.

## Amendment (2026-12-22): on the phone, a group's picture is its members' blocks

The picture put four small agents, each with its own sky, hat and body, into a tile the size of one face, and a dark
round "+5" over them. In a row an agent's body was under 20 points and its eyes under 2, and the count hid the two faces
under it.
Tapping the count opened a sheet that named the four "in the mosaic" and listed the "other participants", a split that
means nothing to who reads the list, and it stood where a tap is meant to open the conversation.

- **A block each** (`groupBlocks`, `drawBlock`): up to four members, each filling its part of one rounded square, a 24th
  of its side of air between them, whole device pixels. Two stand side by side, three are a tall one and two squares,
  four a grid. The square keeps a face's corners (30% of its side), the ones where blocks meet are small (9%). An agent
  is its block: its body's own tones, lit from the top, with its eyes on them, no sky, outline or accessory. A person's
  photo fills theirs, or their letter.
- **No count.** The picture says who, the members' screen how many. A tap on it opens the conversation as the rest of
  the row does. "Membros" in the row's long press opens the list, as a tap on the name in the conversation's bar does.
- **At work**, an agent's aura runs right outside its own block, in the air (`blockAura`, ADR 0084 §26), all of them on
  one canvas.
- **Cheap in a list**: a block is drawn once for each look and shape and kept as a native image (`AgentBlock`,
  `keepStill`). A row's picture went from six native views a member to three.

Web: a personal workspace's groups keep the earlier picture in the sidebar, which has no row this large.

## Amendment (2026-12-22): a team's channel is named in any script

A team's channel kept lower-case names of a-z only, so the name field dropped what a person typed in Korean, Japanese,
Russian or Hindi. `CHANNEL_NAME` (`packages/tokens/src/channel-refs.ts`), one rule for the server and the apps, now also
takes letters and digits of other scripts. Latin names are as before, ASCII and lower case ("Ação" → `acao`). Words may
run on past a `#name` in a script that puts no space there ("#마케팅에서"): the longest channel name it starts with is the
link and the rest stays text (`channelRefNames`). That holds for Hangul, Han, Hiragana, Katakana, Thai, Lao, Khmer and
Myanmar. A word of any other script, Latin or Russian, is never cut.
