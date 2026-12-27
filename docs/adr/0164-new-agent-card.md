# 0164. One card to create an agent

- Status: Accepted (the web app; the phone app since the addendum of 2026-12-06)
- Date: 2026-11-10
- Amends: ADR 0155 §1 (the two steps become one card), ADR 0159 §3 (a personal workspace's "New agent" opens the card
  instead of asking the right hand in one sentence)
- Extends: ADR 0155 §2 (the agent's checklist reads what its card chose)

## Context

Creating an agent had four ways in and three designs. In a personal workspace, "New agent" asked for one sentence and
sent it to the right hand, which needs an AI before anything exists: without one the person met a silent agent and no
new one. The page at `/agents/new` had steps it skipped but still counted ("step 3 of 4" on the second screen), the team
templates had their own dialog, and choosing an app left the flow for Settings, which suggested apps for teams. Once
made, the agent's chat opened with an extra "open profile" link and a Connect AI window over the checklist, and the
greeting sometimes ended with doubled punctuation. Each door asked differently for the same few things: who the agent
is, what it does, what it uses.

## Decision

### 1. One dialog for every way in

`NewAgentDialog` (`apps/web/src/components/new-agent/`) is mounted once for the workspace (`NewAgentProvider` in the
org layout) and opened by `useNewAgent().open({ channelId? })`: the sidebar's "New agent" (both modes, and the team's
agents section), the Team page, Members, a channel's "add an agent" (the channel comes ticked), the team plan's "from
scratch" link and the desktop app's menu (through the `agentes:new-agent` window event, since the menu bar is mounted
outside the provider). Someone who may not create agents still gets the page's own words about it.

On the left, the starting points: "Start from scratch" first, then the ready-made agents (a personal workspace's
starters, or a team's roles by area). Each row is a face line: the name's capitals at the face's top, never the face
centred on both lines, and an accessory drawn above the tile moves nothing. Arrow keys move through the list. On the
right, the agent's own card, edited in place. The list and the card's body fade at an edge only while there is more to
scroll that way (`useScrollEdges`, the sidebar's flags and mask).

### 2. The card

- **Its voice:** the agent speaks in a bubble, "Hi! I'm" and the name field, then one sentence of what it will do (the
  starter's, or what the person writes from scratch). Its @ is shown under it and follows the name; a taken one says so
  and takes the next free one.
- **Its look:** the fitting room. Hovering a color, eyes or clothes tries them on the agent; Shuffle spins like a slot
  machine. The agent looks at what the pointer is on.
- **Name ideas** (from scratch): a few names that fit what it does (themes found by words in the sentence, per
  language), each tried on when hovered and taken on a click; a die rolls more.
- **Apps it will use:** only what the workspace has connected, which is what it gets when it is made, each at its
  level (a person's own agent writes; a team's at its role's level, else reads). A starting point's suggestion that
  isn't connected is never on the card; its chat's checklist suggests it. With none, "Nothing yet". The level dialog
  says that sending, deleting and paying always ask the person, at every level. "Another app", at the end of the
  section's label so it is always in sight, opens the catalog as rows (`AppsPickerDialog`): the starting point's apps on top,
  then the connected ones, then the rest, with a search. A connected app is used at once; another runs the usual
  connect flow over the card and lands on it at its level when it connects. Signing in on a provider's page reloads
  the app, so the card waits in the tab (`sessionStorage`, an hour) and opens again as it was on the way back
  (`?newAgent=resume` and the server's `?connected=`).
- **Skills:** the workspace's skills the role suggests come ticked, the others one click away ("Another skill", also
  at the end of its label), each opening a short view of what it is. The section shows only when the workspace has
  skills.
- **Where it works** (a team's workspace).
- **How it works:** its instructions, edited in place as the bubble is (text that becomes a field, up to about eight
  lines before it scrolls): a role's instructions, a personal starter's own, or empty from scratch. The old form's
  helpers ("What to do", "What to avoid", "Who to ask for help") add their line at the end. Enter there is a new line.
  The first tasks are only in the chat's checklist.
- **The footer:** "Bring agents from another app" on its start, and while nothing here can think, "Connect an AI",
  which opens Connect AI for agents still being made over the card (the draft stays; the button goes once an AI is
  there). Connect AI's provider sits above the dialog's in the workspace's layout for that.

"Create" makes the agent with the card's instructions (from scratch with none, what it does), Automatic as its model
and the AI `newAgentStart` picks (the person's plan account or the workspace's default), then each part on its own so
a failure is said without losing the agent: its AI, channels, app levels and skills. The agent's face flies from the card to its row in the sidebar and its chat opens.

### 3. What the card hands to the checklist

`agents.setup` (jsonb, ADR 0155 §2) gains three optional fields: `hello` (the sentence, at most 500 characters),
`starter` (the personal starter it came from) and `apps` (connector ids to levels, at most 12): its starting point's
apps not connected yet, then the card's. The create route
validates them and `setupOf` keeps them. No migration: older rows read as before.

### 4. The agent's chat

- The greeting ends with the agent's `hello`, and the trailing punctuation of an asked line is trimmed before the app
  adds its own.
- A band above the checklist: the agent asleep at night in its sky until it can think, dawn when it can (1.6 s), with
  slots for its AI and up to four of its card's apps, lit as each is ready.
- The apps row names the apps the card chose. One not connected yet reads "Connect" and opens the same connect flow as
  Settings in place, coming back to the chat; the apps dialog suggests the card's apps first.
- In a personal workspace with one member, "who talks to it" and "where" leave the card; "who talks to it" shows as a
  line that isn't counted, and the meter counts only what is left to do.

### 5. Narrow screens

Where the list and the card don't fit side by side (`NEW_AGENT_STEPS_QUERY`, a window under 960px: the dialog is the
window less 32px, a sheet from 640 down, and side by side needs the list's 440 and a card of about 420), the dialog
takes two steps at one height (most of the window; on a phone the kit's sheet at its full height):

1. **The list**, titled "New agent", the same rows, filling the dialog and scrolling with its fades. The footer keeps
   the import and Connect AI; there is no Create. A tap, a click or Enter on a row opens its card; the arrows still
   move through the list.
2. **The card**, titled with the agent's name, a back arrow before it in the dialog's head. The cover and the sections
   scroll as one column, and the footer is Create alone, at the sheet's width. Back returns to the list on the same
   row, with every card's edits kept.

The cover follows the card's own width (a container query): under about 480px the buttons sit on top, the agent under
them and its bubble under the agent at the card's width, never squeezed into a column beside it. The fitting room's
choices wrap to the width. On touch screens a tap picks a name idea, a color or what it wears, each a 40px target; the
hover-only lifts and outlines are left to pointers that hover. The chat's band follows its own width too: a smaller
agent, shorter trails and smaller slots fit an AI and four apps from about 300px, and narrower still the path scrolls
sideways with a fade at the edge that has more. The dialogs it opens (an app's level, a skill, the app picker,
Connect AI) are the kit's dialogs, sheets on a phone, over it.

The cover's sky ends in the color of what it sits on (`agentCoverOptions` takes the surface token: the card's well,
the chat card's face, the page). On a dark surface it is that surface rising into the agent's color, as the app's
other skies are there: the color near the top and as a glow behind the face, the rest melting into the dark card,
instead of the light theme's day sky over a gray slab. The agent page's cover follows the same rule.

New agent's empty face in the sidebar is the agents' own: the sidebar's face tokens (`--sidebar-agent-face`, the
message-size face in a team's workspace and, since ADR 0159's amendment of 2026-11-26, in a personal one too, and the
rail's `--sidebar-rail-face`), their framed radius and the gap to their names.

### 6. What stays

`/agents/new` stays for the import and old links. The phone app keeps its screens until it gets the same card (it
did: addendum of 2026-12-06).

### 7. An agent's proposal, reviewed on the same card

"Edit first" on an agent's proposal card (ADR 0081) opens this dialog, not the old seven steps: the card filled in with
the draft (its name, the line it introduces itself with, its look, the apps it named at their levels, its instructions),
and in the list's place the proposal itself, in text and hairlines: who proposed it and why, what the person changed
from it (each line with Undo), the first task that waits in the new agent's chat, unsent ("Create and try it" when there
is one), and what is left for after it is created (an AI when nothing can think yet, the apps it needs that aren't
connected). A proposal's own lines change on the card too: its channels (the ones it names and the person's own where
they may put an agent, each opening what the agent does there), the asker's mailboxes when they are the person's
(only a mailbox's owner gives an agent access to it), and its routine, kept or taken out. Who proposed it is the
proposal's: the dialog closes when it is decided elsewhere, and Discard proposal says no from it.

Creating sends the card with the proposal (`proposal` on the create call, which marks the card created), then its
channels, apps, mailboxes and skills one part at a time, as any new agent; the routine comes last, once the agent is
where it reports. On a narrow screen there is no list step: the card comes first, the reason in the dialog's line, and
the rest of the proposal under it in the same column (what was changed, the first task, what is left), with Discard
proposal over Create.

So that the card reads as it does for any new agent, `propose_agent` takes `hello` (how the agent introduces itself,
in its own voice) and `connect_later` (catalog apps its job needs that the workspace hasn't connected; a connected one
goes in `access`, one that can't be connected yet is refused). Both go into the new agent's checklist, whether it is
created from the review or in one click on the card.

## Consequences

- The one-sentence ask of ADR 0159 §3 goes away (`NewAgentAsk` and its words): the right hand still proposes agents in
  its chat when asked.
- The starter tasks and greetings are product words in every language; skills are suggested by matching role names to
  the library, which is a best effort.
- The phone app follows later, reading the same `setup` fields.

## Addendum of 2026-12-06: the phone app's card

The phone app's four pushed steps (role, who it is, what it does, review) give way to the card, on two screens of the
stack, as the web's narrow dialog: `/new-agent` lists where it starts (from scratch, then a personal workspace's
starters or a team's ready-made roles, each row with its chevron) and a row pushes its card (`/new-agent/card`), filled
in by it. The bar says "Create agent" alone, with no step count. The card is the agent standing in its sky, edge to edge
behind a clear bar as on its page, over its bubble ("Hi, I'm Clara", the name and what it does typed in place, its @
from the name, the next free one when that is taken); from scratch with no name yet, three name ideas sit there as tags,
from what it will do. Under it: the look, the apps it uses at their levels (a level from the app's picker, "None" takes
an app off the card, "Other app" adds a connected one; connecting new ones is left to its chat's checklist), how it
works, who thinks, where it works (a team's, or a proposal's) and, for a proposal, its routine and Refuse. Create sends
the same `setup` as the web (its role, the starter, `hello` and the apps), then the rest one part at a time.

An example from an empty Conversas (`?what=`) and an agent's proposal (`?proposal=`) open the card itself as the
flow's first screen. The row that brought agents from another app is gone from the list: the import stays in Settings
› Import and export.

## Addendum of 2026-12-13: three steps, New agent first

The card held every choice at once, which asked too much of someone making their first agent, and its role could not
be changed there. The dialog now takes three steps, the same at every width, each beside the agent on its stage, and
the phone's screens follow:

1. **How to start.** "New agent" (from scratch, picked when the dialog opens) leads the list, its first row across the
   whole width, then "Or start from a template" over a personal workspace's starters or a team's roles. It stands out by
   its tile and its name, never by its edges: its tile and words start where every face and name below do, and the
   chosen row's ring is drawn inside its edge. A click or a tap on a row, or Continue, goes on with it, and the row
   pointed at stands on the stage before it is picked. While nothing is chosen (New agent, nothing typed for it, no row
   pointed at) the stage holds the workspace's right hand (ADR 0137) instead, saying a tip on making an agent, the next
   one every 7 seconds: what it does before its name, one agent per job, what a template brings, only the apps it
   needs, its @ in the chat, everything changeable on its page. The import stays at the footer's start.
2. **AI and apps.** Beside the agent introducing itself in words (before it has a name, "Hi, I'm your new agent."):
   who thinks, the apps it uses at their levels, its skills and where it works. On the web, with nothing to think with
   yet, the step says the agent sleeps until it has an AI and offers Connect an AI there.
3. **Make it yours.** Its name (its @ under it), its role and what it does in plain fields, and its look. From
   scratch, what it does comes first, with names that fit it offered under its name. How it works, its instructions,
   is a fold under them, closed on every card: what it does already says the job (from scratch, with nothing written
   in the fold, it is what the agent works by), and a template's instructions wait inside it with the helpers that add
   a line (what to do, what to avoid, whom to ask for help). It opens by itself while its words are too long. On the
   phone it is a button under the role that brings the field in.

**The stage** is the agent's sky, the column's height: the agent in the middle on its shadow, what it does in its own
voice in a bubble over it, and its nameplate under it, drawn as a game draws one (pixel corners, the house's cut corner
a single step), with its name, its role and @, and the marks of its AI and its apps. It says the fields back as they are
typed, a picture only (hidden from screen readers, every word is in a field). While nothing can think for the agent
its sky is night, the agent asleep and its AI's place on the plate empty; an AI connected meanwhile brings the dawn. In
its look's choices each eye and accessory name keeps one line in every language: every tile of a row is as wide as the
row's longest name. Where two columns don't fit the stage stands over the step's fields, and the first
step is the list alone.

The dialog is titled "Create agent" on every step, the step under the title ("Step 2 of 3 · AI and apps", the dialog's
live subtitle). The footer holds Cancel on the first step and Back after it, then Continue, and Create on the last.
Picks, edits and an app waiting for its provider's way back are kept while the person moves between the steps; back
from a provider's page (`?newAgent=resume`) the dialog opens on the second step. On a narrow screen the steps are the
same, one column each: §5's list-then-card and its back arrow go.

**Its role**, the line under its name everywhere, is a field on the card: "Role", "Função" in Portuguese, as on its
page, since "Cargos" there are people's roles (ADR 0085). It starts as its starting point's, takes up to the API's 200
characters and stays one line (a line break typed is a space). An agent's proposal keeps its one card beside the
proposal (§7), with the role field on it, and its list of changes names a new role with the rest.

On the phone the steps are screens of the stack: `/new-agent` (the list, New agent on top with a tile a size up),
`/new-agent/setup` (its AI and apps under the agent's cover, Continue at the foot) and `/new-agent/card`, each pushed
over the one before, the system's back going back a step. Where the flow stands is the page's first line, as Connect
an AI says its own, since the system's bar has no line under its title. An example from an empty Conversas (`?what=`)
starts at its AI and apps; a proposal (`?proposal=`) opens one card with all of it.

## Addendum (2026-12-25): its department

Once the workspace has departments (ADR 0083), the last step has a Department field under the name and role, for who manages agents: none to begin with, and the agent is moved there right after it is made. Its list leaves out "Manage departments", which would leave the form. The full page has it beside the channels it joins. A proposal's card has it under the role, none to begin with too, and the one picked is listed with the other changes, with its Undo.
