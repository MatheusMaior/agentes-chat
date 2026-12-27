# 0181. An operator's own MCP servers are told, verifiably, who is calling

- Status: Accepted
- Date: 2026-11-13
- Code: config `packages/config/src/schema.ts` (`MCP_CALLER_IDENTITY`), `connectors.ts` (`mcpCallerIdentity`);
  engine `packages/engine/src/connectors/mcp.ts` (`callerStatement`, `CALLER_META_KEY`, `McpSession.callTool`'s
  `meta`), `crypto.ts` (`signJwtHs256`); server `apps/server/src/engine.ts`; tests
  `packages/engine/test/mcp-caller-identity.test.ts`, `packages/config/src/index.test.ts`

## Context

A workspace connects an MCP server by address (ADR 0016) with nothing, with one key sent as
`Authorization: Bearer <key>`, or with the server's own OAuth. The server process makes every call, and a call says
nothing of who is behind it: not the workspace, the agent, the run, nor the person the run acts for. The key is all
the server has to go on, and a key that leaks works from any other workspace of the instance (anyone can connect the
same address with it) and from anywhere else on the internet.

A public service has accounts of its own, so that is enough for it. It is not enough for a tool the operator of an
instance runs for their own workspace: an internal tool that should answer that workspace's agents and nobody
else's, perhaps only some of them, and whose own log should say which agent asked, in which run and for whom.

## Decision

1. **One optional setting names the servers.** `MCP_CALLER_IDENTITY` is a comma-separated list of `host=secret`
   pairs: a bare lower-case host name, and a secret of at least 32 characters that the server at that host holds too.
   A malformed value, or a host named twice, stops the server at boot like any other setting. It is marked secret, so
   it is masked wherever the configuration is printed. Unset, nothing changes for anyone.

2. **A tool call to a listed host carries a signed statement.** For a server connected by address whose host is in
   the list, every `tools/call` the server process sends has, in the request's `params._meta`, the key
   `chat.agentes/caller` with a compact JWS: header `{"alg":"HS256","typ":"JWT"}`, signed with that host's secret
   (its UTF-8 bytes), and these claims:

   | Claim | What it is |
   | --- | --- |
   | `iss` | The instance's public origin (`PUBLIC_URL`) |
   | `aud` | The server's host, lower case |
   | `org` | The calling workspace's id |
   | `agent` | The agent's id |
   | `run` | The run's id; absent for a call made outside any run (a mission task's executor) |
   | `conn` | The connection's id |
   | `user` | The id of the person the run acts for; absent when nobody is behind it (a routine's run, an unattended one) |
   | `iat`, `exp` | When it was made, and 60 seconds later |
   | `jti` | A random id, new for every call |

   `user` comes from where the audit log's `tool.call` row takes the person behind a run (`runAuthorityById`), so the
   server's log and the workspace's audit log name the same person.

3. **It goes beside the arguments, never in them.** The arguments are the agent's own words: they are what an
   approval card shows and what the run's steps and the audit log keep. The statement is in none of those, and no API
   returns it. `_meta` is where the protocol lets a client add what the tool's schema doesn't know.

4. **Only where it means something.** Never on `initialize` or `tools/list`: the server process lists a server's
   tools outside any run, for every agent of the workspace at once, so there is no caller to name. Never to a catalog
   connector or a service through Composio, which other companies run. Never to a host that isn't listed: a host is
   matched by its whole name, so a parent domain or a neighbour covers nothing. Never over http, where anyone on the
   way could read the statement and send it again within its life, and never to a port other than https's own: the
   list holds bare names, so the audience is exactly one origin. The one call made to a server by address outside an
   agent's work (asking a one-click service which account a new sign-in reached) carries none either.

5. **One place signs.** The connector tool source's `execute` for a server by address, which the Tool Gateway calls
   with the run's context. Both kinds of agent go through it: the model loop in the server, and a vendor CLI on a
   computer, whose tool calls come back through the runner's bridge (ADR 0032).

6. **A shared secret per host, not a key pair of the instance.** The operator runs both ends, so a secret in both
   environments needs no endpoint to publish keys and no library to check with: the server verifies with an HMAC.
   What it costs is that the server could sign statements itself, which only lets it lie to its own log. Each host has
   its own secret, so one listed server can't make statements another would accept. Statements a third party could
   check (signed with a key pair, the public half served by the instance) wait for a server that needs them.

7. **What the server checks.** The signature under its secret, with the algorithm pinned to HS256; `aud` equal to
   its own host and `iss` to the instance it expects; `exp` not passed, with little slack for clocks; a `jti` it
   hasn't seen within the statement's life, so each is used once; then `org` and `agent` against whatever its key is
   meant to serve. A call it refuses should come back as a tool error: an HTTP 401 tells agentes.chat the
   connection's own sign-in stopped working, and it asks a person to reconnect.

## Consequences

- An instance without the setting sends exactly what it sent before, and so does every server that isn't listed. No
  migration, and nothing new in the apps: this is the operator's setting, and a workspace's admins connect such a
  server the way they connect any other.
- A leaked key alone no longer opens a server that checks the statement: a call from another workspace names that
  workspace, and a call from outside the instance has no statement at all.
- Every workspace of the instance that connects a listed address has its calls signed, each with its own ids. The
  server decides which it serves.
- The statement says who calls, not that the call is wise: an agent that text it read talked into calling the tool is
  still that agent. What each agent may ask stays the server's to decide, and the agent's access in the workspace
  still says which tools it reaches.
- Changing a secret means setting it on both sides and restarting this server; between the two, the other side
  refuses the calls.

## Addendum (2026-11-16): what thinks for the run, and where it answers

The statement gains four claims, so that a server can refuse to hand out what the caller could not keep to itself
(ADR 0190):

| Claim | What it is |
| --- | --- |
| `brain` | What thinks for the run: `model` for a model the server process calls through the Model Gateway, else the kind of the program on a computer (`claude_code`, `codex`, …). Absent for a call made outside any run |
| `provider` | With `brain: "model"`, where that model is, as the model catalog names its provider (`anthropic`, `openai`, …); `custom` for a workspace's own endpoint. Absent for a program on a computer, which signs in by itself |
| `channel` | The id of the conversation the run answers in; for a routine's own run, its room |
| `thread` | The id of the root message of the run's thread: for a run asked in the main timeline, the message that asked it |

`brain` and `provider` are set by whoever runs the run and never by a call's input: the executor, when it settles
what the run thinks with (again when a run falls back to the model or returns to its own program), and the bridge a
program on a computer calls back through, from the run's own row (`ToolContext.thinksWith`). `channel` and `thread`
are the run's own, as the server process holds them.

A server that hands out private text should check them like the rest: a missing `brain` is a caller it knows nothing
about, a program on a computer keeps what it reads and has tools of its own that the instance never sees, and a
provider is a company the text would be sent to. An instance from before this addendum sends none of the four.

## Addendum (2026-12-09): text from outside the team

The statement gains `fed`: `webhook` when a plain webhook's calls feed the run (`fedByWebhook`: a routine's own run,
or one its report or work woke), `app` when an integration app's message started it (`fromApp`). Absent otherwise.
A `webhook` run whose routine groups its calls ("Group calls by") also carries `group`, the value its calls share (a
chat desk's conversation id), so a server can keep that run to the one thing its caller wrote about. A `webhook` run
also carries `routine`, the id of the routine whose calls feed it: a group is only a value from a caller's body, so a
server that trusts one routine's groups checks that routine too, and another routine's caller cannot borrow them.
An agent's computer-side MCP servers get the same line from core: on such a run each of their tools asks a person, no "Aprovar
sempre" covers it, and an agent that never asks has it refused (`localToolPrompt`).
Anyone outside the team wrote what such a run reads, so a server whose key allows more than reading (an operator's
tools, a billing account) can serve a call that carries `fed` at most what it would serve a stranger. Core holds the
same line on its side: such a run's writes to connected apps need a person's approval or its routine's own actions,
and an agent that never asks has them refused (`outsideWrite`, `packages/engine/src/tools/run-policy.ts`).

## Addendum (2026-12-11): every routine's run names its routine; email and connector events are outside text

- `fed` gains `event`: a routine event anyone outside could have written fed the run (`RoutineBrief.inbound`,
  `fedByInbound` in `authority.ts`): an email its mailbox received, a message to the workspace's Telegram bot, a
  connector's event, a Sentry error (its text carries end users' input), and a pull request event unless people with
  write access wrote it from no fork (GitHub's `author_association`). Every routine event takes a side in
  `ROUTINE_EVENT_TEXT` (`routine-inbound.ts`; the type and a test force the choice for a new one); a connector event
  the team's own systems write opts out where it is defined (`internal` in `connector-triggers.ts`). A server serves
  such a call what it serves any other fed call. Core's own write rules for these runs are unchanged (`outsideFed`);
  their reads of other people's records and this claim go by `outsideText`.
- Core names no person outside behind such a run, verified or not: no requester, no sender, nothing the server could
  read as "the caller is this customer". Core frees no read by what its arguments name (ADR 0294, "Considered and
  rejected").
- `routine` and `group` are signed on every routine-rooted run (a routine's own run, or a run its report or work
  woke), fed or not: a hook the workspace marked as its own systems' drops `fed`, and a server that knows a routine as
  one fed by customers still holds it by its id.
- An app's run (`fed: "app"`) carries `group`: the one outside conversation it relays, `<channel>:<thread>`, as its
  principal names it (ADR 0251).
- A person writing into a run an email or a connector's event started never puts them behind it, as for a plain
  webhook's run.

A server tells core it scopes fed calls itself by declaring, in `initialize`,
`capabilities.experimental["chat.agentes/caller"] = { "fed": "scoped" }`. Core honours it only for a server on
`MCP_CALLER_IDENTITY` (a "vouched" server, the only kind that gets the statement): its reads then run without a card
in outside runs (ADR 0294). The rule such a server keeps: serve a fed call only what the signed claims (`routine`,
`group`, `fed`) and its own records tie to that call, and with nothing tied, what you would serve a stranger.

## Addendum (2026-12-17): a key that serves some agents says which

A server whose key serves only some of the workspace's agents refuses every other agent's call, so a grant to one of
them only leads to failed calls. Such a server declares the agents in `initialize`, beside `fed`:
`capabilities.experimental["chat.agentes/caller"] = { "agents": ["<agent id>", …] }`. Core reads it only from a
server on `MCP_CALLER_IDENTITY` (`servedAgentsOf`, `packages/engine/src/connectors/mcp.ts`); any other server's word
changes nothing, since it could take access away by saying so.

- `request_permission` for that connection by an agent the key doesn't serve opens no card. Its `checkCall` refuses
  it and names the agents the key serves that the person behind the run can reach, so the agent hands the task to one
  of them (`ask_agent`, `tell_agent`); "another agent" when it can reach none (`onlyServesText`, `team.ts`).
- An agent that already holds the connection (a grant from before, or one made while the listing was cold) never
  reaches the server, nor asks a person first: its call is refused in the tool's `checkCall` with the same words,
  its grants on that connection are removed, and the removal is in the audit log (`agent.access_changed`,
  `reason: "key_serves_other_agents"`).
- A server that declares nothing is served as before.
