# 0320. Delegate coding from a conversation

- Status: Proposed
- Date: 2026-12-19
- Amends [0215](0215-code-sessions.md)
- Builds on [0016](0016-connectors.md), [0053](0053-routines-unattended-work.md) and [0119](0119-mcp-server.md)

## Context

Teams already use coding apps that manage projects, checkouts, credentials and interactive permission requests.
They need to send a request from a conversation, answer questions and see the result in that same conversation.
An existing Code session may still hold uncommitted changes.

## Decision

Chat is the entry point for connected coding apps. During the transition, people who can reach a coding agent
on a computer or participate in an open session retain the original Code page on web and phone. From there
they can resume sessions and, with a compatible agent, start a session through the deprecated creation routes.
A short retirement note points to chat. On the web it links to the selected agent's conversation.
No session, checkout or conversation is migrated or deleted.

Migration 0480 adds an optional destination preference per workspace and agent, and a task per delegated request. The task
pins the provider, connection or computer, project, conversation, originating run and requester. A provider
lists projects, launches work, reads a turn, sends a message and interrupts it. T3 Code uses the workspace's
MCP connection. Orca uses the runner on a computer where the person can use commands. Both create a worktree.
From runner protocol 121, Orca briefs and replies travel separately from the command. Only a single
local Orca message command may receive this input. The command still goes through the command policy.
Older runners use a quoted here-document and may hold a task that mentions a Git push.
The [setup guide](../connected-coding.md) lists requirements and limits for each.

A person must be behind the request. The tools are absent from background runs, confidential conversations and
legacy code sessions. The gateway applies the selected connection's grants and approval policy or the computer's
code grant. Managed actions replace their corresponding raw MCP tools in that run. Direct session controls are
restricted to the requester with decision rights, or the requester of an agent configured to act without asking.
Native permission decisions stay in the coding app. A paired device's sharing rules apply to the requester for
each operation. A one-time device grant cannot authorize unattended monitoring.

The [app catalog](../../packages/providers/src/coding.ts) defines valid provider ids, names, connection kinds
and setup text keys. The API, database types and both clients use the same catalog. A typed
[registry](../../packages/engine/src/coding/registry.ts) binds each id to an adapter for its connection kind.
Discovery checks active workspace connections for the advertised launch tool and verifies the grants for
each operation. The runner reports the presence of the Orca CLI (`orca-ide` on Linux, `orca` on macOS)
without launching it, looking every minute, since a person sets Orca up while the store waits for it. On macOS the
command ships inside `Orca.app`, and the runner finds it there (`usualDirs`): registering it in Orca's settings is not a step.
Connecting Orca with a computer already paired never offers to pair it again nor asks for a folder: the store shows that
computer, the one thing it still needs (to be on, its commands allowed, Orca installed) with its button, and ends by
itself (`orcaSetup`). The agent can also use an explicit request, a prior session or a saved preference
to identify a candidate computer. Discovery reads local records without opening remote sessions or running commands.

The app store lists coding apps under Development. Each listing opens the existing team connection or
computer pairing flow. Settings → Apps shows the underlying accounts and computers. Connecting an app
creates no agent preference and grants no permissions beyond those of the underlying connection.

For new work the agent honors an explicit request, uses the project and optional preference to resolve
the destination and asks when ambiguous. Each destination has distinct tool names and its own approval
requirements. The gateway checks the app's operation map and grants again before use. Existing tasks
retain their original provider and target across preference changes. Revoking the underlying grants
removes access. A new protocol needs an explicit authorization path. An unknown id cannot fall back to
another provider.

Only T3 Code knows whether the environment supplies a default when a project has none. Its explicit
missing-model refusal precedes thread creation. On this refusal the same run asks the requester for a
model using the ordinary question card. An optional read grant allows the agent to offer available
models. The run keeps the approved brief off the card. A valid answer resumes the same task once,
after checking the requester, project and grants again, with the same request id and supervision.
The selection applies to this launch only. Skipping or canceling ends the pending launch. An uncertain
outcome never triggers a model question or an automatic retry.

Resolve an explicit project against the destination's live inventory by exact title, repository identity or
absolute folder. A preference can only fill an omitted project. An ambiguous name, a missing default or a
failed lookup stops launch. The agent can use the normal question flow to disambiguate. Check the requester's
own message and answers again at launch, after any approval, before creating a task or thread. Keep folder
paths out of project lists shown to the model and clients.

Project import is optional. A managed T3 Code action can register a folder supplied by the requester. With
both grants it can first clone a GitHub repository the requester supplied. Apply both actions' approval rules,
check the returned checkout before registration and leave uncertain writes for verification. Starting a task
still requires a fresh lookup and its own permission. Orca works with existing local repositories.

Each main-timeline request opens a named thread rooted at the agent's reply, followed and managed by the
requester. Its metadata carries the local task id. It may also reference the requester's original visible
message in that conversation. The client displays its text only while it is available in that chat's cache.
The private brief never serves as the displayed request. Two tasks from one run have separate roots and drafts.
Work requested in an existing discussion stays in that discussion. Both the original request and the coding
thread must remain visible to read the task.

The agent's acknowledgement is the thread root. A link under it shows the app logo and a single action
based on the task state and the reader's permissions. Questions, progress and results stay inside the thread.
The conversation's details list open threads of all kinds. Opening one uses the existing thread URL, read
state and message field. Project information, optional Git data and session controls live in details. Each
task in a shared discussion has its own details. The ordinary thread list handles search and navigation.

A plain follow-up by the requester in a dedicated thread addresses its agent. Messages for a teammate must
also stay out of a pending run. Shared discussions retain their normal routing. The agent can answer in chat
or send an instruction to the same session with the requester's authority. A direct send through the API still
records one person’s reply without starting another agent run.

A coding turn, the provider's inbox state and the local discussion have independent lifetimes.
A result or a T3 Code `settled` flag cannot close a shared discussion. Local close and archive leave the
remote worker running unless the person explicitly chooses to stop it. Archiving disables controls.
An update can land in a manually closed thread without reopening it. A person's reply reopens it.

A durable job reads updates after the agent's turn ends. A revision
and lease serialize changes. Committing a state change, its notice and the next job together prevents a late
job restoring an earlier state. Duplicate launches within a run share a request key. An uncertain launch becomes
a failure without automatic replay. An uncertain reply or stop is reconciled with reads. Losing access stops
updates. A workspace reset erases the destinations, tasks and queued jobs. Remote work stays with its provider.

Before posting an update the worker rechecks the destination, requester, agent, thread and grants. Reports
are outside content and cannot route new agent turns. The agent remains the author of record. Automatic
updates carry the task id and provider, so clients can label forwarded text independently from the agent's
own replies, even after a preference change. Status-only notices and older updates without a known source
use a generic update label.
The workspace MCP server returns fenced text and the local task id after checking conversation membership
and confidentiality. It never needs the external session handle or cursor.

The conversation API can list recent and active task references independently of loaded messages.
The reply and its details use the same permission-checked task read. The branch can come from the
coding app or the pull request. Line counts describe the GitHub pull request and exclude unpublished edits.

For GitHub links the server checks the agent's repository and pull request grants and calls the configured GitHub
API. The head commit's checks and combined status determine the displayed CI state. A missing permission,
partial page or empty set of checks cannot produce a pass. Completion of the coding turn and merging a pull
request are separate events.

## Addendum (2026-12-24): the session itself in the conversation

A link that says "Follow progress" makes people leave to see progress. The session now shows where it was asked for.

1. **The card.** Under the agent's message, in place of the one link, a card holds the session: its title and project,
   a trace of what it did, what it does now, and the one thing it waits for. A question is answered there with the
   app's own options. A finished session offers its review. The thread stays, one press away, and keeps the talk
   between people and the agent.
2. **The session.** The card opens it: on the web a panel that floats over the conversation without moving it, on the
   phone a screen of its own. It has the words said to and by the app, the work between them folded into one line,
   the files it changed, the checks and the pull request, and a field to steer it. T3 Code, Orca and Maestri open the
   same one. What an app doesn't tell isn't there: only T3 Code tells its steps.
3. **Steps** (`coding_steps`) are kept as facts: what kind of step, the file, command or search it was about, lines
   added and removed, when. The label is masked like every other text of a connected service. A command's output, a
   file's content and the code of an edit are never kept. The agent's private brief isn't either, and the panel says
   nothing of it.
4. **Read only while someone looks.** The apps have no push we could rely on, so a session is read again when a reader
   asks for it: at most every 3 seconds while it works, 8 while its pull request's checks run, 20 while it rests, one read for every reader and replica
   (`steps_at` is the lock). A session nobody opens costs the app what it did before, the poll of its state.
5. **A session of days** has thousands of steps. The trace groups them into the columns that fit, by time worked,
   and marks where a day starts. The panel opens on today, with each day before in one line.
6. **Code** is read when a file is opened: from GitHub once there is a pull request, with the agent's own grants,
   until then from the app's edits. A comment on a line is a message to the session that starts with
   `` `path:line` ``. It shows under its line with whether the turn that got it has ended.
7. **Merging** needs the person to decide for that agent, the agent's grant to merge on GitHub, and an open pull
   request. It merges the head whose checks were read, by a way the repository allows, or joins its merge queue. The
   server refuses while checks run or failed. It is in the audit log. Nothing merges by itself.
8. **Naming a session.** `#` also offers the person's own sessions, under the channels, from the apps they connected
   (item 9). `@` calls someone and `#` names a thing, so a session is never taken for someone to talk to, and an agent
   is always who one talks to about it. A channel's name comes first. Only that person sees the list.
   Sending the message shows that one session to that conversation (`coding_links`), for its members to read.
   What an agent of the workspace asked for there stays out of it. Only the person it belongs to can write to it. An
   agent in the conversation can read where it stands with `read_coding_session`, never its code. The message keeps
   `meta.codingRefs`, so a session that changes its title keeps its mention, with the title it had then: a message says
   it from the moment it is sent, before the session itself is read.
9. **Where sessions come from.** `#` knows no app. It asks each *session source* for a list, and a source can read a
   session and maybe write to it, stop it or tell its steps (`SessionSource` in `packages/engine/src/coding/source.ts`).
   T3 Code is one in code, since its answers need interpreting. Any other MCP server becomes one by a JSON in the
   `_meta` of the tool that lists its sessions, `chat.agentes/sessions`: which tools do what, and where its fields are
   (`declared.ts`, documented in `docs/session-sources.md`). We chose the server's own word over a list we keep, so
   nobody waits for a release of ours, and a mapping over a fixed shape, so nobody changes tools that already work.
   Typing calls the tools that look, so each must be one the workspace lists as only reading, or the source offers
   nothing. A server reached with a key counts too, for the person who connected it alone. What a mentioned session
   can take, and its app's name and picture, are kept with it (`coding_links.app`), so a card says who it is from
   while the app is away.
10. **An agent takes the request there** with `write_to_coding_session`. It writes with the person's sign-in and may
    change code on their computer, so it runs only in a run that answers that person's own typed words
    (`askedInOwnWords`, ADR 0250), never in one a colleague, a routine or the session itself started. Naming the session
    in the message that asks is the yes. Otherwise a card shows them the text, and they alone decide it. Then the server
    reads the session until its turn ends (`coding.report`, for 3 days at most) and tells the agent with a
    `coding_session` notice, its words marked as outside data. The agent says what came of it. We chose this over the
    app's name as something to call (`@t3code`): the person keeps one place to ask, and the agent knows the
    conversation. A
    session that changes state is announced to the conversation it was named in (`coding.session`, ids only), so its
    name says it is at work the moment the agent writes, with nobody polling a session at rest.
