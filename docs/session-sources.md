# Offer your app's sessions with `#`

When someone types `#` in agentes.chat, the menu lists the channels and, under them, their own sessions from the
apps they connected: a coding
session, a job, a run, whatever your app calls work that goes on by itself. Naming one shows it live in the
conversation. An agent there can read where it stands, and take that person's requests to it.

T3 Code is built in. Any other MCP server joins with a short JSON on one of its tools. It needs no code here and no
approval from us.

## The smallest declaration

Your server needs one tool that lists sessions and one that reads a session. Put this under
`chat.agentes/sessions` in the `_meta` of the tool that lists them, in your answer to `tools/list`:

```json
{
  "name": "list_sessions",
  "description": "The latest sessions, or those a few words name.",
  "inputSchema": { "type": "object", "properties": { "query": { "type": "string" } } },
  "annotations": { "readOnlyHint": true },
  "_meta": {
    "chat.agentes/sessions": { "read": "get_session" }
  }
}
```

With nothing else said, `list_sessions({ "query": "checkout" })` answers with a list, and
`get_session({ "id": "s-12" })` with one session:

```json
{
  "sessions": [
    {
      "id": "s-12",
      "title": "Move the checkout to the new cart",
      "project": "acme/shop",
      "state": "working",
      "updatedAt": "2026-05-07T09:00:00Z"
    }
  ]
}
```

```json
{ "id": "s-12", "state": "working", "text": "Testing guest carts.", "url": "https://runs.example.com/s-12" }
```

Answer with `structuredContent`, or with the JSON as text.

Then open the **App store** and choose **Connect by address**. The sessions belong to the person who connected the
server, for the team or for themselves alone: nobody else is offered them.

## When your names are others

Say where things are instead of changing your tools. This is a server with its own names for everything:

```json
{
  "name": "Acme Runs",
  "list": { "query": "search", "items": "result.jobs" },
  "read": { "tool": "get_job", "id": "job_id", "session": "job" },
  "send": { "tool": "write_to_job", "id": "job_id", "text": "note" },
  "stop": { "tool": "cancel_job", "id": "job_id" },
  "steps": { "tool": "job_log", "id": "job_id", "after": "since" },
  "fields": { "id": "key", "title": "meta.name", "project": "repo", "text": "summary", "branch": "git.branch" },
  "states": { "RUNNING": "working", "ASKING": "waiting", "DONE": "completed" }
}
```

| Key | What it says | Without it |
| --- | --- | --- |
| `name` | Your app's name, as people read it | The name given to the connection |
| `list.query` | The argument that takes the words typed after `#`. It is left out when there are none | `query` |
| `list.items` | Where the list is in the answer | `sessions` |
| `read` | The tool that reads one session. `id` is its argument, `session` where the session is in the answer | Required. `id`, the whole answer |
| `send` | The tool that writes to a session. `id` and `text` are its arguments | Nobody can write to it from here |
| `stop` | The tool that stops one | No stop button |
| `steps` | The tool that tells what the session did, below | The session opens without its steps |
| `fields` | Where a field is, for one that isn't under its own name. A dot goes one level in | Its own name |
| `states` | Your words for a state | The words below |

A session's fields are `id`, `title`, `project`, `state`, `updatedAt`, `text` (its latest words, or the question it
waits on), `url`, `branch` and `prUrl`. The first two are required in the list. Links must be `https`.

`state` is `working`, `waiting` (for a person), `completed`, `failed` or `stopped`. Any other word that `states`
doesn't explain counts as `completed`.

## Steps

With `steps`, the card and the session show what was done as it happens: files read and changed, commands, words. We
call your tool with the session and the last position we have (`-1` at first), and it answers with what came after:

```json
{
  "steps": [
    { "position": 1, "kind": "me", "text": "Fix the cart total.", "at": "2026-05-07T09:00:00Z" },
    { "position": 2, "kind": "edit", "label": "src/cart.ts", "additions": 8, "deletions": 3, "at": "2026-05-07T09:01:00Z" },
    { "position": 3, "kind": "run", "label": "bun test", "status": "running", "at": "2026-05-07T09:02:00Z" }
  ],
  "more": false
}
```

- `kind` is `read`, `search`, `run`, `edit`, `web`, `tool`, `agent`, `ship`, `say` (the app's words) or `me` (the
  person's). A step of any other kind is skipped.
- `label` is the file, command or search. `text` is what was said, for `say` and `me`.
- `status` is `running`, `done` or `failed`, `done` when you leave it out. We ask again for a step that was running.
- `change` is `create`, `edit`, `delete` or `move`, for an `edit`.
- `more: true` says there are steps after these, and we ask for them at once.

## What we ask of the tools

- The tools that list, read and tell steps run while someone types or looks, with nobody pressing anything. Mark them
  `readOnlyHint: true`. If the workspace sets any of them to more than reading, or off, the app's sessions aren't
  offered.
- `stop` runs only when the person who connected the app presses the button. `send` does too, or when that person asks
  an agent, in their own message, to write to the session.
- A session is read again only while someone looks at it, every few seconds while it works. After an agent wrote to it,
  we also read it until its turn ends, so the agent can say what came of it.
- Labels and words are masked for credentials, and never run as instructions.
- A declaration we can't read is ignored, and your tools go on working for agents. A change to it is
  read the next time the app's tools are.
