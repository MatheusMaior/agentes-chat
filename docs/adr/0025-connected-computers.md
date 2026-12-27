# 0025. Connected computers, provider-agnostic computers, and binary files in the Drive

- Status: Accepted. Superseded in part by ADR 0077 (2026-10-28): §1's lifecycle half of `SandboxProvider`, §2's server-side upload fallback and, in §6, a null `agents.machine_id` as the cloud computer (now no computer), the `cloud` target, the organization's network mode and the tools only with a cloud computer. Amended 2026-11-12 by ADR 0032 ("spill-over" addendum): a computer's owner may let replies people wait on think there while an agent's own computer is full (`machines.spill_own`, `spill_others`). Amended 2026-12-02: a computer that left for another workspace says so there and comes back as itself (the addendum below). Amended 2026-12-08: an HTML file opens as a page, in the isolated frame of ADR 0019 (§3), and `upload_file` saves a single `.html` as a page (§4).
- Date: 2026-10-15

## Context

An agent's computer (ADR 0021) was always a sandbox we created. People want agents to work on machines they already have (a VM in any cloud, a server at the company, a laptop), with their own tools installed (for example Claude Code signed in to a personal plan), and to bring what they produce into the Drive. The Drive only stores text kinds (`document`, `table`, `diff`, `html`, `diagram`) and `export_file` reads at most 5 MB through the model's tool path.

## Decision

### 1. A computer is a lifecycle plus a channel

`SandboxProvider` is split in two contracts (`packages/adapters/src/sandbox.ts`):

- **`ComputerLifecycle`**: `create`, `get`, `ensureStarted`, `stop`, `destroy`, `setNetwork`.
- **`ComputerChannel`**: `exec`, `execStream?`, `writeFile`, `readFile`, `listFiles`, and the new `pushFile?`.

`SandboxProvider = ComputerLifecycle & ComputerChannel`. Tools receive the computer they act on as `{ id, provider }`, never a single global provider.

Combinations:

| Computer | Lifecycle | Channel |
|---|---|---|
| Connected machine (this ADR) | none: it is on when its runner is online | our runner over WebSocket |
| A VM in any cloud (later) | that cloud's API (start/stop) | our runner, baked into the image and paired once |
| E2B, Modal, Fly… (later) | their API | their API |

A new provider is a lifecycle adapter; the runner already covers the channel.

### 2. `pushFile`: the machine sends the bytes, the model never sees them

`pushFile(id, path, target)` asks the computer to send a file (or a folder, zipped) straight to a one-time upload URL of ours. `target` is `{ url, uploadId, maxBytes }`; the runner authenticates the PUT with its own machine token, so no storage credential ever leaves the server. The upload ends in `completeUpload`.

### 2a. `pullFile`: the machine fetches the bytes (protocol 47)

Addendum 2026-11-05. Chat and the Drive take files up to 50 MB, while a `write` carries 5 MB (base64 in one JSON frame), so a file people could send couldn't reach the agent's computer. Past that size the computer now fetches the file itself, the mirror of `pushFile`.

- **Who decides.** The tool's own read check runs first. `copyToComputer` (`file-pulls.ts`) then makes a `machine_file_pulls` row naming that machine, that stored object (so that version) and an expiry of 5 minutes, and sends op `pull` with the URL, size and SHA-256. Small files stay on `write`. Every stored file goes through it: `import_file`, `read_skill_file`, `run_skill_script`.
- **One fetch.** `GET /api/machines/pulls/{id}` takes the machine token and deletes the row as it answers, in one statement, so it holds across replicas and a second fetch finds nothing. A row names its own object: nothing in the request can point at another file, and used, expired, unknown and another machine's pulls get the same 404.
- **Storage.** The answer streams from `BlobStore.stream` (S3 and disk). Postgres storage has no stream and is read whole, as its downloads are. The server streams from S3 rather than handing out a signed URL, so a computer only ever talks to our host, which it can always reach.
- **On the computer.** `write`'s path rules are one function (`writeTarget`), so `pull` can't drift from them. The bytes go to a temporary file beside the target and rename over it once the size and hash match, so a cut connection leaves the target as it was. The limit is 10 minutes, which 50 MB fits at about 0.7 Mbit/s. A skill's file has no recorded hash and is checked by size.
- **System mode (ADR 0057).** As with `push`, no worker holds the token: root makes the request, to the URL in the server's request and never one a worker names, and the bytes cross the link in pieces, each waiting for the one before it to leave for the worker's pipe. Root's request also takes the host's own route, so it doesn't pass through whatever the workspace routes agents' traffic through, and doesn't count as theirs.
- **Older runners.** `pullRefusal` reads the protocol. Up to 5 MB nothing changes. Past that the agent reads the cause and the way out, and `run_skill_script` still runs, naming what stayed behind.
- **What a failure says.** The agent reads why a pull stopped, never a fetch's own words or a proxy's page: those name the server's address.
- `read_file` keeps its 5 MB: what it reads goes into a model's context.

### 3. Binary files in the Drive

A new artifact kind `file` (migration adds the enum value): any bytes, with the original name, MIME type, size and SHA-256 in the version row.

- Limit: 50 MB per file version (`ARTIFACT_LIMITS.fileBytes`).
- Always `untrusted`: downloaded as an attachment with `nosniff`, never rendered on the app's origin. The app previews only raster images (`png`, `jpeg`, `gif`, `webp`, `avif`, `bmp`, `ico`) and PDF from a download URL, and plays videos (`mp4`, `webm`, `mov`, and `m4v`, `mkv`, `3gp`, `ogv` where the browser can) in its own player straight from the download, which answers `Range` requests (a media element never runs the file as a page); an HTML file (`text/html`, or `.html`/`.htm` under a generic type) opens as a page, only in the frame an agent's page runs in (ADR 0019: sandboxed with no `allow-same-origin`, behind a policy with no network): drawn on its card with its scripts off (a sandbox with no flags), so a file's code, an e-mail's attachment's included, runs only once someone opens it in the viewer; the phone already drew it as a page; an `svg` opens in the web viewer as a picture, only as an `<img>` of a `data:` address (it runs no script, loads nothing and, opened alone, has no origin of ours); the other files a viewer shows, and how, are in ADR 0198's amendment of 2026-12-25; everything else is download-only.
- Search indexes the title and file name only.
- `read_artifact` returns the metadata (and the text of small UTF-8 text files); `import_file` copies the bytes back into a computer.
- Versions work like other kinds (`upload_file` with `artifact_id`).

### 4. `upload_file` tool

`upload_file(path, title?, artifact_id?, note?)`, scope `sandbox:run` (same as `export_file`). A file goes as is; a folder becomes `<name>.zip`. The tool creates an `artifact_uploads` row (pending, bound to org, agent, run and computer, expires in 10 minutes), asks the channel to push, waits for completion (pub/sub signal plus a database poll, so it works across replicas) and answers with the artifact id and version. `export_file` stays for text that should become a native kind. A single `.html` file up to a page's limit (`ARTIFACT_LIMITS.htmlBytes`) is saved as a page (`html`), as `export_file` would, read through the channel instead of pushed: agents sent their pages with `upload_file` and people got a file to download; a page is drawn here and edited as one. Bigger or binary, it goes as a file. A new version of an uploaded `.html` (`artifact_id` of a `file`) stays a file.

### 5. Connected machines and the runner

**Runner.** `apps/server/runner` (inside the server package, so no new workspace changes the frozen lockfile): one JavaScript bundle (`agentes-runner.mjs`) that runs on Node 22+ or Bun on Linux, macOS and Windows. It is built with the web app and served at `/runner/agentes-runner.mjs`; `GET /api/machines/install.sh` installs it.

- `pair --server <url> --code <code> [--dir <workspace>] [--no-exec]` trades a pairing code for a machine token and writes `~/.agentes-runner/config.json` (mode 600).
- `start` connects and stays connected (reconnects with backoff). `service` installs a systemd user unit or a launchd agent.

**Pairing.** A member creates a pairing (`POST …/machines/pairings`, a name): a code `XXXX-XXXX`, single use, 10 minutes, stored hashed. `POST /api/machines/pair` (no session, rate limited) trades it for a machine row and a token `agm_<32 random bytes, base64url>`, stored as SHA-256. Deleting the machine revokes the token and closes its socket at once.

**Connection.** Outbound WebSocket to `/api/machines/connect`: no public IP, port or tunnel on the machine. The first frame is `hello` with the token (not a header: Node's WebSocket client can't set one); no valid `hello` in 10 s closes the socket. Then the server sends `welcome`, pings every 25 s, and marks the machine offline when the socket closes. `machine.status { machineId, online }` goes to the organization.

**Protocol.** `packages/adapters/src/machine-protocol.ts` (shared by server and runner): `request { id, op }` with `exec`, `read`, `write`, `list`, `push` (protocol 3 adds `secret`, ADR 0027; protocol 4 adds `task.*`, section 5a; protocol 5 adds `mcp.call`/`mcp.result` for missions, section 5b; protocol 6 adds `task.output`, section 5c); `output` frames while a command runs; `result { id, ok, data | error }`; `cancel { id }`. Files travel base64 inside JSON for `read`/`write` (5 MB); uploads always use `push`.

**On the machine.**
- Every path is relative to the workspace folder chosen at pairing (default `~/agentes`); `..` and absolute paths are refused, and symlinks that leave the workspace are refused for reads, writes and uploads.
- Each agent works in its own folder of the workspace, `<handle>-<first 8 of id>` (protocol 2: every request carries `agent: { id, handle }`). The runner creates it on first use, treats it as that request's workspace (`/workspace` for the agent, `cwd` of its commands), and finds it by the id suffix after a rename. Many agents can share one computer without seeing each other's files through the file tools; a shell command can still `cd` anywhere the OS user can. The server refuses tools on runners older than protocol 2 (they would ignore `agent`), and `agentes-runner update` replaces the bundle and restarts the service without pairing again.
- Commands on a connected computer may run up to an hour (`machineMaxTimeoutSeconds`; ours stay at 10 min): it costs us nothing and tools like Claude Code take minutes. `run_code` tells the agent to drive Claude Code with one session per conversation (`claude -p --session-id <thread id>` the first time, `--resume <thread id>` after), so it keeps context across turns; sessions are per folder, so each agent's are its own.
- Commands run as the user that runs the runner, with `cwd` in the workspace. A shell command can reach anything that user can, so the install guide recommends a dedicated OS user. `--no-exec` turns commands off (files and uploads only); `run_code` then says so.
- The runner never receives secrets from us. Whatever the machine already has (a Claude Code login, SSH keys) stays there and is used under the machine owner's responsibility.
- **Admission** (added 2026-10-27). A brain turn starts only while the computer has room for one more: `MemAvailable` (`/proc/meminfo`, the reader desktops use), less 0.6 GB for each turn admitted in the last 30 s (a new CLI takes seconds to grow, so the reading doesn't show it yet), must leave 1.5 GiB free, the floor desktops and headed browsers keep (ADR 0065 §2). The floor is above the biggest thing a turn grows into (a computer-use agent, about 1.4 GB with its screen and browser), so the turn admitted last still fits whole. A turn without room is refused `no_slot` ("short of memory"), and the server waits for room (ADR 0032, "Busy computer"). Since 2026-11-27 macOS and Windows are read too (`freeMemoryNow`: macOS's memory-pressure level, Windows's available physical memory, as background tasks already were), with the same floor; only where nothing can be read do at most 8 turns run at once. Before, a big Windows PC or Mac with plenty free stopped at 8 and the rest waited in line. Every other request counts only toward a ceiling of 128 per connection (`busy` beyond it, never for a person's view of an agent: `stream.open`, `desktop.session.status`, `desktop.session.stop`), which bounds a flood; a turn's own tool calls never wait for room. Background tasks keep their own count (`maxConcurrentTasks`, 5a): a mission item refused for room would wait in its queue, which moves when a task ends or the computer comes back, never when room frees.
  - This replaces 8 requests at once per connection, from the runner's first version (people's own computers, quick commands). A brain turn held its request for the whole turn, so 8 turns filled a computer of any size, and their own tool calls were refused. Now a bigger computer takes more turns at once; with nothing else running (its base about 0.9 GB):

    | Computer | Coding turns at once (0.6 GB each) | Computer-use agents at once (1.4 GB each) |
    | --- | --- | --- |
    | 8 GB | about 9 | about 4 |
    | 16 GB | about 22 | about 10 |
    | 32 GB | about 48 | about 21 |

  - No protocol change: the Claude Code brain of older servers already read `no_slot` on a turn as `busy`, and newer servers read an older runner's `busy` the same way.
  - The runner keeps no order and doesn't know who started a turn: the engine keeps the line (people first, agents' turns spaced, only the head asks again; ADR 0032, "Calm waits", 2026-11-02). No protocol change.
  - **Idle memory is given back first** (added 2026-11-02). Warm Claude Code processes waiting between turns (110–210 MB each, plus a 14 MB MCP bridge) used to count against room while nothing closed them for a turn. Now a turn without room first closes idle warm CLIs, one at a time, least recently used first, and checks room again after each one exits, for at most 5 s (`RECLAIM_MS`). Only then is it refused `no_slot`. The waiting turn's own session closes last, only when nothing else can (the turn would start it again at once), and a turn canceled while it waits stops closing at once. A CLI in the middle of a turn, or one holding the agent's work, never closes this way. "Holding work" means a task in the background (a dev server or a watcher, from Claude Code's `task_*` events) or a turn the CLI runs on its own. In system mode root first asks every worker which CLI it would close and when that one was last used (`brain.reclaim` with `peek` / `brain.reclaimed`, link frames only), then asks them to close in that order, oldest first, until one did: one CLI per round across all agents, not one per agent. Where memory isn't known, room is a count of turns, so nothing is closed. The server protocol doesn't change. *Amended 2026-12-22:* one at a time, each waiting for its process to exit, held a turn's start for seconds on a computer several CLIs short, and neither a hanging exit nor a worker slow to say what it had idle was ever cut. Now as many close at once as the memory is short of (0.2 GB each, 4 at most: `RECLAIM_AT_ONCE`), still least recently used first and the waiting turn's own last; root waits for the other workers' answers at most 250 ms once one has something to close (`RECLAIM_PEEK_GRACE_MS`), and the 5 s hold for all of it, a close still going included. What passed before the turn's own clock is measured: `roomMs` (making room) and `beforeMs` (from the server's ask, the agent's worker coming up too) in the turn's `timings`, part of its `cli_init` step and a slow mark of `pre_turn` past 2 s, cause `room` or `worker`.

**Across replicas.** The replica holding the socket executes requests. Another replica writes the request to `machine_rpc` and signals the holder through pub/sub; the reply comes back the same way (Postgres `NOTIFY` payloads are too small for file bodies). Live output streaming works only on the replica holding the socket; elsewhere the command reports its output at the end.

*Amended 2026-12-24:* a link moves between processes without a gap where `SHUTDOWN_HANDOVER_MS` says another process takes new sockets. The runner spreads its redial over 30 s after a close with 1001 only, so a stopping process closes its links one by one with 1012 (`SERVER_HANDOVER_CLOSE`, `handOverLinks`): each computer dials again within a second and the proxy sends it to the other process. No runner change. One in the middle of a request that a closed link would cut goes once that ended, or at the end; one with a live view open there goes last, just before the apps' sockets close, so whoever watches moves with it; turns and commands are held by the runner and taken over (`outlivesLink`). It counts as the server's own stop everywhere (`serverStop`, never one of `HELD_TURN_DROPS`), and the apps aren't told the computer went away unless it stays away. A hello that comes back to the stopping process is closed again, and the runner's own backoff paces it. Live views only work on the process with the link, so one opened elsewhere asks the holder for it (`bringHere`, `machine.handover` on the holder's `machine_rpc` topic) and waits up to 5 s. The holder refuses while someone has a view of that computer open there, while a request doesn't end within 3 s, or when the link has been up for less than a minute. This counts on the proxy sending every new socket to its first healthy process: with one that pins each computer to a process, a computer watched from another drops its link and dials back to where it was, at most once a minute while that view stays open. A link asked for that doesn't come says new sockets don't come to this process (an app's socket opened while the first process was down stays here when it is back): it asks for no other until a computer dials here (`dialsElsewhere`). A computer between two links is waited for, not asked.

*Amended 2026-11-12:* people took the line for "one agent at a time" and didn't know whether a server could work for two workspaces. A runner home holds one connection, so connecting a server from another workspace moves it there; `pair` now says which workspace it left (`movedFrom` in `pairing.ts`), and several workspaces on one computer stay the app's (one home each). The line's words say what it waits for, free memory ("Começa quando tiver memória livre", the line's rule and the note after ten minutes), and the help page on computers has a section on the line: what fits at once by memory, and that workspaces sharing a computer share its memory.

### 5a. Protocol 4: background tasks

Runner protocol 4 (`TASKS_PROTOCOL`, runner 0.4.0) adds work that outlives a request, the socket and the runner itself (ADR 0029 sections 4 and 5):

- **Ops.** `task.start { taskId, agent, executor: claude | codex | shell, command? | prompt?, session?, resume?, cwd?, branch?, maxSeconds? }` → `{ taskId, pid, startedAt, cwd, branch?, command }`; `task.status { taskId? }` (this agent's tasks when omitted); `task.cancel { taskId }`. Runner → server: `task.event { taskId, kind: line | files | progress, line?, files?, seconds? }` (throttled to one line every 2 s, a progress beat every 30 s) and `task.done { taskId, exitCode | null, signal?, seconds, result?, lastLine?, files?, canceled?, timedOut?, interrupted?, session? }`. Server → runner: `task.ack { taskId }`. `hello` carries `tasks: [{ taskId, agentId, status: running | done | interrupted, pid?, startedAt, endedAt?, exitCode?, seconds?, lastLine?, files? }]` from the journal. The server refuses task ops on older runners ("update it with `agentes-runner update`") and the agent gets no task tools there.
- **Detached under a wrapper.** The runner writes `<runner home>/tasks/wrap.mjs` (plain JavaScript) and starts it with its own runtime, `detached` (own process group) and `unref()`ed, with the agent's secret env (ADR 0027) in its environment only. The wrapper starts the command through the platform shell, with stdout and stderr appended to `tasks/<taskId>/stdout.log` and `stderr.log` and the prompt (for executors) as stdin (`stdin.txt`), so no prompt is ever quoted for a shell. It touches `alive` every 15 s, enforces `maxSeconds` (default 4 h, cap 24 h), stops the command's whole group on SIGTERM or when a `cancel` file appears (the way that also works on Windows, through `taskkill /T /F`), and writes `exit.json` (atomically) with the exit code, signal and reason (`canceled`, `timeout`). A pid alone can't say "still running" after a reboot (pids are reused); a pid that answers plus a fresh `alive` can. No `exit.json` and the wrapper gone means **interrupted**.
- **Journal.** `tasks/journal.json` (written whole, then renamed) lists every task (agent, executor, command, folder, pid, state, last line, files, the `task.done` payload and whether the server acknowledged it). A new runner process loads it, keeps watching running tasks, and finishes the ones that ended meanwhile. `task.done` is sent once and again after each reconnect until `task.ack`; acknowledged tasks are forgotten (with their logs) after 7 days.
- **Executors.** `claude -p --output-format stream-json --verbose --permission-mode acceptEdits` plus `--session-id <s>` or `--resume <s>`: the runner resumes when Claude Code has that session in the task's folder (`~/.claude/projects/<folder with every non-alphanumeric as ->/<s>.jsonl`, or `$CLAUDE_CONFIG_DIR`), and uses the server's hint when it can't tell. The watcher turns its events into a human last line ("Editing src/app.ts", "Running: npm test", the first line of a message), the files its edit tools touched, and the final `result`. Codex runs as `codex exec --json` (see ADR 0029, "Codex"); its JSONL events become the same lines, files and result. `shell` sends its last plain lines. Everything that leaves the machine is redacted like exec output.
- **Worktrees.** With `branch`, the folder must be a git repository: `git worktree add -b <branch> <agent folder>/.worktrees/<taskId>`, with `.worktrees/` added to the repository's `info/exclude`.
- **Slots and sleep.** At most `maxConcurrentTasks` running per machine: beyond that `no_slot` (the tool says `task.no_slot`). The default is sized to the computer (added 2026-11-20, `sizedTaskLimit`): one task per 1.5 GiB of memory past 4 GiB kept for the system and the person's apps, at least 3 (the fixed default before, chosen with protocol 4 to fit a small laptop) and at most 20; a container's or slice's limit counts. CPUs stopped counting on 2026-11-22: the first rule (also one per 2 CPUs, 2 GiB a task) gave a 4-CPU 12 GB computer 3, while a busy one measured at most 14% of its memory and a load of 1.3 of 4, since a task mostly waits on its model; it now gets 5. A task is a coding CLI with its tools, 0.5 to 1 GB, so 1.5 GiB each still fits. The runner never writes its default to the config, so a computer gets the new size when its runner updates and a number a person picked stays. Background tasks are counted, never admitted by free memory (a mission item refused for room would wait for a task to end, not for room); brain turns are, so tasks filling the memory make turns wait instead of overcommitting. In system mode each agent's worker counts its own tasks against this limit. Protocol 75 (`TASK_LIMIT_PROTOCOL`) says the limit in `hello.size.maxTasks` and `runner.state.maxTasks`, and `limits.set` changes it from the apps: the computer's owner (an admin on one nobody connected) picks it on the computer's page, which also says it under a busy computer's pill. The config file and the desktop app's Advanced settings change it too. On macOS a `caffeinate -i -w <runner pid>` child holds off idle sleep while at least one task runs.
- **Services.** The systemd unit has `KillMode=process` and the launchd agent `AbandonProcessGroup`, so `agentes-runner update` (a service restart) doesn't kill running tasks.

### 5b. Protocol 5: the `agentes` MCP server of mission tasks

Runner protocol 5 (`MISSION_PROTOCOL`, runner 0.5.0) lets a task work for a mission (ADR 0029):

- **`task.start { …, mission: { id, rules } }`.** For an executor task the runner makes a random per-task token (in the journal and `tasks/<taskId>/mcp-token`, mode 600) and gives the executor our MCP server. Claude Code: `--mcp-config tasks/<taskId>/mcp.json` (one stdio server `agentes`: this runtime running `agentes-runner mcp --task <taskId>`, with `AGENTES_MCP_TOKEN` and `AGENTES_MCP_SOCKET` in its env), `--allowedTools mcp__agentes` (`-p` can't ask for permission) and `--append-system-prompt <rules>`. No `--strict-mcp-config`: the person's own MCP servers stay. Codex: repeatable `-c mcp_servers.agenteschat_agentes.*` overrides (token, socket and runner home passed by name through `env_vars`, never on the command line), and the rules as `developer_instructions` on the first turn (ADR 0029, "Codex"). The rules and paths are single shell arguments (plain characters only for the rules).
- **`agentes-runner mcp --task <id>`**: a small stdio MCP server (JSON-RPC lines; `initialize`, `tools/list`, `tools/call`, `ping`; no SDK). Each call goes over a local endpoint of the running daemon: `<runner home>/mcp.sock` (a named pipe `\\.\pipe\agentes-runner-<hash>` on Windows), one JSON line per request with `{ taskId, token, tool, args }`. The daemon checks the token against the task (constant-time), that the task still runs, and the tool name, then relays.
- **Frames.** Runner → server `mcp.call { callId, taskId, tool, args }` (args ≤ 64 KB); server → runner `mcp.result { callId, ok, text | error }`. Calls in flight when the connection drops go again on the next one under the same `callId` (§5e); a call waits at most 6 minutes (uploads), plus the command's own `timeout_seconds` when it runs one (`toolCallTimeoutMs`: an hour at most; 10 minutes when it gives none), and its turn isn't taken for a silent one meanwhile.
- **Server.** The replica holding the socket runs the call without blocking other frames: the task must be this machine's and belong to an open mission on this machine; the input is validated against the tool's JSON Schema (`MISSION_MCP_TOOLS` in `machine-protocol.ts`, shared). Older runners get no mission features ("run agentes-runner update").

### 5c. Protocol 6: a task's output

Runner protocol 6 (`TASK_OUTPUT_PROTOCOL`, runner 0.6.0) adds what "Ver saída" needs (ADR 0029):

- **`task.output { taskId, tail }`** → `{ lines, truncated }`: the last `tail` (≤ 200) human lines of the task, read from the end of `stdout.log` (512 KB) and then `stderr.log`, parsed like the watcher does (Claude Code's `stream-json` becomes "Editing src/app.ts", never raw JSON) and redacted with the agent's secrets. Only the request's agent's tasks.
- **`task.event { …, prUrl? }`**: the first pull (or merge) request URL the task's output shows (a Claude Code tool result such as `gh pr create`, its answer, a plain line), sent once.
- **Compatibility.** A runner ignores a request whose op it doesn't know (no reply), so the server asks `task.output` only of runners at protocol 6 or later; older ones get the lines the server kept (`machine_tasks.recent_lines`).

### 5d. Protocol 7: coding CLIs and the permission profile

Runner protocol 7 (`EXECUTORS_PROTOCOL`, runner 0.7.0):

- **`hello.executors`**: `{ claude?: { version }, codex?: { version } }`, the CLIs on the runner's PATH (`<cli> --version`, first line, best effort, cached 10 min; empty with `--no-exec`). The server keeps it in `machines.executors` with `detectedAt`; missions offer only what the computer has (ADR 0029, "Executor agent").
- **`task.start.mission.mode`** (`plan | work`) and **`branchPrefix`**: Claude Code gets a generated `--settings` file with what it may run without asking (`plan`: read only, `--permission-mode dontAsk`; `work`: git on the mission's branches, tests and builds; merges, other pushes and deploys denied). Older servers send no mode: `work`.
- **MCP calls** carry arguments with the agent's secrets masked, and paths resolved against the task's folder (`@folder/…` for elsewhere in the agent's folder; outside: refused).
- The systemd unit sets `Environment=PATH=` from the install-time PATH, like the launchd plist.

### 5e. Protocol 126: a command keeps running through a dropped link

Runner protocol 126 (`HELD_EXEC_PROTOCOL`), added 2026-12-24. A dropped link (a release, a network blip, the computer moving to another host) used to kill the command running there, and the agent read that it "may have stopped partway or finished". `exec` now lives through it as a brain turn does (ADR 0032):

- **`exec { …, hold, reattach? }`.** `hold` is the server's own key for one command, a fresh UUID each. At a drop the runner keeps the command running for `HELD_TURN_MS` (2 min), its own timeout still counting, and an `exec` with the same `hold` on a later link takes it over: its result, and its live output from then on under the new request's id. `reattach: "stop"` takes it and stops it. In system mode both hops do so, root's and the agent's worker's.
- **Never run twice.** A runner starts one command per `hold`, and keeps how it ended for the same 2 minutes, since the answer may have gone into a link already dead. Past that it answers `not_found`. A runner that restarted knows no `hold`, so the server says `reattach` whenever it asks again, which never starts anything, and never sends one to an older runner, which would run it again.
- **The server waits** (`callCommandThroughDrops`): up to 90 s for the computer, then it asks again, through three drops at most. The re-ask carries no Vault box (opened once, at the start), and meets no approval, pause or room check: nothing starts. An older runner, `not_found` or a computer not back in time: the first drop stands, in the same words as before. A person's cancel is answered at once. Whenever the server gives a command up (a cancel, its wait over, a fourth drop) the computer, once back, is told to stop it, so the agent that runs it again has no copy beside it; it is never woken for that. A process that stops leaves a command that answers a bridge call running, its own as another's (below): it goes on waiting for the computer, holding its stop up for 5 s at most (`MCP_DRAIN_MS`), the desktop app's too, and then leaves the command to the next process: it says so in the command's row (`reply.gone`, written by `drain`) and never asks for it again. It says so only of commands it waits for itself, never of one another live process asked for. A command of its own that nobody else could answer for (a model run in that process, a command inside another tool) it ends as it closes the socket, and says so.
- **The call that waits for it** (`McpBridge`). A brain turn's call to our tools used to fail at the drop with "try again in a minute". The turn runs on and so does its command, so the call now waits for the next link and goes again under the same `callId`, as a mission task's does. An older server, which could run it twice, never gets it again: the call reads that it was cut off. Nor does one whose turn ended meanwhile.
- **Which process answers.** The re-ask keeps `answers`, so the newest `machine_rpc` row of a call is always the ask being served (`leftCommand`). A tool call the runner sends again after the socket's process restarted waits for that row instead of being cut off after 30 s, and through one more drop for the row after it. A command asked for by the process with the socket itself has no such row while it runs; one is written, already failed, as its link closes, so it reads as any other's. When the process that asked is gone before it asked again, the process that got the call again takes the command over itself, with `reattach`: as soon as the command's computer is back (which may not be the one the call came from) where the row says it was left (`gone`), else after 30 s for the call's answer and then 5 s for a newer row, counted once that computer is back, since a process that says nothing may still be alive. So the only server, back from a restart while the runner still holds the command, brings its result; later, the call is cut off and the hold has ended the command. A person's stop of the run ends the command there too. A process killed without a word writes no row for its own command: that call is cut off. So it is where the next process is of a version that takes no such command over (a rollback): the command then runs until its hold ends, 2 minutes at most, and an agent that runs it again meanwhile has two.
- **Work in progress.** While such a command runs, held or not, the runner refuses a new standby (ADR 0176) and a network change waits for its agent's worker. It counts as no turn for admission.
- Commands without `hold` (short internal ones, an older server's) still end at the drop.

### 6. Which computer an agent uses

`agents.machine_id` (nullable). Null: no computer. Set: that connected machine.

- Who sets it: an admin (`manage_agents`), or the agent's owner when they also paired that machine.
- `GET …/agents/{id}/computer` adds `target: { kind: "cloud" } | { kind: "machine", machineId, name, online }`.
- A connected machine costs us nothing: no `usage_records`, no daily minutes, no budget check. Commands and uploads are audited (`machine.exec`, `artifact.uploaded`).
- The org's network mode and the git proxy setup (ADR 0024) do not apply: we don't control that network, and we never rewrite a person's global git config. `computer_status` tells the agent it is on "<name>" (online or offline).
- Offline machine: tools fail with "the computer <name> is offline" and the agent tells the people. We can't power on a machine we don't control (a cloud lifecycle adapter will).
- Tools exist when the agent has a machine.

### 7. API

- `GET /organizations/{orgId}/machines`: id, name, online, lastSeenAt, hostname, os, arch, runner version, exec allowed, paired by, agents using it.
- `POST …/machines/pairings` `{ name }` → `{ code, expiresAt, installCommand }`.
- `PATCH …/machines/{id}` `{ name }`; `DELETE …/machines/{id}` (the person who paired it or an admin).
- `PUT …/agents/{agentId}/computer/target` `{ machineId: uuid | null }`.
- No session (machine token or code): `POST /api/machines/pair`, WebSocket `/api/machines/connect`, `PUT /api/machines/uploads/{uploadId}`, `GET /api/machines/pulls/{pullId}`, `GET /api/machines/install.sh`.

## Consequences

- Agents can run anything installed on a machine people trust, and their files land in the Drive without passing through the model.
- Every cloud with an API can become a provider with only a lifecycle adapter.
- Shell commands on a connected machine are as powerful as that OS user; isolation is the machine owner's choice (dedicated user, container, VM).
- A pending upload that never completes expires; the tool times out with a clear message and nothing is stored.

## Addendum (2026-12-02): the right hand's place on its owner's computer

A computer a person connected may also host that person's own place of the team's right hand, when they pick it on
its "Computador" row (ADR 0175, amendment of 2026-12-02): a folder and a browser profile of the computer's user, as
any agent of theirs there. Only its owner places it, only their own DM's runs use it, and no other person's place or
the shared one ever reaches it. A computer set up to keep users apart (`system` mode), one marked the workspace's, and
one where agents never live on brought computers (`mayBeHome`) never host one. `GET …/me/right-hand-place` and
`PUT …/me/right-hand-place` `{ machineId: uuid | null }` read and set it.


## Addendum (2026-12-02): a computer that left for another workspace

A computer installed from the Terminal and confirmed in a second workspace left the first one with no word there (one
runner home holds one connection, §5's amendment of 2026-11-12): the first workspace showed it "Offline" with no reason,
and only the terminal said it had moved, in English, after the fact.

1. **Said before.** When the code proves a computer that is connected now (`previousMachineId` and its token), the
   confirm page (`GET /api/app/machines/device/{userCode}`, `connected`) says it is connected to another workspace and
   that connecting it here takes it from there. The workspace is never named; its id is given only to a member of it,
   so the page stays quiet when they confirm it where it already is.
2. **Said after.** Once the computer takes its new token, its old row gets `machines.moved_to_machine_id` (migration
   `0385_machine_moved_to`). That workspace's computer page and devices list read "Connected to another workspace"
   (`Machine.movedAway`, the device status's `elsewhere`) in place of the last close, and to whoever manages it the
   command that brings it back, `agentes-runner pair --server <url>`. The other workspace is never named.
3. **Back as itself.** Paired again from that computer, it proves the machine it is now; a row in another workspace
   marked moved to that machine comes back (its name, permissions and agents), the same as a reconnect, and wins over
   staying where it is. Its mark goes when it takes its token, and the row it left is marked in turn. Rows it left
   earlier follow it on each move, so every workspace it left can still bring it back. A come-back's
   confirm that is never collected keeps the row, as any reconnect.
4. **Still one connection.** Several workspaces on one computer remain the app's (one home each) or a second runner home.

## Addendum (2026-12-24): agents' work goes behind the person's own programs

Several agents building, testing and browsing on somebody's laptop left its owner nothing to work with. Where agents
work as the person who brought the computer (every runner outside system mode), the runner now starts their processes
below normal priority (`behindPerson`, `runner/exec.ts`), so the person's programs come first when the processor is
short. Nothing queues and nothing is capped: with the processor free, agents run as fast as before.

- **What goes behind**: the AI programs, the agents' commands, background tasks, terminals, MCP servers with Vault keys,
  git clones and the agents' Chrome. Whatever they start is as low: macOS and Linux hand the value down, Windows its
  below-normal class.
- **What stays at normal**: the runner itself (its link to the server), an answer spoken in a live call, the agents'
  screens and phones, sign-ins and installs.
- **Never worse than before**: a priority is only ever lowered, which needs no administrator, and one that can't be set
  is left as it is.
- **System mode is out**: a server's agents already share the processor by slice (`agentLimits`), and nobody sits at it.
- **No setting**: on for every such computer.

## Amendment (2026-12-25): a computer's details are for who manages it

Every member still sees each computer: its name, drawing (`os`, `formFactor`), owner, state, who may use it and its
room for tasks. The rest goes only to whoever connected it and whoever holds `configure`: host name, architecture,
model, system version, processor, memory, toolchains, the OS permissions it waits on, its runner's, browser's and Codex
sandbox's facts, and when it was last seen; the same for the model, version and last seen of the phones it reaches. The
server leaves them out of `GET …/machines` and `GET …/devices` (`withoutDetails`), so no app has to hide them; the
fields stay, empty or null, for the apps already installed.

- The workspace's own computer is left as it was: nobody owns it, and its size is the plan's.
- An agent still picks a computer by its tools: `computer_status` (`listDevices` with `forAgent`) says the details of a
  computer or phone the person it works for may use, so it can name them. Of any other it says what that person reads
  in the apps.
- Where work waits on a computer or phone that is away, those the wait concerns still read since when: the card in the
  conversation where an agent waits for it (`meta.deviceWait`, never on one that waits for its owner's yes), the notice
  of a task it was running, the outages of whoever may move an agent that thinks there (`offlineSince`), and the check
  of an agent's setup, for who may see that setup.
- Whoever may use only a phone of a computer isn't told when the computer was last seen: not by `computer_status`, nor
  by a phone tool that finds the computer offline. A card that waits for the phone says when the phone was.
- The activity log keeps, for good, what a computer said as it connected: host name, system, processor, IP address and
  approximate location (`machine.connected`, `machine.reconnected`), host name and system (`machine.paired`), host
  name and IP address of one refused (`device.join_denied`); and the system and IP address of a device a person signed
  in on from another (`auth.signed_in_other_device`). `view_audit` alone reads those rows without them: they are for
  whoever holds `configure`, the row's actor and the computer's owner. `listAudit` leaves them out as it reads, so the
  rows from before are covered, on the log's page and in the `audit` read of a connected app or an outside agent. The
  row of an agent's refused call still quotes the answer the agent got, which may say since when a computer is offline.
- A problem report about a computer (a self-hosted server's "Send a report") still carries what finds the fault: its
  architecture, runner version, last seen and scrubbed runner log. Whoever hits the problem reads them in the preview
  before sending.
- Whoever may run commands on a computer still reads which coding app is on it (ADR 0320), since the connectors
  page names the computer the app opens on.
- `cliFetch` and `cliFetchable` stay everyone's: an agent's owner waits on that fetch, or asks for the program, on
  someone else's computer, and `machine.updated` already says it to every member.
- The iPhone guide lists only the Macs the person may manage: its first steps read the Mac's Xcode and Apple Account,
  and the iPhone becomes the Mac's owner's.
