# 0301. Install a team from one .agentes attachment

- Status: Proposed
- Date: 2026-12-12
- Extends ADRs 0016, 0020, 0061, 0085 and 0099

## Context

An editing team can need several agents, skills with their own files, reference pages, custom task columns, initial
tasks and regular reviews. Creating these one at a time leaves dependencies unfinished and makes the result hard to repeat.

## Decision

The [version 1 format](../agent-packages.md) puts a declarative `manifest.json`, skills and wiki pages in one ZIP
with the `.agentes` extension. The server checks the archive before proposing it. It reads bounded entries in memory,
rejects unexpected fields, unsafe paths and unknown references, and keeps script files as data.

An attachment sent to Lodi in a direct message or with an explicit mention in a channel has a deterministic reply.
The server saves the person's message and the card together. This exchange starts no model turn and cannot steer an
existing run. The card carries a summary, the sender, the source message, the file version and the package digest.
Only the sender can open the full review or decide. The apps display the archive's instructions as plain text.

Installation rechecks the sender's permissions and the exact attachment. A transaction locks the card, checks the
original message and current file version, and creates each resource using its existing domain operations. The
board is a project plus columns in the workspace's board. Tasks can be assigned without starting work. A routine
uses the named time zone and reports in the creator's DM. Agents start at the always-ask level with workspace tools.
They receive no personal connections, connected computer, secret or administrative tools from the package.

An optional `mcps` list requests personal connections. Each entry names a preset or an HTTPS endpoint, the reason
and the local agent handles. No address is contacted during preview or installation. After installation Lodi
shows the sender one action per service. Sign-in uses the ordinary connection form and its existing network and
authentication checks. A key goes in that form alone. A package cannot supply a key, headers, account, access level
or a command. A server's own tools and instructions remain subject to the usual connector rules.

For a new personal MCP account, `initialAgentIds` narrows the first grants to the requested agents. The IDs
come from the installation receipt in manifest order. OAuth and Composio carry the selection in the single-use
authorization state in the database. At connection time grants intersect the selection with live agents owned by
this person in this workspace. A sign-in to an existing account preserves its grants. The card reads current
personal grants and opens the existing access editor when the account is already connected. A team connection
does not count as personal authorization. A package defines its own routines, so this flow skips suggested ones.

The transaction records the result and audit, then publishes events after commit. A conflict rolls the transaction
back. A failed attempt also removes new skill blobs written by that attempt. Deciding twice cannot install twice.

## Consequences

An administrator can review a whole team before it runs. The installer needs the same rights as for creating the
resources individually. Existing resources are never overwritten. A name conflict requires correcting the package
or workspace and sending a new attachment. Imported instructions, scripts and schedules still deserve a person's
review. The digest identifies the specific bytes reviewed and makes no statement about who authored them.

## Addendum (2026-12-15): plugins a package asks for

A team built around a service that has a plugin (ADR 0280) and no usable MCP server, such as HeyGen, could not say
so: the strict manifest refused the whole package. An optional `plugins` list now asks for them. Each entry names one
of the server's plugin IDs, one agent of the package by handle and why, up to 10, each plugin once per agent. An
unknown plugin or agent is a reference problem. An entry carries nothing else: no key, account, phone number,
version or command. The recipe on the server alone says what a plugin installs and asks for.

Preview and installation install no plugin. The card and the review show each request with its agent and reason.
Once the package is in, the card gives its sender an action per request, and the plugin's own flow runs from there
with the card's message (`fromPackage` on `POST …/plugins`). The server installs only what the installed card asked
for, on the agent its receipt made, after every check of an ordinary install (`installPlugin`: managing the agent and
the workspace's connectors, the computer online and running commands). Someone else's card, a request it did not make
or a package not yet installed is refused.

Agents from a package start without Run code, and a plugin's program runs through it. Once the server accepts an
install from the card, it turns on Run code (`sandbox:run`) for that agent alone, recorded as `agent.access_changed`
with the plugin, and only for a plugin with a program. Whoever may install a plugin on the agent may already widen its access, so the
grant gives no new right, and it happens only on the sender's own click, said on the card before it. A sender who
may not install it is told who does. An install made from the app store instead grants nothing.

## Addendum (2026-12-17): choosing and editing what a package installs

The review showed the package as text, and its sender could install all of it or nothing. A handle already used in the
workspace stopped the whole install, and the sender had to change the archive and send it again.

The review now lists each agent, skill, wiki page, the board, each task and each routine with a box and its whole
text. An agent can be edited where it stands: its name, its role and its instructions. Its handle follows its name as
a new agent's does. Install sends the decision with `choices` (`POST …/agent-packages/{messageId}`), only what differs
from the package: the handles of the agents left out (`skip`), each edited agent's fields by its package handle
(`edits`), the positions of the skills, pages, tasks and routines left out, and `noBoard`. Without `choices` the package
installs as it came, so an app that sends none still works.

The server checks the choices against the package and builds what they keep in the same transaction, with the
permissions of what it creates: managing agents only when a skill comes, editing the wiki only when a page comes. At
least one agent comes (`agent_package.choices` otherwise). An agent left out takes its routines with it and leaves its
tasks with no one assigned. The board left out takes its tasks. A skill left out leaves the agents that listed it.

A handle already in use, by an agent now or before, by a person or by an earlier agent of the same package, becomes the
next free one (`luma-2`). The review shows it, and the server works it out again under the install's lock, in case
someone took it since. When an agent's handle changes, its mentions in the package's own texts move with it:
instructions, skills, wiki pages, tasks and routine prompts, in one pass that leaves code, links and email addresses
alone (`renameMentions`). What the sender typed in the review is kept as typed.

The installed card is a receipt of what was installed: its agents as made, in the package's order with `agentIds`, and
only the connections, plugins and routines asked for by agents that came, under their new handles. The steps after
installation read it as before, and the audit entry records its totals. A skill or column whose name is taken still
stops the install, and the sender can now leave it out and install the rest without sending the file again.

## Addendum (2026-12-25): who talks to a package's agents

A package names nobody who talks to its agents, so each starts answering only the sender (ADR 0085, addendum "a new
agent starts private"). The card and its review ask "Quem pode falar" once for all of them (`PackageChoices.audience`).
