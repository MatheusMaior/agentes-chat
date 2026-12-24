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
command ships inside `Orca.app`, and the runner finds it there (`usualDirs`): registering it in Orca's settings is not a step. The agent can also use an explicit request, a prior session or a saved preference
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
