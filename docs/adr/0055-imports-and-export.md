# 0055. Imports from other apps, and our own export, through one bundle

- Status: Accepted (2026-10-21). Addendum 2026-10-31: an old id handle still reaches its agent. Addendum 2026-11-12: private repositories through the workspace's GitHub
- Date: 2026-10-21
- Extends: ADR 0020 (skills), ADR 0016 (connectors), ADR 0017 (context items), ADR 0019 (SSRF guard)
- Out of scope for now: chat history, a CLI, a scan of `~/.openclaw` / `~/.hermes` on a connected computer, the Manus API, rollback
- Amended 2026-10-31: §8, the agents' own files into the Drive
- Amended 2026-12-25: an agent's department comes with it

## Context

The first import brought only the agent persona from OpenMausBot and OpenBot, in onboarding: the browser parsed the files and the page called `POST …/agents` once per agent. Everything else the files carry (skills, rooms, routines, memory) was listed as "left out", and re-running after a reload hit "@x is already taken".

The people we want to bring in keep their agents in files: OpenClaw and Hermes workspaces (`SOUL.md`, `AGENTS.md`, `MEMORY.md`, `memory/*.md`, `skills/*/SKILL.md`, `cron/jobs.json`), Claw packages (`CLAW.md`), Hermes distributions (`distribution.yaml`), Paperclip companies (`COMPANY.md`, `agents/*/AGENTS.md`), OpenMausBot packages and OpenBot tenant packages. A move between our own editions (self-host ↔ Cloud) needs the same thing in the other direction.

## Decision

### 1. One bundle for every source

Every source is parsed into a `MigrationBundle` (`packages/client/src/api/types.ts`, mirrored in `packages/engine/src/imports.ts` and validated by zod at the route):

```
{ format: "agenteschat.bundle", version: 1,
  source: { app, ref, name, files },
  agents[{ key, name, handle, role, instructions, model, appearance, skills[] }],
  skills[{ key, markdown }],            // the whole SKILL.md
  channels[{ key, name, topic, agents[{ key, autoReply }] }],
  routines[{ key, name, agent, prompt, channel, trigger: {cron, timezone} | {rule} | {at} }],
  notes[{ key, agent, kind, title?, content }],
  todo[{ kind, label, url?, agents[] }], leftOut[{ kind, label }] }
```

- Parsers stay pure and run where the person is (their browser), which also unpacks a dropped folder or a `.zip`, `.tar`, `.tar.gz` or `.tgz` archive (`apps/web/src/lib/import/archive.ts`: paths that leave the archive are refused, links never followed, sizes capped, key and sign-in files listed but never read). The server receives the normalized bundle, which is what will be created, never the raw files (the agents' own files, when the person keeps them, go to the Drive one by one: §8).
- `source.app` + `source.ref` name the package (`openmausbot` + the package id; `agenteschat` + the org id). A source with no id of its own uses the dropped folder's or link's name, else its agents' keys, never the files' content, so an edited package or a fresh export of the same one updates what the earlier import made. Keys are the source's own ids: they link items to each other and tell a later import what it made.
- A GitHub link is still read by the backend (§5); the browser parses what comes back.

### 2. Plan, then apply

`POST /api/app/organizations/{orgId}/imports` with `{ bundle, dryRun, pick?, enableSkills? }` returns `{ items }`, one per picked item, in dependency order (skills, agents, channels, routines, notes):

- `create`;
- `unchanged`: an earlier import of this package made it, it is still there and the item's hash is the same;
- `update`: made by an earlier import, still there, hash changed (a channel also when an agent it lists arrives now: only that agent joins);
- `skip` with a reason: `exists`, `model_not_in_catalog`, `invalid_skill`, `schedule_unsupported`, `schedule_in_past`, `secret_like`, `agent_not_picked`, `channel_not_picked`, `invalid`, `failed`.

On a create or update, `reason` is a note: `model_not_in_catalog` (the workspace's default model instead), `exists` (an existing public channel the agents join). `trimmed` names fields cut to our limits; `renamedTo` the handle an agent gets when it isn't the bundle's (taken, or an id).

`planImport` is pure: it compares the bundle with `loadImportState` (the provenance rows of this package, every handle including archived agents and people, skill names including deleted ones, channel names). A dry run writes nothing.

Applying goes through the same functions as the app, in that order, one `try/catch` per item: `saveSkill`; `createAgent` (or `updateAgent`) and `setAgentAppearance`; `createChannel`, `addChannelMember` with the auto-reply; `createRoutine` and `setRoutineActive(false)` in one transaction (or `updateRoutine`); `addContextItemByPerson` (or `editContextItem`). A provenance row is written as soon as each item exists. One audit entry, `import.applied`, has the counts. Messages are never written (`insertMessageWithRuns` would start runs).

One apply creates or updates at most 200 items (`import.too_many_items`). A big import is applied in chunks of `pick`, in the plan's order; each call is short (the server cuts a request with no answer after 120 s, `idleTimeout` in `start.ts`) and safe to repeat, because what an earlier chunk made counts as there.

### 3. Provenance

`import_items (org_id, source_app, source_ref, kind, key, target_id, hash, adopted, created_by_user_id, …)`, unique on `(org_id, created_by_user_id, source_app, source_ref, kind, key)`, cascade on the organization.

- Rows belong to the person who imported. Many packages have generic ids (OpenClaw's default agent `main`, a folder named `.openclaw` or `.hermes`), so someone else's package lands as new items with the next free handles, never as updates to what another person brought. The cost: when two admins import the same team package, the second gets copies, which the preview shows as new.

- Matching by name alone breaks once a handle got a suffix (`scout` → `scout-2`); the table finds it.
- It is what tells an update which rows it may touch: only what the import made. Something with the same name that it didn't make is never changed.
- `adopted`: a channel that already existed, which the import only joined its agents to. A future rollback must never delete it.
- Known limit: if the process dies between creating an item and writing its row, a re-run sees a name it didn't make (`exists`, or a suffixed handle).
- `GET /api/app/organizations/{orgId}/imports` reads it back as what the workspace brought, one entry per source package with how many of each kind came (adopted channels left out), admins only (`importedSources`). The onboarding's import step, passed already with no file in hand (the page opened again), opens on it instead of an empty picker.

### 4. Rules

- **Permission:** `manage_agents` for the whole import, dry runs included (admins).
- **Handles:** the bundle's, unless it is an id another app gave its agent (`agent-e9665a97-c8d5-…`, OpenBot.run's): then one from the name, as an agent made here gets it (`Otávio Ofertas` → `otavioofertas`); an agent still named "New agent" (or by its id) takes it from its role, else from the first sentence of its instructions, else `newagent`. The bundle keeps the id, so the hash of an earlier import of the same file still matches. Taken by an agent or a person the import didn't make → the next free one (`scout-2`). Either way `renamedTo` says the handle it gets. The handles someone chose come before the ones made from names, so a name never takes a chosen handle, and they are given over every agent of the bundle, picked or not: unticking an agent never moves another's handle, and a chunk carries every agent.
- **Channels:** a public channel with the name → the imported agents join it; its topic is never changed. A private channel or an archived one with the name → `exists` (agents never join a private channel through an import, also not one an earlier import made and someone made private since). After creation the topic belongs to the people in it: the hash leaves it out.
- **Skills:** land off for every agent unless their `skill:key` is in `enableSkills`, and never become defaults for new agents; a skill the import made and someone deleted comes back the same way (its old assignments off). A name held by a skill the import didn't make → `exists` (saving would write a new version over it).
- **Routines:** always land paused; an update keeps them on or off as the person left them. A one-off (`at`, or the picker's `once`) becomes a one-time rule, so it still fires once when turned on. A zone the source leaves out is the importer's, then the workspace's. A routine posts where its agent is: it joins its channel with auto-reply off if it isn't there yet. A channel target that isn't coming → `channel_not_picked`; `null` posts in the importer's DM with the agent.
- **Secrets:** `looksLikeSecret` on every text field (name, role, instructions, SKILL.md, topic, prompt, note) → `secret_like`, never stored. The browser scrubs too, but a hand-made bundle doesn't, so the server's patterns are the ones that count.
- **Models:** outside our catalog → the default model of the agents route, reported. The model is chosen when the agent is created here (onboarding picks one the workspace's key runs): an update never changes it, and the hash leaves it out.
- **Limits:** our create limits (name 80, role 200, instructions 50,000, channel 80, topic 500, routine name 120, prompt 10,000, note title 300 and content 8,000); longer text is cut and reported. The route caps the request at 32 MB and 200 agents, 300 skills, 300 channels, 1,000 routines and 5,000 notes.
- **Dependencies:** an item whose agent (or channel) isn't coming → `agent_not_picked` (or `channel_not_picked`). A repeated key → `invalid`.
- **Notes** are stored as the importer's (high trust, human evidence), agent-scoped or workspace-wide. A note later merged or archived by memory upkeep still counts as there. The judge that keeps "you may skip approvals" text out of memory isn't asked per imported note (a model call each); such text can't grant anything, permissions only come from scopes and approvals.

### 5. GitHub links

`POST …/agent-imports/github` reads one file, or a folder with one recursive trees request (`git/trees/{ref}?recursive=1`) and then the allowlisted files only, relative to the linked folder, in this order when the caps cut: its own Markdown/JSON/YAML, `agents/` (one level of folders), `skills/` and `.agents/skills/` (Markdown up to four folders deep), `cron/jobs.json`, then `memory/` and `memories/` (newest first). Files where other apps keep keys and sign-ins (`.env*`, `auth.json`, `auth-profiles.json`, `credentials.*`, `secrets.*`, `mcp-oauth*`, `mcp-tokens*`, `cursor-session.json`) and symbolic links are never read. Caps: 200 files, 8 MB in all, 4 MB a file (the parser's limit); what doesn't fit comes back in `skipped`, not read. A truncated tree is refused. Every request keeps the SSRF guard, no redirects and 15 s.

A private repository (addendum 2026-11-12): when the public read answers 404 and github.com doesn't show the repository, it is read through the workspace's GitHub, as a skill's link is (ADR 0156): the GitHub App's token for that repository, else the GitHub connection's, one archive download (50 MB), the same allowlist, limits and exclusions applied to its files. Tokens never leave the server. Only who edits any agent (`manage_agents`) reads through them; when none reads it the answer is `github.repo_missing` with the connection's state, and the import screens offer "Conectar o GitHub" to who manages connectors, then read the link again. A repository github.com shows keeps the plain refusal (the link's file, folder or ref is missing).

### 6. Our own export

`GET …/export` (admins) downloads this workspace as a bundle (`source.app: "agenteschat"`, `ref`: the org id):

- agents (look, the skills they have on), skills as SKILL.md (frontmatter written back with `Bun.YAML`), public channels with their agents and auto-reply, scheduled routines with their target channel or DM, and memory: active, high trust, verified, undisputed facts, preferences, decisions, notes and lessons, workspace-wide or of an exported agent, learned only where everyone can read (public channels), most relevant first, up to the import limit;
- left out, listed: routines with event or mail triggers or another target, and skill files other than SKILL.md;
- never: credentials, connections and their tokens, OAuth clients, computers, sandboxes, secrets, budgets, runs, usage, audit, messages, private channels and what was learned in them.

Imported into another workspace it comes back the same (the round trip is tested); `#general` is joined, not made. Importing a newer export of the same workspace updates what the previous one made, when the same person imports it (§3).

### 7. SKILL.md frontmatter

The frontmatter is read with Bun's own YAML parser (`Bun.YAML`, in the pinned Bun 1.3.1: no new dependency), so nested maps (`metadata.openclaw`, `metadata.hermes`), block scalars and lists survive into the skill's metadata. Many published skills aren't valid YAML (`description: Use when: …`): they keep the old line reading. When YAML reads `name` or `description` as something other than text (`Yes`, `1.0`), the text as written wins. Aliases that expand past 10,000 values are refused as YAML.

### 8. The agents' own files, into the Drive

Some exports carry what the agents made, not only how they are set up: OpenBot.run's `agents/<key>/files/` (both formats; `INSTRUCTIONS.md` there is still the agent's instructions), an OpenClaw workspace (whatever it has besides the files the parser reads, its `skills/` and `.agents/`), and a Claw package's `workspace.files`. Hermes, Paperclip, OpenMausBot, OpenBot (CopilotKit) and our own export carry none: chat logs and package files are not the agents' work.

- The parser names an agent's folder (`Draft.filesIn`, the deepest folder wins when one is inside another) or single files (`Draft.fileAt`); `parsePackage` returns those files beside the bundle, never in it, and they leave "Outros arquivos". Each keeps its size and a way to read its bytes later: the picked `File`, the zip entry, or a slice of the tar (a `.tar.gz` is unpacked again the first time one of its files is read, only up to where the last file kept ends; a zip entry's inflating stops as soon as it passes its declared size, so a small entry that inflates to gigabytes is refused, not built).
- Set aside, with the reason the person sees: credential stores by their path inside the agent's folder (`isSecretFile` in `@agenteschat/ui/names`, the same rule the server applies: env files, keys like `.pem`/`.p8`/`.ppk`, `.netrc`, `.pgpass`, `kubeconfig`, data files named for tokens or cookies such as `cookies.txt`, and notes that are a list of logins such as `passwords.md`; never a document only because its name has such a word, like `password-policy.pdf`, nor a `.key` deck) and files of any type with a key in them (a private key's header anywhere in the bytes; a key by its format, or one set as `name: value`/`NAME=value` in what reads as text, never a placeholder like `YOUR_API_KEY` or code like `get_token()`: `holdsKey` here, `holdsSecret` on the server; memory's own check, `looksLikeSecret`, is unchanged), system and tool files the reader dropped (`.DS_Store`, `__MACOSX`, `Thumbs.db`, `desktop.ini`, `.git`, `node_modules`, `__pycache__`, `.venv`/`venv`, `site-packages`, `.cache`, `.next`, `.tox`: `readImportFiles` returns their paths as `junk`), files over the Drive's 50 MB, and files with no bytes to read (a link). Every key file held back is named in "O que não vem junto" before Importar.
- The preview shows each agent's folder (`Drive › <name>`), how many files and how big, with **Copiar os arquivos para o Drive** on (off past 500 files, saying why), and says the whole workspace sees the folder. After each apply, the browser sends the files of the agents that apply brought (as the preview shows them coming, each agent once, so a retry after a failure sends the ones it brought) one per request, four at a time, to `POST …/imports/files` (`copyImportedFile`): the apply never waits for them, the report shows the progress and asks to keep the page open (the browser asks before closing it while the copy runs; importing again finishes what an interrupted copy left), a toast says when it's done, and **Tentar de novo** sends the ones that failed. No outbox job: the bytes are in the browser, so a server job would first need one big upload of the archive; a request per file stays under the Drive's own limit and the 120 s idle cut. This departs from the request for an outbox on big imports and waits for the owner's approval.
- On the server each file lands as `<agent's name>/<path>` (a long path keeps its end, in the 200-character title), in the Drive (no channel: the whole workspace sees it), made by the agent, so its page lists it, with the importer in the audit and the first version's note ("Trazido do OpenBot.run"). The Drive has no folders: the title is the folder, and the author is how the Drive already groups an agent's files. A file the agent already has at that path (outside the trash, the title trimmed as the Drive stores it, whatever its folder is named now) stays as it was and comes back `exists`: importing again never overwrites, and picks up what an interrupted copy left. Refused: a credential store, by its name or by what it holds (`import.secret_file`), and a path with `..` (`import.file_path`). The Drive's limits apply as to any upload: 50 MB a file (413), the workspace's storage and daily uploads (409 `storage.full`, `storage.daily_full`: the files not sent yet stay behind with that reason). Who may import (`create_agents`), into an agent their own import brought (its `import_items` row); someone who manages agents, into any (404 otherwise, so nothing is credited to someone else's agent).
- Each agent whose files are in the Drive keeps one note in its memory, in the importer's language ("Seus arquivos do OpenBot.run estão em Drive › Scout."), applied as one more import item of the same package (`<agent>/drive-files`), so a second import finds it unchanged.
- Known limits: two imports copying the same name at the same moment can both land (the title is no unique key); renaming the agent later doesn't move its folder; two live agents with the same name share a folder name in the Drive (each keeps its own files, by author). Zip names not flagged UTF-8 that don't read as UTF-8 are read as CP850 (Western Europe's Windows).

## Consequences

- One apply path for every source: a new source is a parser that fills the bundle, plus fixtures.
- Re-running is safe and picks up where it stopped; the plan says what would change before anything does.
- An update overwrites what the import made with the source's version (instructions, routine prompts, notes). The plan shows it as `update`, and the person can leave it unchecked.
- Importing into the same workspace makes copies (suffixed handles); restoring by id is not covered.

## Later

- **Chat history** (Slack-like sources): a bulk insert that skips `message.posted`, past-month partitions created first (ADR 0009), UUIDv7 at the historic time, authors in `meta`, no reflection during the import.
- **A CLI** (`agentes migrate --from … --out bundle.json`, MIT, no dependencies) once scripting or agents kept in git asks for it; writing from it needs a sign-in the app API doesn't have.
- **A runner scan** of `~/.openclaw*` and `~/.hermes` on a connected computer, read-only and confirmed by its owner, preferring their own redacted `--json` CLIs.
- **The Manus API**.
- **Rollback** of what an import made (the table already says what that is, and never adopted channels).

## Addendum (2026-10-31): an old id handle still reaches its agent

Migration 0132 gave imported agents a handle from their names instead of the other app's id cut to 32 characters (`agent-e9665a97-c8d5-423f-ae59-25`). What was written before still cites the old one: routines' instructions, memory items, older messages, other agents' notes. Mentions, `tell_agent` and `ask_agent` resolve by the exact handle, so those hand-offs reached nobody, and rewriting what people and agents wrote was not an option.

The old handle is read again from what the import kept (`import_items.key`, cut to 32 characters as the import did), never stored: `currentHandles` gives the agent's handle now for a handle that holds the start of a UUID, unless an agent has that handle as its own; with two imports of the same file, the first holds it. Everything that resolves a handle goes through it: a message's mentions and the addressee check, `ask_agent`, `tell_agent`, and the tools that take an agent's handle (setup, calendar participants, an issue's assignee, adding an agent to a channel, `list_routines`, a proposal to teammates through `agentsByHandle`'s `rowOf`). A run whose instructions, brief, notes or conversation cite an old handle reads "# Renamed agents" with the handle it has now, next to "# Archived agents". Only a handle that looks like an id costs a query. The apps still draw such a mention as plain text.

## Addendum (2026-11-01): skills arrive on, routines arrive active

Imported skills now arrive on for the agents that had them, and imported routines arrive active, with their next run set as when someone makes one by hand. `enableSkills` is gone from the request (an old client that still sends it is ignored). A skill is turned on only where the agent or the skill is new in that apply, so a re-import never turns back on what someone turned off. Routines still count against an agent's active-routine cap: one past it arrives paused instead, with the note `too_many_routines` on its create, and the report says how many did. An MCP connection to set up is named by its server (else its host), without the host and header names, since the name reads inside that sentence. The preview no longer says that skills arrive off or routines paused, and it no longer lists what doesn't come along; what to set up afterwards reads as one line each ("Ada usa o HubSpot. Conectar"). The rules for skills and routines in §4 above are superseded by this.

## Addendum (2026-11-10): another app's reply asks for every agent and never makes one twice

Two things people hit bringing agents from another app with `EXPORT_PROMPT`: the bot exported only itself, and asking a second time made the same agent again.

- The request now opens by asking for all of the person's agents in one file, not only the one in the chat, and says an export with only that one is wrong when there are others. An agent the bot can't read is still listed, with its name, its role and empty instructions.
- Every reply from one app is one package: `source.ref` is the app (`grok-bot`), not the `ref` the model writes, which changes from one export to the next and made each reply a new package. Our own export keeps `agenteschat:<org>`. The cost: two accounts of one app, imported by the same person, share a package, and the preview shows the second as updates.
- A reply's keys are a model's guesses too, so the parser gives its own: an agent goes by its name (two with one name keep the model's key after it), a routine by its agent and name, a note by what it says. Channels, routines, notes and to-dos may name an agent by key, handle or name; with a single agent, any name means it.
- An agent that comes back with no instructions never clears what an earlier import brought (`unchanged`): each bot's reply fills in what it can read.
- Replies imported before this were kept as `<app>:<the model's ref>`. `loadImportState` reads those rows as the app's package too, so asking again updates what they made.

## Addendum (2026-11-10): the onboarding's team step brings the agents (§3, §4)

The onboarding no longer sends a person who has agents elsewhere to Settings › Import after it ends: its team step asks first whether they have agents in another app, and brings them there (ADR 0162, amended 2026-11-10). The step uses the same flow as the import page: an app that answers `EXPORT_PROMPT` is asked from the step, a file or a folder goes through the picker, the preview shows what was found and applying it makes the team. Agents brought there arrive with no model (`model: null`), so they take the new agent's default and think with the AI connected in the next step: a model kept from the other app (§4) could be one the workspace never connects. A step that brought no agent goes on as if the person had none.

## Addendum (2026-11-16): a command reads the app on the person's computer (§1, §4, Later)

Five of the sources keep their agents on the person's own computer, and bringing them meant finding each app's export (or dragging a hidden folder). Asking the app's agent to recreate everything through our MCP server loses fidelity there: it retypes instructions, can't read its teammates' memories and carries no files. So the import reads the app where it is, with a command, and the file it writes goes through the same import as any other.

1. **`agentes-runner migrate`** (`apps/server/runner/migrate/`; the "CLI" of Later, as a runner subcommand, so it ships in the bundle every server already serves). `--from openbot|openmausbot|hermes|openclaw|paperclip`, `--out FOLDER`, `--no-files`, `--data FOLDER`, `--company NAME`, `--json`. It only reads, writes one `.zip` (`agentes-chat-import-<app>.zip`, stored, no ZIP64, written to `.part` and renamed) and sends nothing: there is no endpoint for it and no sign-in, the person drops the file on the import screen. On a terminal it asks which app (when several are there) and where to save; without one it asks nothing, takes the Downloads folder, and with `--json` prints one document, a failure included. Exit codes: 0 written, 1 unreadable, 2 a wrong command line, 3 nothing to bring.
2. **What each app's file is**: always a format the import page already reads, so the parsers stay the only place that knows the formats.
   - OpenBot.run: its own `openbot-instance-transfer` v1, built from the app's database (`openbot.db` in its data folder, kept in WAL mode: a copy of it and its log is read, in a temporary folder only the person can open and removed at the end, with the runtime's SQLite, else the `sqlite3` command; the app's own files are never written) and each agent's workspace: agents, scheduled and one-time routines with on or off, memories, the skill folders the app doesn't manage, channels with their memories and routines, workspace files. A database without the agents table is refused with where the app's own export is.
   - Hermes and OpenClaw: their folder (`~/.hermes`, `~/.openclaw`, or `HERMES_HOME`, `OPENCLAW_STATE_DIR`), only the files the parsers read plus, for OpenClaw, the workspaces.
   - OpenMausBot and Paperclip keep their teams behind a server of their own: the command runs the export their own command line documents (`openmausbot team export`, `paperclipai company export`) against the app on this computer. That command must already be installed; nothing is fetched to run it.
3. **Keys never leave.** Credential stores are skipped by name (`isSecretFile`), links are never followed, system folders are skipped as the import page skips them, a file over the Drive's 50 MB stays, and one export carries at most 20,000 files and 1.8 GB (under the page's own limits); what stayed is counted and said. Settings files that can hold a key (`config.yaml`, `mcp.json`, `openclaw.json`, `cron/jobs.json`) are written with every value whose name says it is one emptied, and a user and password taken out of addresses. From OpenBot an MCP server comes as its name and, for an http one, its origin; a webhook routine as its name. The import page still scrubs and refuses secrets as before: this is on top.
4. **`/migrate.sh` and `/migrate.ps1`** (`apps/server/runner/migrate-script.ts`, served at the root like `/i/<code>`): run the command once from a temporary folder and remove it. Nothing is installed and the computer isn't connected. The runner bundle is the one the server serves, run by the computer's Bun or Node.js 22+, else by the Bun the installer pins, its download checked against the same SHA-256.
5. **The import screen** (web): picking OpenBot.run, OpenMausBot, Hermes, OpenClaw or Paperclip opens a sheet instead of steps. It shows a request to paste in a coding assistant (`migratePrompt`, `packages/client/src/lib/import/computer.ts`: ask where to save, run the command with `--json`, say what it found), or the command itself for who prefers it, for a POSIX shell or PowerShell; then a place to drop the file. Once dropped it shows who is coming and what to set up afterwards, applies, and shows the arrival with the files' copy. The reading, plan and apply are the flow's own, so closing the sheet leaves the same import on the page, with its full preview. On top, a crossing (`JourneyScene`): the team waits in a desert, walks while the person looks at what comes, and is in a green land once it is made. The phone keeps its steps as they were: the command runs on a computer.
7. **Every source has that sheet** (`ImportSheet.tsx`): the page holds only the cards and an "I have a file or link" button, whose sheet has the drop zone, the folder picker and the paste field the page used to hold (a file dropped anywhere on the page opens it, already reading). Grok Bot, any other AI app and (offered, not the default) ChatGPT dots show the app's own steps to connect this server's MCP, numbered, then the request, and wait for the agents it makes, listing them as they arrive; "I'd rather paste the request" switches to the export request and its answer, which is ChatGPT dots' default. agentes.chat says where the other workspace's file is downloaded (that workspace one click away when it's on this server). Whatever is read goes on the same way: who is coming, then the arrival. The apps on the computer take no MCP there: the command brings more, and word for word.
6. **A routine that was off arrives off** (`BundleRoutine.paused`, superseding the 2026-11-01 addendum for that case only): only when it is made, and left out of the hash, so on or off stays the person's afterwards. OpenBot's files say it (`active`); the same parser now also leaves archived channels behind, brings the server's shared skills (`sharedSkills`), and lists webhook routines and workflows as what to set up again.

Known limits: OpenBot's database is read as its tables are today (a version that moves them is refused, with the app's own export as the way); a company or team is read only while its app runs; `~/OpenBot/Shared` and chat history don't come.

## Addendum (2026-11-16): everything an app has comes, and the person picks it a step at a time (§1, §2)

Supersedes the end of the previous addendum's 6 (webhook routines and workflows listed to set up again) and its 3 for a webhook routine (now its name and request come too).

1. **A routine a webhook started** comes as a routine with an address of its own (`BundleTrigger` `{ webhook: true }`, ADR 0106), plus a to-do (`webhook`: "the routine X, of Y, gets a new address here") linking to the routines: the other app's address and secret belong to it and never come. **A pull request opened on GitHub** comes as the event routine (`{ event: "github.pr_opened" }`), with "connect GitHub" to do; until the workspace's GitHub webhook delivers, the routine says it needs it, as any event routine does. The import passes the server's hook settings to the routine it makes.
2. **A workflow** (steps on a canvas a trigger starts) has no match here: a routine is one agent and one request, and no routine starts another (ADR 0053). So the whole workflow becomes the request of a routine of its first agent (else the team's first), written step by step: another agent's step is asked of that agent ("Ask @otto: …"), a model step is the agent's own, a condition reads "if the answer to … is yes, go on; otherwise …" (what a "no" leads to indented under it), an approval is asked of the person in charge in the chat, and an output says where the answer goes (the channel, which becomes the routine's channel; the person; the Drive; GitHub). Its trigger is the routine's when: a schedule, its own address, or a pull request opened (only in the repositories it named, the request says). One started by hand, or by something with no match here (a message, a chat app, another GitHub event, a schedule we can't read), becomes a skill of that agent, which runs when someone asks; the skill says how it started there. Posting to a chat app and the other app's files stay out of the request and are listed. The request's words are in the person's language (`ParseOptions.say`, `onboarding.import.say`); without them only the values are written.
3. **Handing a routine's answer to another agent** is a sentence at the end of that routine's request ("When you finish, pass your answer to @otto: …").
4. **OpenBot's library** (`local-skills`, the latest revision of each zipped skill, not the app's own) comes as shared skills, on for nobody. Its **messaging connections** (WhatsApp, Telegram, Slack, Discord) come by name only and are listed: there is nothing to connect them to here.
5. **What each workflow became and whom a routine hands its answer to** go beside the bundle (`parsePackage().workflows`, `.passes`), for the sheet; they are never sent.
6. **The sheet chooses in steps** (`ImportChoice.tsx`): who comes; what comes with them, a row per kind with a box for the whole kind and its list a tap away (pushed in the sheet, with Back); the workflows, each with what it becomes and its steps behind its arrow; then what to set up afterwards, what doesn't come, and the button ("Bring 3 agents and 16 more items"). Every row is a title and a line under it. The crossing walks a little with each step (`JourneyScene`'s `at`). Nothing is made before that button; closing the sheet leaves the page's full preview, as before.

## Addendum (2026-11-17): an app on the computer lists its ways, the command first (§1)

Supersedes the last sentence of the first 2026-11-16 addendum's 7 ("The apps on the computer take no MCP there"). The command brings the most, but it needs a coding assistant or a terminal, and someone who has neither still has the app's own agent, which can make the agents here through MCP or write down what it knows.

1. **The sheet of an app on the computer opens on its ways** (`computerPaths`, `packages/client/src/lib/import/flow.ts`; `PathList` in `ImportSheet.tsx`), each a row with what it brings and what it needs on its line: the command (marked as the most complete: it alone brings files and workflows), connecting the app to this server's MCP (only where the app takes MCP and apps on the internet reach this server, as for any other source), and asking one of the app's agents, in a chat, for the export request's answer (where the app has a chat to ask in). A line under them says the app's keys, passwords and sessions come by none of them.
2. **A row opens that way's steps**, with Back to the list: the command and its drop zone as before; the app's MCP steps, the request, and the wait for the agents it makes; or the export request, then the file it makes or its answer pasted. The way picked stays on the card (`ImportFlowState.methods`) when the sheet closes and opens again.
3. **Paperclip** takes no MCP and has no chat to ask in, so the command is its only way and its sheet opens on it, with no list and no Back. While it isn't known yet whether this server is reachable, an app that takes MCP shows a spinner instead of a list that would change under the person.

## Addendum (2026-11-28): the export brings routines asked in a DM, the right hand, and says why the rest stays

Supersedes "routines with event or mail triggers or another target" in what the export leaves out, and ADR 0137's "left out of exports".

1. **A routine asked in a conversation** (`target` `conversation`, what an agent makes when a person asks it in its DM) comes like one aimed at the DM: `channel` null, so it posts in the importer's DM with its agent. Asked in a thread of a public channel that comes, it posts in that channel. A reminder (it mentions one person) stays.
2. **A routine that is off is exported off** (`paused`), so it arrives off.
3. **The right hand comes, marked** (`BundleAgent.builtin` `right_hand`), with its routines and memory. An import never makes one: that agent's row reads `unchanged` with the importing workspace's own right hand as its target, and what the bundle gives it (routines, notes) lands there. Its name, look and model stay as they are there.
4. **Each item left out carries why** (`leftOut[].reason`, a code): `private_or_archived_channel`, `reminder`, `widget`, `drive_file`, `mail_trigger`, `webhook_trigger`, `event_trigger`, `no_schedule`, `skill_file`. Event and webhook routines still stay: an address or a connected app belongs to the workspace that has it.

## Addendum (2026-12-02): OpenMausBot's routines arrive paused, its approval modes, working folders and MCP servers

1. **Every OpenMausBot routine arrives paused** (package, team file and Grok Bot reply), as OpenMausBot's own file imports do, superseding the 2026-11-01 addendum for this source. An update still keeps it on or off as the person left it.
2. **How much an agent asks comes from the source's approval mode** (`BundleAgent.approvals`): `ask` becomes `always`; `edits` and `auto` follow the workspace (no own level); `full` becomes `never`, and only from the team file (`openmausbot team export`, the person's own export: a package can only say `ask` or `auto`). It is set when the agent is made, never by a later import, and left out of the agent's hash like the model. The server sets `never` only for who manages agents (`manage_agents`); for anyone else the agent follows the workspace and its row says the source never asked. `always` lands for anyone who may import, since a file may make an agent stricter, never wider: when the importer doesn't manage agents the import writes it after `createAgent`, which leaves the level to who does. The plan's agent item says the level it gets (`ImportItemResult.approvals`).
3. **The working folder** (`cwd`) becomes a to-do of a new kind, `computer` ("give the agent access to /work/room on its computer"), linking to the computers. We keep no start folder per agent; reaching another folder stays a grant the person approves on the computer (ADR 0036 §8).
4. **MCP servers by name only.** `agentes-runner migrate --from openmausbot` also reads `mcpServers` in OpenMausBot's `config.json` (`$OMB_DATA_DIR`, else `~/.openmausbot`) and zips `openmausbot/mcp-servers.json` beside the team file: each enabled server's name, a URL one's origin, and the names of a command one's variables. Never a command or its arguments, a variable's value, a header, an address's path or query, or a sign-in; the raw file is never zipped. On the page a URL server becomes a connection to-do, as a package's do, and a command server a `computer` to-do ("uses the MCP server notes (NOTES_TOKEN) on its computer"). Which agents need a server comes from each bot's tool selection (`mcp:SERVER:…` selectors, `docs/tool-selection.md`); with no selection, every agent. A team file dropped by hand has no list, so the servers its selections name become the same to-dos. `migrate` is downloaded from the server on every run, so this ships with the server, no runner protocol change.

## Addendum (2026-12-25): an agent's department comes with it

1. **The bundle names it** (`BundleAgent.department`, ADR 0083's groups by name). Our export writes each agent's, OpenMausBot's package and team file give their team's name, and the export request asks other apps for the team or department each agent is in.
2. **It lands only for a new agent, and only for who manages agents**, as moving one does. It goes to the workspace's department of that name, whatever its case, else to one made with every agent of the import that names it. Two departments here with that name can't be told apart, so the agent goes to neither. A later import never moves an agent, and the name is left out of its hash like the model. A workspace already at its limit of departments still gets the agents, in none, and the plan doesn't name one. Each agent goes in as soon as it is made: a run cut short and repeated finds it unchanged, and would leave it out.
3. **The plan says which one** (`ImportItemResult.department`, written as the workspace writes it), and each agent's row shows it before anything is made.

## Addendum (2026-12-25): the export brings the wiki and the Drive

Supersedes "Hermes, Paperclip, OpenMausBot, OpenBot (CopilotKit) and our own export carry none" in §8 for our own export.

1. **`GET …/export/zip`** (who may export, §6) is what the web app downloads: `agentes-chat.json` (the bundle, as `GET …/export` still gives it for apps that ask for that), `wiki/` (a Markdown file per page, in its folders, named by its title, which the wiki's own import reads back as the page's title) and `drive/` (every file as it downloads alone, in its folders). It is written as it is sent (`zipStream`), with no limit of size or number.
2. **Only what everyone in the workspace sees**, as with private channels: open wiki pages, and files shared with the whole workspace or in a public channel that isn't archived. A page or a file limited to some people stays, even when the person exporting sees it, as does any file of a private channel or a direct message not shared with everyone. Limited pages are listed in `leftOut` (kind `page`, reason `limited_page`). Who may edit a page, and which agents read it, don't keep it out: everyone reads it. Each page and file is checked again as the archive reaches it, and so is that the person is still in the workspace: when they aren't, the archive breaks off.
3. **A folder nested past what a computer extracts** (`DRIVE_ZIP_LIMITS.folderPath`) isn't kept: its files go in the folder around it. A Drive download refuses there; an export never does.
4. **A file whose bytes can't be had is named, not fatal.** A Drive download breaks off there (ADR 0019), and the person can pick the others. An export has nothing to pick, and a bucket whose key was revoked would refuse it forever. So the file stays out, whatever the reason, and `missing-files.txt`, written last and only then, lists each one in the person's language: the archive never looks whole when it isn't. One that fails halfway through its bytes still breaks the archive off, as what was sent can't be taken back.
5. **At most 6 an hour per workspace**, for those who may export. The app asks with `check=1` first, so a refusal is said on the screen and never saved as a file.
6. **An import of that zip**, or of the folder it was extracted to, reads `agentes-chat.json` alone, before any limit on the archive's size or on what it holds: the wiki and the files never come in with it. The wiki's own import takes the `wiki` folder.

## Addendum (2026-12-25): imported agents start private

No bundle says who talks to an agent, so each new one answers only who imports it (ADR 0085, addendum "a new agent
starts private"), and the preview says so. Importing again leaves who talks to an agent as people set it here.
