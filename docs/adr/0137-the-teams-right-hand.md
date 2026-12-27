# 0137. The team's right hand

- Status: Accepted; §6 and §7 amended 2026-11-06 by ADR 0079 §7 (built: engine, server, the shared client, the web and the phone app); amended 2026-11-03 (§5, a person alone with the team; §4 and §6 written as decided); amended 2026-11-04 (§8, agents act on agentes.chat through their tools, never by signing in to it); amended 2026-11-04 (§4, it starts everything a person does in the app, as cards); amended 2026-11-04 (§1, §4 and §7: it thinks with a person's plan through Claude Code or OpenCode, locked down and checked before each turn; then through Codex and Cursor too, the owner accepting their residual risk); amended 2026-11-04 (§4: through Grok Build too, checked on its `init` like Claude Code, ADR 0142); amended 2026-11-04 (§4: through the Antigravity CLI too, as an agent with no tool of its own, checked on its `init` and every step, ADR 0143); amended 2026-11-04 (§9, "Semana da equipe": a weekly card in each admin's DM, from stored data); amended 2026-11-04 (§10: the team set up from three questions, one team card, team templates); amended 2026-11-04 (§4: the team map's drag posts its settings card, ADR 0148); amended 2026-11-05 (§11, each person's own AI); amended 2026-11-06 (§12, it reads the Drive and the wiki for the person); amended 2026-11-06 (§13, the one you talk to: it sees the team and hands work on); amended 2026-11-11 (§4: a teammate's skills on its settings card); amended 2026-11-12 (§4: every agent asks for its own settings on the same card, always a click); amended 2026-11-12 (§4, §12, §13: it has a normal agent's tools); amended 2026-11-12 (§1, §4, §13: a computer of its own, a seat per person, ADR 0175); amended 2026-11-12 (§11: a routine or widget a person set up thinks with that person's AI); amended 2026-11-23 (§2, §5: the router may pick it in a channel); amended 2026-12-02 (§4, §13: its "Computador" row picks where each person's own place is, as any agent's, ADR 0175); §5 amended 2026-11-23 by ADR 0095 (in a channel with a responsible agent, that agent takes the pick for a person alone with the agents)
- Date: 2026-11-03
- Supersedes: the team's coordinator (a switch that made one agent take what the router gave nobody)
- Amends: ADR 0081 (one-click Criar and Criar e testar on the right hand's cards), ADR 0092 §5 (a teammate's settings, on the right hand's card)
- Extends: ADR 0053 (who is behind a run), ADR 0061 and 0129 (action cards applied as whoever clicks), ADR 0085 (an agent's audience by roles), ADR 0074 (the router)
- Code: db `packages/db/src/schema/agents.ts` (`agents.builtin`, index `agents_one_right_hand`, migration `right_hand`), `schema/context.ts` (`proposal_target` `agent_settings`, `context_proposals.settings`, `requested_by_user_id`, `asked_at`, migration `right_hand_settings`); engine `right-hand.ts` (`ensureRightHand`, `ensureRightHands`, `followOwner`, `RIGHT_HAND_GRANTS`, `RIGHT_HAND_EDITABLE`, `refuseRightHand`, `rightHandReaches`), `right-hand-prompt.ts` (`rightHandPrompt`), `settings-proposals.ts` (`SETTING_GROUP`, `settingLines`, `applySettings`, `revertSettings`), `context/proposals.ts` (`askProposal`), `agent-proposals.ts` (`askAgentProposal`, `first_task`, superseded cards), `setup-tools.ts` (`propose_settings_change`, `request_settings_change`, `offer_approvals`, `propose_member_changes`, `offer_open_page`, `APP_PAGES`, the card cap), `card-via.ts` (`cardVia`), `skills.ts` (`importSkillFromUrl`, `importPickedSkills` with `forAgentId`), `agents.ts` (`unarchiveAgent`), `router.ts`, `organizations.ts`, `exports.ts`; on a plan (2026-11-04): db `agents.plan_for_others` (migration `right_hand_plans`), engine `right-hand.ts` (`thinkingAgent`, `scrubRightHandReply`, `rightHandPlanRefusal`, `rightHandNoAiReason`, `RIGHT_HAND_TURN`), `brains/select.ts` (`resolveBrain`, `mayFallBack`), `brains/claude-code.ts`, `brain-settings.ts` (`settingsAgent`), `ai-status.ts`, `no-ai.ts`, `executor.ts` (`brainUnavailable`), `machines.ts` (`machineAgents`), adapters `LOCKED_BRAIN_PROTOCOL`, runner `brain.ts` (`brainProfileLaunch("chat")`, `ClaudeProcess.lock`), `mcp.ts` (`CHAT_DENIED_TOOLS`, `chatToolsBreach`), `brain-opencode.ts` (`OPENCODE_CHAT_PERMISSION`, `opencodeToolsBreach`), `brain-codex.ts` (`CODEX_CHAT_OFF`, `CODEX_CHAT_CONFIG`, `codexChatBreach`, `chatFolder`), `brain-cursor.ts` (`CURSOR_CHAT_PERMISSIONS`, `cursorChatBreach`), `handlers.ts`, engine `tool-detail.ts` (`scrubSignIns`), `right-hand-prompt.ts` ("# Your tools"), engine `brains/codex.ts` (the chat gate), `email.ts` (`queuePlanOpenedEmail`), client `lib/no-ai.ts` (`planLine`); each person's own AI (2026-11-05): db `right_hand_brains` (migration `right_hand_brains`), engine `right-hand.ts` (`personalBrain`, `withPersonalBrain`, `rightHandPerson`), `brain-settings.ts` (`BrainScope`, `personalView`, `setPersonalBrain`), `machines.ts` (`machineAgents`, `accounts`), runner `keepAccount`, client `lib/right-hand.ts` (`rightHandFallback`); server `routes/app/agents.ts`, `routes/app/memory.ts` (`POST …/proposals/{id}/ask`, `POST …/agent-proposals/{messageId}/ask`); client `api/context.ts` (`CardVia`), `lib/app-pages.ts`, `lib/action-cards.ts` (`memberRowDone`), `lib/right-hand.ts` (`isRightHand`, `rightHandOf`, `RIGHT_HAND_DEFAULT`, `finishOnboarding`, `createWorkspace`, `introCards`), `lib/proposals.ts` (`settingLineText`, `decidersOf`, `onlyKey`, `sentToText`); web `components/RightHandCards.tsx`, `RightHandIntro.tsx`, `RightHandSettings.tsx`, `Sidebar.tsx`, `pages/OnboardingPage.tsx`; phone `features/right-hand/*`, `features/chats/logic.ts` (`rightHandPin`), `features/onboarding/OnboardingFlow.tsx`

## Context

People asked for a way to build and run the team by talking: "I need someone to answer customers by email", "put this agent on a better model", "what isn't set up yet?". Everything that does it already existed as screens and as cards agents may post (ADR 0061, 0081, 0092, 0129), but no agent was there to start them, and every agent's cards went through a review screen first.

The team's coordinator tried a narrower fix: a switch that made one agent take the messages the router gave to nobody. It answered one complaint (a person alone with a new team got no answer to "bom dia!") with hidden routing nobody could see on a screen.

## Decision

### 1. One built-in agent per workspace

- It is an ordinary `agents` row marked `builtin = 'right_hand'`, with a unique partial index on `org_id`. DMs, runs, budget, the Model Gateway's accounting, cards, the profile and the phone work as for any agent. Jev stays the router and judge behind the scenes; Ada stays a ready-made agent.
- It is made with the workspace (`ensureRightHand` in `createOrganization`) and, for workspaces made before, by a backfill that runs off the boot path (`ensureRightHands`), so every workspace has it on the next load. No announcement is posted.
- Its name is **Lodi**, the same in every language. Its look is the product icon's agent, the icon's blue (`sky`) and the logo's eyes (`round`), wearing the headset, so a person who sees the app's icon and its avatar reads them as one character. The headset stays because without it the look is the one of an agent made from scratch or with no look of its own. Amended 2026-12-07: it was teal with happy eyes before, and a workspace's own that still had that look moved to the new one (migration `lodi_brand_look`), while a look a person chose stays. Admins may rename it and change its look. Its label stays fixed: "seu braço direito" (en "your right hand", localized as each language says it).
- It can't be archived or deleted (403 `agent.right_hand_permanent`). Only its name, handle, AI and model, budget, look and audience change (`RIGHT_HAND_EDITABLE`), and it is on no computer (`agents.machine_id` stays null: no computer tools, no desktop, no terminal as it). An import never makes one: the export carries it marked, and what it brings lands on the importing workspace's own (ADR 0055 addendum 2026-11-28), and out of the team counts and the invitation page.
- Amended 2026-11-04: its AI settings are any agent's: an API key of any provider (the model brain, as before) or a person's plan through any CLI the runner locks down for it: Claude's plan or a coding plan's key through Claude Code, OpenCode's, ChatGPT's through Codex and Cursor's (§4). On a plan it stores that brain and that plan's account (`brain_account_id`, never a computer's own sign-in), and its turns run as that CLI on the computer where the account is signed in (`thinkingAgent`: the Cloud workspace's always-on computer, or on a self-hosted server a computer someone connected). That computer lists it in its `agents` frame while it thinks there, so a computer where each agent is its own OS user lends it the sign-in; nothing else puts it on that computer, and every save of its AI sends the frames again, so the computer of a plan it left stops lending it even when the person saving never connected that computer. Only the account's owner gives their plan to it (`account.not_owner` otherwise); anyone who sets its AI may take it back to a key.
- **Codex and Cursor, an accepted risk** (the owner's decision, 2026-11-04). They were refused first (403 `brain.right_hand_plan`, now gone) for reasons checked on their CLIs, and those reasons still hold: neither says which tools a turn gets before it can use one (Codex 0.165's `exec --json` and app-server list none, and `codex debug prompt-input` with every feature that can be off still shows `exec` (a JavaScript sandbox with `apply_patch` and MCP resources in it), `wait`, `request_user_input` and the collaboration tools; Cursor's stream-json `init` documents no tool list), and both read their own sign-in from the account's folder, so a command of theirs could read that sign-in and print it. The owner accepted that: the people who could try it are the workspace's own, and with no malicious insider it doesn't happen. What is done instead is every mitigation the CLIs allow (§4): their tools switched off or denied as far as each documents, an instruction in its prompt, a kill at the first tool call that isn't our bridge's, and a scrub of every reply for sign-ins and keys. **The residual risk, plainly:** a determined insider could still get one command run (or one file read) before the runner sees its event and kills the process, and what that command does (send the sign-in out over the network, for one) is done by then; the scrub only keeps it out of the reply.
- "Atende outras pessoas" on a plan is its own switch (`agents.plan_for_others`, off when it moves onto a plan), never its audience: off, only the plan's owner's DM thinks with the plan and anyone else's run stops at once with one line (`plan_not_shared`); on, every DM within its audience does. It follows any agent's rule (ADR 0059 §5): the plan's owner chooses, an admin may override, and when someone else turns it on the plan's owner gets the same email (`planOpened`, `agent.plan_opened`, sent to the plan's owner through `thinkingAgent`). Each turn still acts as the person in that DM (§2), and each DM is its own CLI session, so it still keeps no memory across people.
- Its owner is the workspace's longest-standing owner who can still sign in, followed through role changes, people leaving and deleted accounts (`followOwner`).

### 2. One agent, a private DM per person, acting as that person

- Each person talks to it in their own DM. Every tool acts with the permissions of the person in that DM (`personBehindCall`, ADR 0053): a member's Lodi and an admin's Lodi are the same agent with different rights.
- Its prompt is read live on every run (`rightHandPrompt`): what the person behind it may and can't do, the team as they may see it (agents, models, apps, channels, routines, budgets), the setup checklist (no AI, an agent without one, no agent besides it, nobody invited, no app, no workspace context, no computer ready, an agent in no channel, a budget running out) and the card rules.
- It keeps no memory across people in v1: its memory tools are denied and its conversations are never reflected or learned from.
- It is in no channel. An @mention in any channel reaches it all the same (`rightHandReaches`, read by the mention lookups and `eligibleChannelAgents`), never in a DM between people, so the router never picks it and it posts nothing unless someone writes to it.

### 3. Who sees it and what admins set

- Everyone sees it by default. Admins narrow it through its audience by roles (ADR 0085). Outside its audience there is no row for the person. There is no off switch and no per-person hide in v1.
- Settings › Lodi (by its name and face, for `manage_agents`): name and look, AI and model (Automático, which starts it on the cheap tier), its own monthly budget (empty is the workspace's default), who may use it, the line that it can't be archived or deleted, and its audit log. Its agent page is the same short form; its instructions are the product's.

### 4. What it may do

Anything a person can do in the app, started as a card applied as whoever clicks (ADR 0129), checked against that person's permissions at the click, never when the card was written. The audit log records the person, `via` the right hand.

- **A new agent:** its `propose_agent` card reads **Criar** in one click, or **Criar e testar** when it carries a first task and the clicker is the person it is for (their DM with the new agent opens with the task in the composer, never sent for them: it would run with their permissions unread), plus Editar antes (Criar agente filled in) and Descartar. A newer card for the same agent puts the older one away (`superseded`). This amends ADR 0081 for the right hand's cards only: the card already shows everything the review screen would, and the click is still the person's. Other agents keep the review.
- **A teammate's settings:** `propose_settings_change` posts one card with a row per agent and decider: model, AI account, budget, owner, who talks to it, channels joined or left, reply mode, archive. Each row is decided by whoever may make that change on the agent's page (`manage_agents`; its owner too for its audience and channels; an AI account only by the account's owner, who must own the agent), applied through the page's own editors as them. A row made against a value that moved since is out of date ("Desatualizado", with Refazer). An applied row is a receipt with Undo (`agent.settings_changed`), which stops once someone changed it again; archive's Undo is `unarchiveAgent`. This amends ADR 0092 §5 for the right hand's card only.
- **Asking whoever may:** a person who can't decide a row (or create the agent) sends it with **Pedir a um admin** (`POST …/proposals/{id}/ask`, `POST …/agent-proposals/{messageId}/ask`). Each person who may decide it gets a waiting inbox entry (`change_request`), decided there; the asker's card reads whom it went to, then "Aplicado por …" or "Recusado por …" live (`proposal.decided`). Nothing is sent before they press it.
- **The rest exists already:** instructions, role and apps (`propose_instruction_change`, ADR 0092), creating a channel (direct, with Undo), routines, Connect AI, connecting an app and inviting people (ADR 0129 cards), archiving and deleting agents (§8). It may post up to 10 cards a turn, of every kind together; every other agent keeps 3, and none has the approvals, people or Abrir cards.
- **Approvals waiting for the person** (`offer_approvals`): one card listing what they may decide now, each approval drawn as the conversation draws it (its hold for high risk, Aprovar sempre where offered, Agora não asking why) and decided through the approvals path as whoever clicks. It never decides one itself.
- **People** (`propose_member_changes`): a row per person and change, making someone an owner or not (owners only, `manage_owners`), giving or taking roles (`manage_members`, only below the clicker's own) or removing them (`manage_members`, an owner only by an owner), applied with the members screen's own calls; removal opens the members screen's confirmation (what goes with them, then Remover). Inviting stays `offer_invites`.
- **Any other screen** (`offer_open_page`, a fixed list `APP_PAGES`): billing (the plan, Stripe's checkout and portal open there, for `manage_billing`; no money moves from the chat), deleting the workspace (owners: the email code, the typed name and the grace period) or one's account, one's password and sign-in, API keys and AI accounts, roles, the audit log, usage, computers, connectors, skills, storage, notifications, its own settings, import and export, approvals, routines, Drive, wiki, issues, calendar, an agent's page (memory, access, its own delete) and a channel. Its button opens that screen, which asks what it always asks and checks who may; a person who can't use it reads so. The phone opens its own screen where it has one, else the page on the website.
- **Keys, passwords and tokens** are still never typed in the chat: it posts the card whose button opens our dialog (`offer_connect_ai`, `offer_connect_app`, `offer_open_page` at the keys or the account).
- **Audited via it:** approvals decided and people changed from its cards carry the card's message (`via`, ignored unless that card names them), so the audit log reads them as the person, via the right hand, like every other card here.
- **Channels only through its cards:** it never puts an agent in a channel or takes one out by itself (`add_agent_to_channel` is denied to it): the channels rows of its settings card do it, decided like any other row. It can't be put in a channel or on a computer itself.
- **Its tools are fixed in code** (`RIGHT_HAND_GRANTS`): setup cards, reading context, reading the Drive and the wiki as the person behind the run (§12), routines and instruction proposals, without the memory tools, the web, apps, a computer, databases, writing files, mail, posting elsewhere or long work.
- **On a plan, the CLI gets those tools and nothing else** (amended 2026-11-04): the same `RIGHT_HAND_GRANTS` through our MCP bridge (the Tool Gateway lists and checks them per call, as for any computer brain), sent as the turn's `permissions.mode: "chat"` (`RIGHT_HAND_TURN`), which only a runner of `LOCKED_BRAIN_PROTOCOL` (41) gets: an older one reads any mode but `plan` as `work`, so its turn is `runner_outdated` (its DM says the computer's program needs an update) and nothing is sent. Every chat turn runs in the agent's own folder (Codex and Cursor: an empty folder of its own, `chatFolder`) whatever the request names, with no extra folders, no checkout prepared, none of the checkout's instructions and none of the agent's secrets in its environment.
  - **Claude Code** (flags checked against 2.1.318): `--tools ""` (none of its own tools), `--disallowedTools` every one of them too (`CHAT_DENIED_TOOLS`, ToolSearch, Workflow, ListAgents and ReportFindings included), `--strict-mcp-config` with only our bridge, `--allowedTools mcp__agentes`, `--permission-mode dontAsk` with no permission prompt tool, `--setting-sources ""`, `--disable-slash-commands`, `--no-chrome`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` and `ENABLE_CLAUDEAI_MCP_SERVERS=false`. The guard reads its `system` `init` line, which lists every tool the model gets and the MCP servers before the turn's first request comes back: anything but `mcp__agentes__…` and server `agentes`, or an `init` without the lists, or an answer before any `init`, kills the process at once and ends the turn with `tools_not_locked` (`chatToolsBreach`). On 2.1.318 the locked `init` lists `tools: []` plus our bridge's.
  - **OpenCode** (read in its source at 1.19.5): `OPENCODE_CONFIG_CONTENT` with only our MCP server and `permission` `{"*": "deny", "ag_*": "allow"}` (OpenCode leaves out of the model's request every tool whose last matching rule is a `*` deny, `session/llm/request.ts`, so a tool a new version adds is left out too), the turn's model as its default model, `run --agent build --pure` (no plugins but its own), no project config, the global config folder emptied before each turn, `~/.opencode` with settings refusing the turn, no autoupdate, no LSP downloads. The guard runs `opencode debug agent build --pure` first with the same environment and folder: it lists every built-in, plugin and custom tool with whether that agent gets it, through the same rules; any tool on but ours, a failed probe or no list ends the turn with `tools_not_locked` before `run` starts. That list leaves out MCP servers' tools, so the guard also reads the agent's `permission` rules in the same answer: after the last `*` deny only `*` denies, ours and `external_directory` may follow (an allow that a config read after ours adds, such as an MDM or OpenCode console org config, stops the turn). A `chat` turn sets `OPENCODE_DISABLE_CLAUDE_CODE` (no `~/.claude/CLAUDE.md` of the computer in its context), and a tool of OpenCode's own that runs anyway kills the process at once, before what it read can be said.
  - **Codex** (flags checked against the installed 0.165.0: `codex exec --help`, `codex features list`, and `codex debug prompt-input` with the same switches): always `codex exec`, never the app-server; `--ignore-user-config` (no `config.toml`: no MCP servers, profiles or features of the account's), `--ignore-rules`, `-c approval_policy="never"`, `-c web_search="disabled"`, `-c project_doc_max_bytes=0` (no `AGENTS.md`), `-c features.code_mode.direct_only_tool_namespaces=["mcp__agenteschat_agentes"]` (Codex's catalog makes gpt-5.6 and gpt-6 `code_mode_only`, which puts every MCP tool inside `exec`; this offers our bridge's tools to the model directly, checked on 0.164.0 against a mock of the Responses API), `-c agents.enabled=false` (the catalog turns on the `collaboration` tools for gpt-6 although `multi_agent_v2` is off, and a `spawn_agent` emits no item while the sub-agent it starts can call our bridge unseen; this removes them), `--disable` for every feature of 0.165.0 that adds a tool or reads the computer (`CODEX_CHAT_OFF`: the route's `shell_tool`, `sleep_tool`, `skill_search`, `tool_suggest`, `plugins`, `apps`, `multi_agent`, `browser_use`, `computer_use`, `image_generation`, then `unified_exec`, `unified_exec_tty`, `shell_snapshot`, `skill_mcp_dependency_install`, `remote_plugin`, `plugin_sharing`, `multi_agent_v2`, `browser_use_external`, `browser_use_full_cdp_access`, `browser_annotation_api`, `in_app_browser`, `in_app_local_automation`, `view_image`, `hooks`, `memories`, `goals`, `code_mode_host` (so `exec` fails closed: an `exec` cell and an `apply_patch` it calls emit no item for the kill to see), `workspace_dependencies`; Codex refuses an unknown name, so a renamed one fails the turn instead of staying on), `-c tools.experimental_request_user_input.enabled=false` (nobody answers it in `exec`), `--sandbox read-only`, our bridge as its only MCP server, no writable roots, an empty folder, and an environment without any sign-in variable or the agent's secrets. The kill (`codexChatBreach`) reads every `item.started`, `item.updated` and `item.completed`: anything but `agent_message`, `reasoning`, an `mcp_tool_call` to our server or a listing of resources with no server named (Codex reports it under the server name `codex`) kills the process at once and ends the turn with `tools_not_locked`, passing nothing after it on: a `command_execution` (`item.started` comes before it runs), a `file_change`, a web search, a collaboration call, a new kind. From Codex 0.178.0 a call with no item of its own (`view_image`, `sleep`, one refused or cut short) comes as a bare `tool_call`: it kills too, and the error names the tool. A `function_call_output` passes (a result handed to the thread, no call); a `hook_prompt` kills (hooks are off, so one means a hook ran).
  - **Cursor** (flags and rules checked against cursor.com/docs/cli/reference/parameters, …/permissions and …/configuration, read 2026-11-04; no Cursor CLI on the machine that wrote this): `agent -p --output-format stream-json --stream-partial-output --workspace <empty folder> --trust --disable-auto-update --approve-mcps --mode ask --sandbox enabled`, never `--force`; that folder holds only our `.cursor/mcp.json` and a `.cursor/cli.json` denying every built-in tool the docs list (`Shell(*)`, `Shell(*:*)`, `Read(**)`, `Read(/**)`, `Read(~/**)`, the same for `Write`, `WebFetch(*)`: `CURSOR_CHAT_PERMISSIONS`; a deny wins over any allow; its one allow is `Mcp(agenteschat_agentes:*)`, so a call to our bridge never waits on an approval), so no project rules, `AGENTS.md` or hooks. MCP tools can't be denied but for ours (a deny would win over our allow), and the account's own `mcp.json` or user rules have no switch: the kill (`cursorChatBreach`) ends the turn at any `tool_call`, started or completed, that isn't an `mcpToolCall` named `agenteschat_agentes-…` (or from that `providerIdentifier`), and the error names it. A turn killed after it already called our bridge posts nothing of what it wrote either, only its DM's line (`executor.ts`).
  - **Grok Build** (flags read in Grok Build 1.0.34's own docs and `--help`, ADR 0142; not yet run against a signed-in plan): `grok -p --output-format streaming-messages-json --tools search_tool,use_tool` (the MCP meta-tools stay whatever `--tools` says), `--disallowed-tools` every built-in its docs name (`GROK_CHAT_DENIED`, `Agent` blocking subagents), `--no-subagents --disable-web-search --no-plan --permission-mode dontAsk --deny Read --allow MCPTool(agenteschat_agentes__*) --sandbox workspace`, in an empty folder of its own, `GROK_HOME` the account's folder with our MCP server alone in its `config.toml`, and Claude Code's and Cursor's MCP servers, rules, skills, agents and hooks, managed MCP and gateway tools, telemetry and self-update all off by env. The guard (`grokChatBreach`) reads every line: an `init` without the lists or with a tool but the meta-tools, a server but ours, anything before `init`, a tool block that is neither a meta-tool nor our bridge's tool (a backend web search included, as its block starts), a `use_tool` naming a tool that isn't ours or taking its call from a file, or one naming nothing that our bridge didn't answer and Grok didn't refuse (ADR 0142 §5) kills the process and ends the turn with `tools_not_locked`. Its own sign-in sits in `GROK_HOME`, out of reach with no shell or read tool on the list, as with Claude Code.
  - **The Antigravity CLI** (flags and files read in antigravity.google's docs and changelog up to CLI 1.4.12, ADR 0143; not yet run against a signed-in plan): `agy -p --output-format stream-json --sandbox --disable-slash-commands --agent agenteschat-chat`, never `--dangerously-skip-permissions`; that agent, written in the account's home before each turn, has `tools: []`, `commandExecutionPolicy: off` and `subagent: false`; the home's `mcp_config.json` holds our server alone and its settings allow only `mcp(agenteschat_agentes/*)`; global agents, rules, skills, hooks and plugins are removed before every turn, and the empty folder's `.agents/` and `.gemini/` too. The guard (`antigravityChatBreach`) reads every line: an `init` without a tool list or with any tool but our server's (unless it names the locked agent, as CLI 1.5.x does while listing its built-in catalog, ADR 0143 §5), anything before `init` but the CLI's word that it couldn't start, a tool step that isn't ours (a `call_mcp_tool` counts as ours only when its `ServerName` is our server; one the CLI refuses for naming none, or ours misspelt, passes, ADR 0143 §5) or a subagent kills the process and ends the turn with `tools_not_locked`. Google's tokens, keys and client secrets join the scrub.
  - **A call Codex only refused** (added 2026-12-25; read in Codex 0.180.0's source, run on 0.172.0 and 0.180.0 against a mock of the Responses API) doesn't end its turn (`codex-refused.ts`). From 0.178.0, `codex exec --json` reports a call with no item of its own as a bare `tool_call`, a name with no result (from raw events a resumed thread doesn't get, so mostly on a thread's first turn): the same for a tool of Codex's own that ran and for a call it refused. Two cases go on, the model reading the error as on 0.172.0. One is the whole name of a tool of our bridge this run has: a call that reaches an MCP server, ours or another, always has an `mcp_tool_call` with its server's name, so that one never left Codex. Codex joins a server's name and its tool's with nothing between them, so a name that only starts with ours is not ours. The other is a name whose every call of the turn has, in the session file Codex keeps for the thread, the fixed sentence it answers a tool it doesn't have with, before anything runs. Codex queues that record before it sends the event, so the file is read for up to half a second, the lines after it held meanwhile. Codex's tools for MCP resources (`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`), offered whenever a server is configured and with no switch of their own, refuse a server they don't have or arguments they can't read in sentences of their own, which count the same; a call of theirs that ran has an `mcp_tool_call`, which the kill reads, so its answer doesn't count either way. No file, other words, a call short or any other answer: `tools_not_locked`, as before. A call that starts (`exec`) still kills at once, refused or not: nothing says before it runs that it won't. Codex's log on stderr is no proof, since it writes the model's own text unescaped. A spoken turn has no bridge and keeps no session file, so any call ends it.
  - **Its prompt says so too** ("# Your tools", `RIGHT_HAND_TOOLS`, for every brain and every run, one with no person behind it too): it uses only its agentes tools, never runs commands, touches a computer's files, opens the web or writes out tokens, keys, passwords or sign-in data, and refuses and says so when asked. A model may not follow it, so it is no barrier: the kill and the scrub are.
  - **Every reply is scrubbed** before it is posted, whatever the brain (`scrubRightHandReply`, `scrubSignIns`): OpenAI and Anthropic keys and OAuth tokens (`sk-…`, `sk-ant-…`), JWTs (Codex's `id_token` and `access_token`), Cursor keys (`key_…`, `crsr_…`), OpenAI refresh tokens (`rt.…` as Codex 0.165's `auth.json` holds them, and `rt_…`), Google's OAuth tokens, API keys and client secrets (`ya29.…`, `1//…`, `AIza…`, `GOCSPX-…`), private keys, and the value of any sign-in file's field (`access_token`, `refresh_token`, `id_token`, `accessToken`, `refreshToken`, `apiKey`, `*_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`) become a note in the language of the person behind the run, a key the person pasted included (the text of a reply cut by "Parar" too), and the audit log gets `right_hand.reply_redacted` with how many (never what). Its streamed text holds back its last word until it is whole and shows the same shapes masked, so nothing of one shows live either.

### 5. The coordinator goes

The coordinator is superseded. The switch, its chips and lines, the delete warning, `setCoordinator`, the first-agent claim, the `rule:coordinator` tier, its prompt line, the `agent.coordinator` event and their strings in all 14 languages are gone from the engine, the web and the phone. In its place, one router change (R2 in the design): in R5, a person alone in a channel with two or more agents gets the top-scored candidate when the message needs an agent (the existing need gate). When no step can read a message, the rules are reply, only agent, follow-up, else nobody.

Amended 2026-11-03: the first version let a greeting or small talk under the need gate ("bom dia!") wake nobody when the person was alone with two or more agents, which brought back the silence the coordinator had fixed. Now, when the router would wake nobody for a person's message and no other person is a member of the channel, the best placed agent answers it (the step's tie-break, else the top score, then whoever spoke here last), in a run it may pass on. It is stored as its own rule (`rule:alone`, reason `alone; best; …`); the receipt shows no line for it (a reason line adds nothing for a person alone with the team, so `alone` stays internal data). It counts in the default rule's cap (`DEFAULT_PICKS_PER_HOUR` a channel), so it can't loop. Never for an agent's message, a message already answered, a message for a person, a reply in another person's thread, a thanks, an ok or affection the step heard as social (an agent's reaction answers it), or a few words right after an agent answered this person's own message ("valeu" closes that exchange). It uses only the step's scores and social choice, with no word list, so it holds in every language. When no step can read the message, nothing changes.

### 6. Onboarding

The onboarding asks only the workspace's name (its logo and time zone), in Lodi's face, finishes the workspace at once and opens Lodi's DM (`finishOnboarding`), on the web and the phone. Making it is one round trip (`createWorkspace`): `POST /organizations` takes the workspace's zone, the owner's own (`memberTimezone`) and `finished`, and answers where it opens (`rightHandId`) with `GET /me` as it is now, so the app opens the DM without asking again; with a logo picked, the workspace is made, the logo sent, then `PATCH …/onboarding` finishes it with the same answer. `POST …/dms` answers the DM as the list has it (`dm`), which the app puts in its cached list instead of reading the lists again. A workspace left at any step of the older onboarding is finished and opened there. The top of Lodi's DM is drawn by the app, never stored, so it costs nothing and works before any AI is connected: its greeting, then its cards (`introCards`): Connect AI while there is none. With one, the start card (the ready-made agents, describing the need, an import or the form), for whoever may create agents: with no agent yet, or, while the person is the workspace's only member, the team is only ready-made agents and some are left, each tile its own Criar. With a team and nobody else yet, the next card under it (inviting people and the first task). Neither waits for the person, and none shows after. The workspace context and the computer, which the old onboarding asked for, are lines of the setup checklist.

Amended 2026-11-06: on a billing hold (ADR 0079 §7) the cards are the start card and what's next alone, with no Connect AI and no style card. The greeting's lead says the agents start with the plan, a tap on the start card posts that business's template with no model call, "Outra coisa" opens the gallery, and the top card offers the plan instead of inviting. Lodi can't answer there: anything written gets the wall.

Amended 2026-11-07 (ADR 0155 §6): for the workspace's owners the start card, the next card and Connect AI give way to one first-run checklist inside the greeting (what the workspace does, the team, an AI, apps, people), each row a dialog in place and read done from the data. Anyone else keeps Connect AI while there is none; how agents talk to them waits until the checklist is complete. Início's first steps give way to one line back to it.

On a person's first visit to Lodi's DM (they never read it, on any device: no `channel_reads` row of theirs, `everRead` in the DM list), Lodi's waving sticker shows under the greeting: the agents' sticker drawn from its look (`wave`, since 2026-11-04 also a mood people and agents send, ADR 0091), playing once, still with reduced motion, decorative, never stored and with no model call. That visit marks the DM read, so the next one, after a message or not, has no wave.

### 7. Cost

It runs on the workspace's AI through the Model Gateway like any agent: budget checked before each call, usage and cost recorded with `org_id` and its `agent_id`, and stopped by its own budget with the usual card. It never runs on Jev's or the platform's key; a message typed before any AI exists gets the standard no-AI card. Amended 2026-11-06: before a Cloud workspace pays, no turn runs on any AI, an API key included, and a message gets the wall (ADR 0079 §7), which replaces the "payment or an API key" of the plans decision.

Amended 2026-11-04: on a plan, the plan's owner pays, as for any agent on a plan: each turn's usage is recorded with `org_id`, its `agent_id`, the computer and the account, at no cost (`billed_to = plan`). It never stands in on an API key (`mayFallBack` is false for it) and never waits for its computer with a spinner: when the computer is asleep or paused, missing, signed out, the plan at its limit or the DM not its owner's while the switch is off, the run fails at once and its DM shows one line saying why (`rightHandNoAiReason`: `computer_away`, `plan_limit`, `plan_not_shared`, `runner_outdated` for a computer whose program needs an update, `plan_tools` when the guard stopped the turn, or the usual no-AI reasons) with "Usar uma chave de API", which moves it to the model brain on the key picked or saved there, and, while the workspace waits for its plan on the Cloud (no computer before payment), the way to pay. Only waiting its turn for room on a busy computer stays a wait. Connect AI for it offers every plan (Claude's and the coding plans, ChatGPT's, Cursor's, OpenCode's, Grok's, Gemini's) and every API key, as for any agent. Settings › Lodi, on the web and the phone, shows the plan's account with Change, or "Usar um plano", and "Atende outras pessoas" under a plan.

## Consequences

- Every workspace gets one more agent row. Lists that count "the team" leave it out; its row is its entry: the first row of Agentes, where the agents' DMs live (the web sidebar and Conversas on the phone), on a soft tint of the agent blue with "seu braço direito", outside the section's sorting and pins, never dragged or hidden, and still shown while Agentes is closed (alone on top of Conversas while there is no Agentes section); never under Mensagens diretas. Amended 2026-11-09 (ADR 0162): the workspace's agent count under its name ("1 membro · 4 agentes") counts it, as it lists it right under that count; "seu braço direito" is its one role name everywhere (its panel, its card and the phone's screens too, never the stored "Workspace assistant"); and it is never away (ADR 0084 §15).
- `agents.coordinator` and its index stay in the database, read and written by nothing, until no running version selects them (`check:migrations`); a later migration drops them. *2026-11-23:* the column left the schema and the index was dropped (migration `0326_unused_agent_columns`); the column goes with the release after that one. Workspaces that had a coordinator get an ordinary agent back, and nothing is posted.
- Stored decisions keep their strategy `rule:coordinator`, read as the default rule's line, and still count toward the per-channel cap for their hour.
- `PATCH …/agents/{agentId}` ignores an incoming `coordinator` and answers 200, because phones without an over-the-air update still send it.
- Every proposal made in conversation now keeps who asked for it (`requested_by_user_id`).
- On a Codex or Cursor plan (2026-11-04) the risk the owner accepted stays: one command or file read can happen before the kill (§1).
- On a plan (2026-11-04), the CLI keeps each DM's session in the account's folder on the plan's computer, as for any agent on a plan: with "Atende outras pessoas" on, whoever controls that computer could read other people's conversations with it there.

## Alternatives considered

- **Jev as the right hand:** Jev has no agent row and runs on the installation's key; making it a chat partner mixes "the model that routes" with "an agent on your AI" and puts its cost on our key.
- **Promote Ada:** she is the Dev preset, renamed, reassigned and deleted like any agent; one face would do two jobs.
- **One right hand per person (N rows):** private memory, but N budgets and a roster that grows with the people. One row acting as the person in their own DM gives the same privacy.
- **Keep the coordinator, hide its switch:** an agent answering what nobody took with no screen saying why.
- **Move the coordinator's routing to the right hand:** it would answer unasked in channels and run on every unclaimed message.
- **Make it a hidden member of every channel** so mentions reach it: it would show in rosters and need a membership row per channel; reading it in the two mention lookups was smaller.

## Amendment (2026-11-04): agents act on agentes.chat through their tools, never by signing in to it (§8)

### Context

A person asked an agent "Quero apagar todos os outros agentes e vamos reconstruir tudo novamente." The agent had no tool to archive teammates (only the right hand's settings card had an archive row), so, following the rule that a step needing a person is handed over, it opened its browser and asked the person to sign in to agentes.chat there with the admin account. That would put a person's session, with every permission they hold, on the agent's computer, outside the audit, the cards and the permission checks. In other products the agent acts on the other agents directly; here it should too, as a card.

### Decision

1. **A removal card for any agent** (`propose_remove_agents`, under `setup:write`, so every agent with the setup tools and the right hand): one card listing the agents to archive, or to delete for good when the person asked for that (`delete: true`). One `agent_settings` row per agent with a single `archive` or `delete` line, decided by whoever manages agents (`SETTING_GROUP`), applied as whoever clicks, one row at a time. It never names the agent that proposes it, nor the right hand. On the web it reads "Arquivar 5 agentes?" with the agents listed, each with its switch, and "Arquivar todos" (or "Arquivar 3" with some switched off) and Descartar; a person who can't archive reads "Só admins arquivam um agente" and sends every row with "Pedir a um admin"; archived, "Aplicado por você: …" and one Desfazer for the whole card (`undoMessage`). On the phone the rows show as the settings card's rows, each applied on its own.
2. **Deleting from a card** follows ADR 0082 as it is: `manage_agents`, never the right hand, no Undo (no receipt), and nothing goes before the name is typed: on the web "Apagar todos" opens a dialog with the names, what goes and what stays, and the name typed to confirm (with several, how many); on the phone a delete row opens the agent's delete screen, which accepts that row. An archived agent can be on a delete card (and a delete row still applies once its agent is archived). The row is marked accepted, then `deleteAgent` runs as the clicker outside the decision's transaction (its missions, routines and work on its computer stop there); if that fails the row is open again. A deleted agent's decided settings rows stay (its other proposals go), and only the row that deleted it is shown, so the card still reads how it ended without its earlier settings. This replaces §4's "never delete an agent" for the right hand: it still never deletes, a person does from its card.
3. **Never sign in to agentes.chat itself.** The browser guidance says it: sign in to the account the person names, but never to agentes.chat, the app the agent works in, nor ask a person to; change the workspace with its tools and cards, and where none does it, link the person to the page. `browser_ask_person` and `desktop_ask_person` refuse a hand-off whose instructions name our own app (this server's `PUBLIC_URL` unless it is loopback, where it is another app on the agent's computer, or agentes.chat and its subdomains; an email address there aside, a URL's `user@` and width forms or an ideographic full stop not), and `browser_ask_person` also when the agent's browser shows one of its pages. The refusal names the cards to use and the links to the team and settings pages (`appPageLink`).
4. **Rebuilding:** a "start over" turn is one removal card, then the new team. Amended 2026-11-04 (§10): the right hand proposes the new team with one team card (`propose_team`); other agents keep a `propose_agent` card per new agent, within the cards a run may post (3; 10 for the right hand).

### Consequences

- The tool group label names archiving and deleting, so `find_tools` reaches the card from "apaga os outros agentes" (the eval's `start-over` turn).
- An agent can no longer hand its browser to a person on agentes.chat, even for work a person wants there (testing the product itself on its own Cloud workspace, say); browsing it on its own still works.
- A self-host's server reached by its IP address, rather than its `PUBLIC_URL` host, is not recognized as our app.
- `ProposedSettingLine.field` gains `delete` (no migration: the lines are JSON).


## Amendment (2026-11-04): it starts everything a person does in the app (§4)

### Context

§4 listed what the right hand never did, even when asked: deciding approvals, people's roles and removal, billing, deleting a workspace or an account. Those are things people ask it for. The decision: most, if not all, of what a person does in the app should be possible through it, with the confirmation the app already asks for.

### Decision

1. Each of those became a card applied as whoever clicks and checked at the click (§4 as written above): the approvals card, the people card and the Abrir card. Its tools stay fixed in code (`RIGHT_HAND_GRANTS`: no new scope, the three cards are setup tools for it alone), within its 10 cards a turn.
2. What it starts with a card now: a new agent; a teammate's model, AI account, budget, owner, audience, channels, reply mode and archiving; instructions, role and apps; archiving or deleting agents; a channel (direct, with Undo); routines; Connect AI; an app or an MCP server; invitations; approvals; people's ownership, roles and removal; and, through Abrir, every screen in `APP_PAGES`.
3. Left as a screen it opens, not a card of its own: creating issues, wiki pages, Drive files and calendar events (it has no tools that write them); a channel's settings, archiving and permissions (Abrir opens the channel); roles' permissions; computers (pairing and control need the person at the device); join requests; mailboxes and databases. Never from it: anything written in the person's name (messages, reactions, posts elsewhere: `post_message` and `send_dm` stay denied), and moving money.
4. The phone draws the approvals and people cards as a line whose button opens the matching screen (the approval, Membros), and Abrir opens its own screen or the page on the website.

### Consequences

- The setup group's label names the right hand's cards, so the judge loads them for "aprova o deploy" or "quero cancelar o plano" (a DM "oi" grows to 44,789 characters, under its ceiling).
- `PATCH …/members/{userId}`, `DELETE …/members/{userId}` and `PUT …/members/{userId}/roles` take `?via=`, and an approval's approve, refuse and `decide` take `via`: the card's message, recorded in the audit's details only when that card names the approval or the person.

## Amendment (2026-11-04): "Semana da equipe", a weekly card for each admin (§9)

### Context

A beginner asked for a lead agent that, after the team exists, points out what isn't working and suggests improvements. Another customer's lead split work into five steps and finished only the first: the reviewer rejected step 1 four times and steps 2 to 4 waited on it for hours, with nothing saying so. Lodi never spoke first (§2: it posts nothing unless someone writes to it), so neither reached anyone. The owner approved the "Semana da equipe" concept: one card a week in place of several notes and cards.

### Decision

1. **Who and when.** Each person who holds `administrator` (owners included) and may talk to Lodi gets one card a week in their DM with it, on Friday at 17h in the workspace's time zone by default. It is the one exception to "posts nothing unless someone writes to it". Each person moves or stops their own (`organization_members.team_week`, `{ off?, day?, hour? }`, migration 0218, read through `lodiPrefsOf`, ADR 0177): from the card's footer ("Toda sexta às 17:00 · Mudar"), from Settings › Lodi ("Semana da equipe", on the web and the phone), or by telling Lodi (`set_team_week`, a setup tool for it alone, acting for the person behind the run).
2. **The job.** A worker tick every 10 minutes (`enqueueTeamWeeks`) queues `team_week.post` in the outbox (ADR 0005) for every admin whose slot passed in the last 6 hours, in open workspaces with Lodi and at least one other agent; its dedupe key is the person and the Monday of the slot's local week, so moving the day never sends a second card that week. The handler (`postTeamWeek`) checks again who may get it, builds the card and posts it as Lodi with no run, enqueuing `notifications.message` like any agent's message in a DM. A week with nothing to say (no work done, none stuck and no row) posts nothing; no team, no card.
3. **What it says, from stored data, with no model call** (`buildTeamWeek`): the week's work done and runs that failed, the approvals waiting for this person, the money spent this month against the team's monthly budgets added up, the busiest agent per channel this person can read and the tasks agents closed ("Funcionou"), then up to 6 rows ("Para melhorar"):
   - approvals of one agent waiting for them ("Ver e aprovar" opens them on the card as the conversation draws them, decided one by one);
   - an agent that stopped at its budget (`budget_exceeded`): a settings proposal to raise it by half, in whole dollars;
   - an agent in no channel for a day or more: a settings proposal to put it in #general (else the oldest public channel);
   - people's questions in a channel this person reads that nobody answered within a day (three or more): "Propor um agente" sends Lodi, as the person, a message asking for one, in that DM;
   - the same request typed by this person to one agent on three days or more (words compared without accents, mentions or punctuation), with no routine of that agent doing it: "Criar rotina" makes a daily routine at the hour it was usually asked, reporting where it was asked;
   - a task whose steps (`parent_issue_id`) wait for 4 hours or more while another step is in progress, in review or blocked: "Liberar em paralelo" posts, as the person, in the task's conversation (ADR 0144), mentioning its agent, that those steps don't need to wait.
4. **Applied as whoever clicks.** Settings rows are the settings card's own proposals (`proposeSettings`, decided through `decideProposal`, an open one reused the next week), so their receipt and Undo live on the week's message (`cardOf` reads a card's `proposalIds` whatever its kind, and a receipt carries no run). Approvals go through the approvals path. The routine, the message to Lodi and the task's message go through `POST …/team-week/{messageId}` (`actOnTeamWeek`), only for the person the card is for, with their words in their language, and are kept on the card (`done`). "Aplicar as N" runs every open row but approvals. "Agora não" puts the card away (`dismissedAt`).
5. **Privacy and cost.** Only counts, names, channels this person can read and their own requests; the card lives in their private DM. No model call builds it, so it costs nothing; asking Lodi for an agent is an ordinary turn on its budget through the Model Gateway.
6. **Phone.** The same card, its rows stacked with their buttons under the words; approvals open the phone's approval screen and "Mudar" opens Settings › Lodi, where the day and the hour are pills. The push reads "Lodi: Sua semana da equipe está pronta" (the message's text, written in the person's language).

### Consequences

- Lodi's DM gets one more message a week for admins; people stop it in one tap or one sentence.
- A settings proposal made for a week's card stays open until someone decides it; the next week reuses it rather than stacking a new one.
- A Monday 9h card is a setting, not the default the earlier concept drew (design R2 tab 6): the Friday card closes the week the team just had.

## Amendment (2026-11-04): the team set up from three questions, one team card (§10)

### Context

A beginner found the app clear but got stuck deciding how many agents to make, what each does and how they work together, and worked it out with another AI outside the app. The start card offered four ready-made agents and four ways in, each asking the person to already know what they need, and a team of three came as three separate cards that never showed the team as a whole (§8 said no card proposes several agents).

### Decision

1. **The start card asks first.** With an AI and no agent yet, it reads "O que a Acme faz? Com isso eu monto um time pronto, e você só confere." with the business types to tap (agência, loja online, clínica ou consultório, software e apps, atendimento ao cliente, escritório de serviços, outra coisa) or a sentence typed. Each tap is the person's own message in the DM ("outra coisa" puts the cursor in the composer); answered, the card reads "respondida" with the pick checked. The ready-made agents, an import, the form and the team templates move to its footer ("Já sabe o que quer?"). It is still drawn by the app, costs nothing and stores nothing.
2. **Two more questions, as answers to tap** (`offer_answers`, the right hand's only): its message with the question, then chips (`meta.replyChips`: the answers, one or several with "Enviar N", "Pergunta N de 3"). Each tap is a normal message of the person's, typing works all along, and once a message of theirs comes after it the chips show what was picked and take no tap. One a turn. Its prompt runs the interview while the team is empty, in its DM (`TEAM_INTERVIEW`): what takes the most time (several), who else works there, then the team.
3. **One team card** (`propose_team`, the right hand's only, `meta.actionCard.kind = team_proposal`): up to 6 agents, each with its face, name, role, one line, the channel it lives in (an existing one by name, or a new one, marked "novo"), up to 3 routines (schedules read when proposed, as `propose_agent`'s), a first task; up to 4 skills for the team's own agents; a line on what waits for approval; the people named in question 3; and the right hand's weekly check (Fridays at 17h in the person's time zone, in their DM with it, concept C's routine). A newer team card in the conversation puts the open one away (`superseded`).
4. **"Criar o time"** (`POST …/team-proposals/{id}/create`, `create_agents`) makes it all as whoever clicks, through the app's own calls (`createChannel`, `createAgent` with the card as `via`, `addChannelMember`, `createRoutine`, a skill as Settings › Skills writes one), in one transaction: a step that fails creates nothing, and the card stays open with that step and its reason ("Tentar de novo"; the reason keeps the error's status and code so the app says it in its language, and a server error keeps no driver text). An existing public channel the clicker isn't in is joined first, since an agent joins only channels its owner is in; a private channel they aren't in, or one archived by someone else, can't be named (a template takes `financeiro-2` there). Skills are an admin's (`manage_agents`) and the weekly check is for who may manage the right hand's routines: without that right they are left out and the receipt names them, the rest is made. Each agent's AI comes after, as for one proposal (as in ADR 0081 §2, for the clicker: an account taken by the agent before has room for the next only when shared; an agent with nothing to think with opens Connect AI). "Ajustar" edits one agent's draft on the card (name, role, line, channel, instructions, first task) before the click (`PATCH …/agents/{handle}`), in a dialog on the web and a sheet on the phone, so the team still comes in one click. "Ver como mapa" shows the same team read only: the people, a column per channel with its agents and routines, the right hand as the weekly reviewer. Descartar closes it (whoever it was for, or who creates agents).
5. **After the click** the card is a one-line receipt with Desfazer (a day, by whoever created it or an admin: its routines and skills go, its agents and the channels it created are archived), then a "Primeira tarefa" card for whoever created it: a row per agent whose "Abrir com a tarefa" opens its DM with the task typed and not sent, and "Convidar …" for the people named (the invite dialog, with any address given). The right hand hears what was made in a notice and says it in one line.
6. **Team templates** ("Ver modelos de time", on the start card's footer): six business types (agência de marketing, loja online, clínica ou consultório, software e apps, atendimento e suporte, escritório de serviços), each a team of the same few agents, kept in code (`team-templates.ts`) with their words in `@agenteschat/i18n` (`teamTemplates.*`, every language; a channel name that isn't a valid name in a language takes its English one). The gallery previews each as its card would propose it (`GET …/team-templates`); "Usar este modelo" (`POST …/team-templates/{id}/use`) posts it as the right hand's team card in the person's DM with it, with no model call, then its first question to fit it (1 of 2), whose answer starts its turn: it asks the second and proposes the team again.
7. **The phone** draws the same: the start card's chips, the chips under a question, the team card as stacked rows with the same buttons (Ajustar opens a sheet), the receipt and first tasks, and the templates and the map as sheets.

Amended 2026-11-07 (ADR 0155 §6): §1's start card is gone. Its question is the first run's row 1 ("O que a Acme faz?", the business types and one sentence, saved as the workspace's context), and §6's "Usar este modelo" is "Criar o time": the template's team is made at once, its card posted already created with Desfazer, with no question after and no model call. The interview of §2 and §3 stays for whoever types, its first question skipped once the context says it. Ajustar leaves the first run, since the card is never open there.

### Consequences

- The card's state lives in its message (`meta.actionCard`), like the other cards: no migration. `team.proposal.updated` carries the whole card to the conversation.
- A template's card is posted with no run behind it, so nobody is told when it is created; the right hand reads it in the conversation.
- The questions and the team cost tokens on the workspace's AI, as every turn of the right hand does; the templates cost none.
- A member who creates agents but doesn't manage them gets the team without its skills, which wait for an admin.

## Amendment (2026-11-04): the team map's drag is its settings card (§4)

Equipe › Mapa (ADR 0148) lets a person drop an agent on another channel. The map never moves it: `proposeChannelMove` (`team-map.ts`, `POST …/team/channel-move`) posts the right hand's settings card in that person's DM with it, with a `channel_add` row (answering there as it did where it was) and a `channel_remove` row when it came from a channel, through `proposeSettings`. The card's reason is the map's line ("Levar Ada de #eng para #vendas, pelo mapa da equipe."). It is decided, applied, audited and undone like any of its cards. It isn't one of its turns: no run, no tokens, and the right hand's delegated approvals (ADR 0139) don't take it, since the person asked for a card to apply themselves.

## Amendment (2026-11-05): each person's own AI (§11)

### Context

One AI for the whole workspace didn't fit a private DM per person. Lodi's plan was one person's, so everyone else's DM either stopped ("só atende o próprio dono") or spent that person's plan. An admin who gave it a colleague's plan lost their own Lodi, and the colleague's plan left the dialog.

### Decision

### 11. Each person's DM thinks with that person's AI

- **Each person's own.** A row in `right_hand_brains` (one per member, it goes with the membership and with the account) names the plan their DM thinks with: the brain, its model and effort, and the account. A table, not columns on `organization_members`: the account's foreign key cascades, and `organization_members` stays about the person.
- **Whose plans.** Their own, on any computer of the workspace. Someone else's only with `use_others_plans`, by the same rule as giving one to any agent (ADR 0059 §3): its owner gets the same `agent.plan_lent` note, the row keeps who gave it, and `takeBackPlan` deletes it. Nobody's plan serves someone else otherwise. A login made for one agent still thinks for one: an account that isn't `shared` and already thinks for another agent is `account.in_use`.
- **The workspace's AI.** The right hand's own `agents` row is now the fallback for people with no row. Admins set it: an API key, or a plan under "Atende outras pessoas" (§1). Off, that plan answers only its owner; a person with no plan of their own reads `plan_not_shared`, with "Conectar meu plano". An API key is always the workspace's, never a person's.
- **It goes with the sign-in.** `releaseAgents` deletes the rows of an account that goes (removed, its owner leaving), so a DM doesn't wait on a runner to say so. `orgHasAi` counts these rows: a person's plan may be the workspace's only AI. AI accounts lists the right hand under any plan it thinks with, `usedBy` as for any agent. A login that isn't `shared` moves like any agent's: to a person's right hand with `moveAccount`, and to an agent out of everyone's right hand.
- **Resolved per run.** `rightHandPerson` reads who is behind the run (`personBehindCall`, ADR 0053), and `resolveBrain`, `agentAiState` and the executor put that person's row over the agent's brain fields (`withPersonalBrain`). Everything else is §1 and §4 unchanged: a locked-down `chat` turn on the plan's computer, the plan's owner paying, no fallback to a key. A run with no person behind it thinks with the workspace's. On a plan that answers only its owner it can't, and no one's own plan would answer it either, so its line never says to connect one: `plan_unattended` ("o pedido não veio de uma pessoa"), with "Usar uma chave de API" for whoever sets its AI (anyone else reads who does). Work that comes back to a run (a decision on its card, an answer) carries that run (`refs.runId`), so it keeps the person it was for.
- **`GET` and `PUT …/agents/{id}/brain` take a `scope`.** The route's default for the right hand is `mine`, any member's own, so the Connect dialog on the web and the phone works for it as for any agent. `workspace` is the fallback, for admins. The engine's default stays `workspace`: cards and setup change the workspace's. Every other agent ignores `scope`.
- **`GET …/ai-status` is per viewer**, so its "Sem IA" chip and Connect cards say what the viewer's DM can do.
- **On the computer.** The `agents` frame lists the right hand where any of these accounts is signed in, the extra ones in `accounts`, so in system mode its user keeps them all while it thinks. A runner that doesn't read `accounts` keeps only `account`, and lends the others turn by turn. The frame's field is additive: no protocol bump.
- **The screens.** Settings › Lodi and its panel show "Sua IA", then "IA do workspace" with its key or plan and "Atende outras pessoas". Everyone else gets "Sua IA" on its page. Connect for it shows no "Atende outras pessoas": a person's own serves them alone.

### Consequences

- An admin's own Lodi no longer depends on the workspace's plan, and an admin is never told only an admin can connect one.
- A person's turns can run on a different account than a colleague's on the same computer at once, as the same agent's OS user in system mode. They are separate CLI sessions (each DM is its own, §1), and the accepted risk in §1 stands: that user holds more than one person's sign-in while it thinks.
- A person's plan on a computer that is away says so (§7); it doesn't fall to the workspace's, which is for people with none.

## Amendment (2026-11-05): the team can be built with it at any time (§10)

The start card reads the conversation's first message as its answer and leaves once the team grows, so someone who wrote before connecting an AI, or came back later with agents already here, had no way in. For whoever may create agents, once an AI is there and the start card has stopped asking with no interview under way, the greeting ends with a line and a text action ("Montar o time") that sends their message. The interview is in its prompt in every DM, not only with no team: asked in words or by that line it runs, asks question 1 when it wasn't answered, and proposes around the agents already here.

## Amendment (2026-11-06): one thing at a time (§10)

A first conversation piled up: the start card and "how should I talk to you?" asked at once, the prompt's "not set up yet" list had it offer invites, apps and the computer on top of the interview, and a greeting read as the start card's answer, which left it "respondida" with live buttons and a second "build the team" line under it. So:

- **The greeting's cards are one question at a time** (`introCards`): Connect AI, the start card, then how agents talk, then what next. The ready-made tiles keep what next beside them, as neither waits on an answer. The "build the team" line shows only with a team and no card left.
- **The start card's answer is the first of its choices the person sent, or, once the interview or a team card followed, what they wrote** (`startCardAnswer`). Anything else leaves it asking. Answered, it keeps only the pick: no other chips, no footer. Answered chips are the same under a question.
- **One question or offer a turn.** `offer_answers`, `propose_team`, `offer_connect_ai`, `offer_connect_app` and `offer_invites` go through `cardsLeft(ctx, true)`: for the right hand a second one in a turn isn't posted and the tool tells it to end the turn, as no error, since nothing failed. Other cards (several `propose_agent`, settings changes) stay as they were: the person asked for those.
- **One Connect.** With no AI, once a person typed, the no-AI card under their message offers it, and the greeting's card goes.
- **Nothing waits on a card.** It is only ever a limit on what the right hand posts: the composer stays free, and whatever the person types comes first.
- **With no team, "Not set up yet" holds only the AI and the team**; with one, it raises the first that fits, once what they asked is done, one per turn.
- `propose_team`'s routines ask for cron: words need the workspace's small model through the gateway, which a workspace on a plan alone doesn't have, so the first card failed with a schedule error.

## Amendment (2026-11-06): it reads the Drive and the wiki for the person (§12)

### Context

A person gave Lodi an HTML file in its DM, in the Drive and in the wiki. Every `read_artifact` and `search_wiki` of its turns came back "lacks the scope". Its tools were fixed in code without those scopes on purpose (§4: "so it can't be used to reach data"), and the refusal told it to use `request_permission`, whose card could not work: `loadScopeKeys` ignores grant rows for it. It then asked the agents it had created, which had no way into its DM.

### Decision

### 12. It reads what the person behind the run may read

- **`drive:read` and `wiki:read` join `RIGHT_HAND_GRANTS`.** A person who hands their right hand a file expects it read. No migration: its grants live in code, so every workspace has them at once, on every brain. The bridge lists the same tools to a plan's locked-down turn, so those turns and the model gateway read alike; nothing is added to the CLI, and §4's switches and kills stand.
- **Bound by that person.** Reads go through the rule for any agent (ADR 0111): its run's conversation and what the person behind it may see, so one person's DM with it stays closed to another's. A wiki page limited to people follows `wikiActorOfCall`. With nobody behind a run it reaches the org-wide Drive and nothing private.
- **Reading only.** `share_artifact` is denied: copying a file into a conversation would be posting. No `drive:write` or `wiki:write`: writing stays a screen `offer_open_page` opens. The prompt's "# Your tools" says it reads with these tools and never touches a computer's files.
- **What is outside stays honest.** `request_permission` is denied and `missingPermissions` offers it nothing, since nothing can turn on a tool for it; a refused tool answers `RIGHT_HAND_REFUSAL` (hand the work to the agent whose job it is, or propose one) instead of an admin's screen that does nothing for it.

### Consequences

- What a file says now reaches a turn that can write cards. A card still needs a person's click, it has no way to send anything out, and its replies keep the scrub of §4, so injected text can at most propose. The file's text comes marked as data, like any agent's.
- It can read a file and then hand the work over: `ask_agent` passes the id, and the agent asked reads it for the same person (ADR 0111).

## Amendment (2026-11-06): the one you talk to (§13)

### Context

After onboarding the right hand couldn't see the team: `search_context` and `read_conversation` reached only channels it is in, and it is in none, `issues:read` wasn't among its grants, and its prompt named no way to hand work on. A customer called it useless past setup, and asked to talk to one agent about all of it.

### Decision

### 13. It sees what the person sees, and hands work on

- **It reads as the person, in their DM (`rightHandReader`, `personReach`).** With a person behind the run, in a DM where they are the one person, `search_context`, `read_conversation`, `get_summary` and `expand` read what `readableChannelIds` lets them read, plus public channels, through `searchForUser`'s own filters. Never a routine's room. Called by name in a channel it keeps its reach, because others read that reply.
- **`issues:read`, and `create_issue` as itself, only in the person's DM.** `update_issue` and `comment_issue` are denied. Called in a channel, both refuse (`rightHandAway`), since others read that reply. `list_issues` lists what the person sees. A task it makes is written as the agent, never in the person's name, stays with that person and administrators (`visible_to: everyone` refused: the person opens it on the task), is never assigned to itself, and is refused to who may not post. Real work is `create_issue`, then `tell_agent`, whose report comes back through `reportHandOffs`.
- **`team_status` (`team-status.ts`).** One tool, no model call, from stored data: what each agent does now, open and stuck tasks, what finished and failed today, what waits for this person. Only agents they see, the rest a count. Work in a place they can't read says "busy with something this person can't see", with no subject, unless it runs for them (a hand-off in the agents' DM, `readerOfRun`). Questions count only those whose run works for them. Hidden characters are stripped from titles. Titles are plain text with angle brackets taken out, not in `<external_data>`, so asking doesn't mark the run as outside. In the core group, so it is listed on the first turn, and only in the person's own DM.
- **The prompt.** Its first paragraph names `team_status`, `ask_agent`, `tell_agent`, `create_issue` and `follow_up`. What it handed on and hasn't heard back was already there (`# Work you handed off here`). Its size is paid for by trims in the same block: an "oi" costs less than before. `RIGHT_HAND_AUTO` keeps a status cheap and gives handing work on and reporting the medium tier.
- **§4's "every change is a card" is amended** by ADR 0092's amendment of the same date.
- **What stays.** It acts as the person, never more. No computer, shell, web or file writing. No `post_message` or `send_dm`. No long work of its own. It never decides an approval in chat. No memory across people. In no channel, and the router never picks it.

### Consequences

- What a person may read now reaches a turn that can write cards, marked as data. `read_conversation` and `search_context` mark the run as outside, so a change right after them stays a card.
- On an API key it has one budget for the whole workspace, sized for setup chat. One heavy person could stop it for everyone. ADR 0141's limits cover this but are off by default.

## Amendment (2026-11-07): one thread per piece of work (§14)

### Context

§13 let the right hand hand work on with `tell_agent`, which runs in the two agents' DM that nobody reads. For real work the person wanted to follow it, talk to the agent about it, and keep their DM with the right hand a short log. A task already is that (ADR 0145): its own conversation, receipts, stop, and everyone who sees the task follows it.

### Decision

### 14. A task it hands on starts there, and comes back here

- **`create_issue` assigned to an agent starts that agent in one step** (`askAgentToImplement` with `by`). The start message in the task's conversation is written as the right hand, from its run, never in the person's name. The checks come before the task is made: an agent the person may talk to directly (its audience, not `viaAgent`, since they read the conversation), one the right hand may call, never itself. A task with no agent, or a person, starts nothing.
- **It is a `note` row of the right hand's run** (`agent_consultations`, its channel the task's conversation). The consulted run's end settles it as in an agents' DM (`answersHandOffs`), so what came of it reaches the person's DM by itself (`reportHandOffs`), and its cards go there (`consultationOrigin`). A stop in the task's conversation is heard the same way.
- **The chip.** The tool returns `data.handedTask`, and the reply carries `meta.tasks`: one chip per task, "#42 Campanha de Natal · Ada · Em andamento", live, that opens the task's conversation beside the chat (web) or as a thread (phone). The `issue.created` receipt of that task is left out under it: the chip is the task.
- **The audience** stays the person and administrators (§13), which they widen on the task (ADR 0151).
- **Resumo do dia.** The weekly card (§9) can come every day at an hour instead (`team_week.daily`), over the last day, from the same builder with no model call, on days with something to say. Anyone may turn it on, telling the right hand (`set_team_week` `daily`) or in Settings › Lodi. Anyone but an administrator gets runs counted only where they read, no money and no budget row; a fix the card can't offer them leaves no proposal behind. The weekly card stays the default, for administrators. Since ADR 0177 the day's card is everyone's by default beside the week's, each with its own hour, and whatever else the right hand does by itself is decided there.
- **The prompt** names `create_issue` assigned to an agent for real work and `tell_agent` for a small thing, and that either reports back by itself.

### Consequences

- The work and any talk about it live in the task's conversation. The DM with the right hand reads as chips and reports.
- A task's agent asking something lands its card in the person's DM, where they asked, not in the task's conversation.

## Amendment (2026-11-07): out of the reporting line (§15)

The right hand is nobody's supervisor and reports to nobody (ADR 0148's addendum refuses it at either end). It reaches what each person reaches already, so an agent with no supervisor needs nothing written. The Organograma draws it as a slim chip beside the workspace, "acompanha tudo com você", opening its DM, not above the people.

## Amendment (2026-11-07): it does what the app lets the person do (§4)

### Context

Asked to create a role for a marketing person who may not merge or deploy, the right hand said it could only assign one afterwards and opened Cargos for the owner to do it by hand. It was following the amendment of 2026-11-04 (§3 there), which kept roles' permissions, a channel's settings and more as screens it only opens. The standing decision says otherwise: it does almost everything the person can do in the app, as them, with the app's own confirmations.

### Decision

1. **One catalog tool, `workspace_action`** (the setup group, the right hand only). `find` returns the best actions with their input and whether this person may; `action` does one. Each entry is the engine call its screen makes with the person as the actor, so every rule of that screen holds (a role below theirs, only keys they hold, a channel they manage, their own status). One tool for all of them keeps its prompt the size of one, and the prompt names it in one line.
2. **At once with Undo** when the person may decide it, asked in their own words (`ownWords`): a `workspace.changed` receipt on the reply, `params.action` saying which. Desfazer runs the entry's own inverse as whoever clicks, refused when the target moved since (a new role someone or something holds since, a channel exception, an invitation). What can't be undone (cancelling or resending an invitation, stopping or continuing work) still applies at once, and the right hand says it can't be undone. At most 10 such changes a turn.
3. **A card otherwise** (`meta.actionCard.kind = "workspace_action"`): after outside content was read, when the screen's check refuses the person, or for what can't be undone or is a safety switch (deleting a role or a channel, the action check). Aplicar runs it as the clicker and puts the receipt, with Desfazer when it has one, on the card. The person it was for and can't sends it to whoever may (`change_request` with `source.action`), who opens and applies it from their inbox without reading that DM (nobody else: a card no key opens goes to the owners). Refused at Aplicar by the screen's own rule (a role above theirs), the card of the person it was for turns to sending it on. A card of the person's own status, notifications or time zone is theirs alone to apply. The card shows everything it changes (permissions, a new name, privacy, a budget), so whoever applies it from their inbox sees all of it. The people card's roles given at once count toward the same 10.
4. **The catalog today**: create, change, move and delete roles; give and take a person's roles; a channel's exception for a role or a person; their own status, notifications and time zone; a channel's name, topic and privacy, archiving and bringing it back, its people, deleting it; cancelling or resending an invitation and changing the roles it gives; deciding a request to join (a card); stopping and continuing an agent's work; the workspace's name, time zone and default budget; the action check. Beside it: the people card's role rows apply at once with Undo (ownership and removal stay on the card), `propose_settings_change` names people too in who may talk to an agent, `update_issue` is no longer denied (a task the person sees, in their DM), `delete_routine` and `run_routine_now` take any agent's routine the person may manage, it writes wiki pages its person may edit (`wiki:write`, written as itself), and Abrir reaches the Vault, AI apps, approval settings, GIFs and voice.
5. This replaces §3 of the 2026-11-04 amendment for roles' permissions and a channel's settings, archiving and permissions. Still screens it opens: billing, deleting the workspace or an account, passwords, keys, mailboxes and databases (our own dialogs), pairing a computer and live control (the person at the device), uploads. Still never: messages in the person's name.

### Consequences

- Lodi's own prompt grew by about 50 characters. The tool's schema loads only with the setup group and only for it, so a DM "oi" with any other agent is unchanged.
- The phone draws the card and its inbox entry as the web does. Its Abrir for roles now opens the phone's own roles screen (Configurações › Cargos), which `APP_PAGES` had left out.
- The catalog's invitations and requests to join send email through the server's address and secret, passed to the setup tools and the card's route.
- Left for later, in the audit's order: a task's or a page's audience, approval covers, deleting tasks and board columns, the language and the rest of their own settings, pins and channel categories, invitation links, the task manager's paused runs, routines' stop, duplicate and take over, models and per-person limits, the Drive, the calendar, skills, agents' extras, proposals waiting on them, apps, AI keys and computers housekeeping, knowledge and memories by hand, dashboards' extras and missions. Also not in the catalog yet: undoing another agent's change from its receipt, correcting an agent's reply (a lesson), Responder agora, an agent's request to show a board to more people, a new agent's setup checklist, and one agent's Quem pensa and Autonomia for others. Posting as the right hand elsewhere waits on the owner's call.
- Desfazer of taking a role away gives the role back, not the seats in the channels the person left with it (they may join again through it), nor the notifications those channels cleared. Leaving a private channel through `channel_people` is undone only by someone who manages it.

## Amendment (2026-11-08): the onboarding has four steps before the DM (§6)

ADR 0162: the workspace's name, what it does, its team from a template and, where the workspace waits for its first
plan, the plan come before the workspace opens, on the blue rail with the right hand on its horizon. Paid or done, it
opens in #general, where the team says hi; the plan left for later opens the right hand's DM.

## Amendment (2026-11-10): its settings are its own page (§11)

The right hand has no entry in Settings. Its page (`/agents/{id}`, where `/settings/right_hand` now leads) holds its
settings in two groups. "Só para você", for every member: "Sua IA", when its weekly card comes, and what it creates and
adjusts for them without asking (ADR 0139 §2). "Para todo o workspace", only with `manage_agents`: its name and look,
"IA de quem não tem plano próprio" (the fallback of §11, before "IA do workspace"), the switch "Emprestar este plano a
quem não tem um" (before "Atende outras pessoas"), its monthly budget where something bills per use, and who may use
it. A value that changes is one row that opens its choice in a dialog (a sheet on the phone). Alone in a personal
workspace, lending and the audience are not shown.

## Amendment (2026-11-11): a teammate's skills on its settings card (§4)

Asked to give an agent a skill or take one away, the right hand had no card for it: skills were left for later in the
amendment of 2026-11-07. They are now lines of `propose_settings_change` (`add_skills`, `remove_skills`, by the name
Settings › Skills lists, the exact name before one that differs only in punctuation), one `skill` line per skill with
its id in `skillId`, its name in `label.to` and whether the agent has it on as `from` and `to`. They are decided as on
the agent's page, where only who manages agents changes skills (`admin`; `setAgentSkills` also takes the agent's
owner, the page doesn't). They apply at once with Undo when the person who asked may, else wait on the card, sent on
with "Pedir a um admin". A name no installed skill has is refused with the names there are, and a skill removed
before the click leaves the row out of date. The notice to the proposer and a refusal's lesson say each skill on or
off by its name. An applied card refreshes every open agent page's skills (`agents.changed`), since that page saves
its whole list. The right hand's own skills can't be changed (it has no skill tools), and its delegated decisions (ADR
0139) never take a skill line. Nothing reaches its grants, the Vault or any secret: a skill is instructions an agent
opens, under the agent's own tools.

## Amendment (2026-11-12): every agent asks for its own settings, always with a click (§4)

### Context

An agent that needed a skill installed in the workspace but not on for it told the person to open its page and turn
it on by hand, and said it couldn't ask on a card. `propose_settings_change` is any setup agent's tool (ADR 0139), but
it reads as teammates' settings and loads only with the setup tools, and installing a skill from an agent's card left
it off for that agent. The owner decided that agents edit their own settings when a person approves.

### Decision

- **`request_settings_change`.** Every agent but the right hand has it in every run a person is behind: no scope, like
  `request_permission`, so a run in a channel's thread holds it without the setup tools. Like `request_permission` it
  speaks for the agent (`ELSEWHERE` in the run policy), so a routine's run, or one fed by what a routine read, never
  asks for it. Its definition waits with the
  conversation's rarer tools (ADR 0043: up front, the whole card's schema would add about 3,800 characters to every
  run) and what the agent can do names it, so the agent calls it by that name (`use_tool`). It takes any line of the
  settings card (skills, channels and how it answers there, model, AI account, budget, owner, who talks to it, name,
  look, who it reports to, archiving) and has no `agent` field: its only target is the agent that calls it. It posts
  the same card, read as the agent's own (`chat.body.settings_request`, "Pede uma mudança nas próprias configurações"),
  whose rows are decided as before (`SETTING_GROUP`, "Pedir a um admin" for whoever can't). A skill on and off at once
  is refused, and a refusal lists at most 20 names. The right hand keeps `propose_settings_change`, its wider reach and
  its fixed list of its own settings.
- **Always a click.** An agent's own row never applies at once, even when the person who asked could make the change
  and wrote it themselves: the agent may be acting on text from an email, an issue or a web page, so it never widens
  its own settings without a person's click. Its card gets no look from the right hand either (ADR 0139 §2 already keeps
  an agent's own settings the person's). A receipt that changed skills, from this card or the right hand's, is undone
  or redone only by who manages agents (`requireMayUndo`): never the agent's owner, as on its page. "Desfazer tudo"
  checks every receipt of the card before undoing any, so it never undoes part of one and then refuses.
- **What it says.** The capabilities and the tool tell an agent that lacks a skill, a channel, a model or another
  setting of its own to offer the card, never to list manual steps or say it can't ask. `load_skill` on a skill
  installed here but off for the agent, and `offer_install_skill` on a link already installed, point to the card.
- **An install from an agent's card can turn the skill on for it, in the open.** The install dialog opened from
  `offer_install_skill`'s card shows a box, on by default, "Fica ligada para {{agent}}" (web and phone), and sends that
  agent (`forAgentId`) only when it is checked and only on an install from the card's own link: a link typed over it, a
  repository picked under "Escolher do GitHub conectado", or a link to the screen that merely names an agent turns
  nothing on (`cardInstallAgent`: the card that opened it is kept in this tab's session on the web, through connecting
  GitHub, and in memory on the phone). The box shows only for a live agent other than the right hand, the ones the
  server would turn it on for. The server marks each pick that takes a name already used (`replaces`), and the dialog
  says so: "Substitui a skill X já instalada" (it becomes a new version for every agent that has it) or "Substitui a
  skill X removida". A removed skill installed again from a link comes back on for none of its old agents (their
  assignments turn off, `source: "url"`): the link may hold anything under that name. A restore, or a save by hand or
  from a .zip, still brings its agents back. The server turns it on for the card's agent when the installer may change
  its skills, never for an agent archived or gone nor the right hand, and announces `agents.changed`. Otherwise the
  install still stands and the agent asks for it on its own card.

### Consequences

- What the card still can't carry: connector apps (`propose_instruction_change` for teammates, `request_permission`
  for itself), mailboxes, databases, computer access, Vault items, routines and instructions, each on its own screen
  or tool.
- One more line in what every agent can do (about 150 characters); the tool's definition loads when a run needs it.

## Amended 2026-11-12: it has a normal agent's tools (§4, §12, §13)

### Context

Its tools were a short list fixed in code (§4), so the one agent everybody talks to could not read the Vault, use a
connected app, a mailbox, a database or a skill, search the web, remember anything or post outside its DM. Asked for
any of these it refused or handed the work on, and a grant made for it on the server did nothing: `loadScopeKeys`
threw its rows away. The owner decided it has every tool an agent can have, by default, the Vault included.

### Decision

- **Every built-in scope an agent can be given, in code** (`RIGHT_HAND_GRANTS`): context, memory, the Drive (reading
  and writing), tasks, the calendar, skills, the wiki, routines, the Vault (seeing and editing) and the setup cards,
  with what was denied by name gone (`request_permission`, `share_artifact`, the memory tools, `web_search`,
  `web_fetch`, `post_message`, `send_dm`, `add_agent_to_channel`, long work's tools, `comment_issue`). A test fails
  when a new built-in scope is left out of the list.
- **Its grant rows count on top** (`loadScopeKeys` adds them to the list instead of replacing them): the apps every
  new connection gives every agent (`grantToEveryAgent`), a server connected by address, a mailbox, a database, a tool
  turned off (`deny:`). `request_permission` works for it as for any agent, and the refusal that said its tools were
  fixed is gone.
- **Its page shows and changes them.** `/agents/{id}` has two tabs for it: its settings (as before) and the agent
  page's own "Ferramentas e acesso" (apps, mailboxes, databases, built-in areas, approvals, skills), saved with the
  same bar. Its built-in scopes are held in code, so an area an admin turns off there is kept as denials of its tools
  (`setAgentAccess`), lifted when the area is turned on again; that covers the tools with no row of their own on
  the page (`UNLISTED_TOOLS`). Its setup cards are its job and have no area to turn off. The older save of scopes
  as a list (`setAgentScopes`) is refused for it, since it can't carry those denials. A save made from its grants as a list
  (`replaceableGrants`, an access proposal) carries the scopes it holds in code, so it turns none of them off. On the
  phone its profile lists what it may use, and a mailbox's owner gives or takes it there. Changing an app's level for
  it from the phone is not there yet.
- **Skills.** It loads the skills turned on for it. Its own skill is a line of its settings card like any agent's own
  (always a click), and an install from its card may turn the skill on for it. A skill's script needs a computer, so
  it reads a skill's instructions and runs none.

### What stays

- **No archive, no delete**, its instructions the product's, its owner the workspace's (§1). It is still in no channel
  and answers an @mention anywhere (§2): the router still never picks it. It posts with `post_message` where the
  person behind the run may post, a private channel included, as it already answers there by name.
- **Its workspace powers behind cards** (§4): the team, people, approvals and `workspace_action` are its alone, applied
  as whoever clicks.
- **No computer yet** (replaced the same day by the next amendment and ADR 0175)**.** `sandbox:run`, `browser:use` and `desktop:use` are not on its list, a row for one gives it
  nothing, its access tree leaves them out, `request_permission` never offers them and refuses a card that asks, and a
  call of one answers that it has no computer and to hand the work to an agent that has one. `agents.machine_id` stays
  null (`machines.ts`). A separate change gives it a computer of its own.
- **The locked turn on a plan** (`RIGHT_HAND_TURN`, §4) is unchanged: the CLI gets our bridge and nothing else. Every
  tool above is ours, served by the Tool Gateway on the server (the web tools fetch from the server, with no browser
  to fall back on), so the lock stops none of them. Long work is the same run going on in the background. Its turn on
  a plan is no longer told of a computer's own tools, which it never had there: not by the turn-end judge's means
  either, and its "What you can do" names no browser, no `git_clone` (left off its list) and no way to type a Vault
  login or pass a key (`describeCapabilities` with `noComputer`).
- **One person's things stay that person's.** One row answers everyone, each acting as the person behind the run, so
  what is one person's is used only in that person's own DM with it (`rightHandReader`, null anywhere else). That DM
  has one person and no agent but the right hand. A routine's own run counts as its creator where only they read what
  it says: only a routine's creator sets what it does. It works in its agent-only room (ADR 0053 §4), so what counts
  is where it speaks: a report to the creator's own DM with the right hand (not to the Drive), or a widget on the
  creator's Home or on a private board of theirs (ADR 0135 §8). A widget on a board others see reads as nobody, its
  draft's test too, since a confirmed draft keeps its tested data (ADR 0135 §16). Memory is still kept only from the DM itself. A run a routine's report or work woke counts as
  nobody.
  - **The Vault** (`vaultPersonOfRun`): a personal item for its owner, a team item for its audience, only in that DM.
    Called in a channel, or by a routine that reports anywhere else, it reaches only team items open to everyone and
    shared with it.
  - **A mailbox** (`personalUseCheck`; a person's own connection too, which no one else's run gets anywhere): only for the person who connected it, in that DM. Being in its audience opens
    no one else's mailbox, since its audience is everyone. Its routine watches a mailbox only when the routine's
    creator connected it (`watchesFor`, checked when the routine is saved and again as mail arrives, so a routine
    taken over by someone else gets none), and `create_routine` names only that person's mailboxes. The mailbox's
    row for it tells its owner that it uses the mailbox only for them (`mail.agent.onlyYou`).
  - **Tasks** (§13): `comment_issue` joins `list_issues`, `create_issue` and `update_issue`: in that DM, on a task
    the person sees.
  - **Memory**: `remember`, `update_memory`, `forget` and `save_how_to` work only in that DM, and what they save is
    that person's alone with fields that already existed (`scope_type = 'person'`, `scope_id` the person, and that
    DM as its only channel, a rule's too): read back in that DM for that person, never in another person's DM or in
    a channel, and changed or forgotten only by them there. A rule it keeps holds in the runs of the person who gave
    it and nobody else's, whoever decides its approvals (`rulesForPerson`, which filters by person before its cut of
    30). The DM as a rule's channel keeps it out of the lists of who reviews memory. One person's items never merge
    into another's, when saved (`findCandidates`) or in the nightly pass (`consolidateOrg`). `for: "team"` still
    asks to share with every agent, as the person's own choice, and is the one save it makes in a channel.
    Reflection and learning still skip its conversations (§2), so nothing is written for the team from what people
    tell it. Its page has a Memory tab on the web and the same lists on the phone, which show each viewer only
    their own.
  - **The Drive, the wiki and context** already read as the person behind the run (§12, §13), and writing follows
    the same rule.
- **Shared by nature, as for any agent open to everyone:** a connected app or a database is the workspace's, with one
  sign-in, so whoever may talk to it reaches what an admin gave it there. An admin narrows it on its access tab.

### Consequences

- This replaces §2's "its memory tools are denied", §4's "its tools are fixed in code" and "`add_agent_to_channel` is
  denied to it" (it is any agent's tool, with the rights of the person who asked and Undo), §12's "reading only" and
  "`request_permission` is denied", and §13's "no web or file writing, no `post_message` or `send_dm`, no long work".
- It also replaces, in the amendments of 2026-11-11 and 2026-11-12, "the right hand's own skills can't be changed"
  and the install box and `turnOnFor` leaving it out.
- Its prompt's "# Your tools" says what it has, that it has no computer yet, and that what is one person's stays in
  their own conversation with it. Its first paragraph no longer says it does no hands-on work: small things it does
  itself, work that is a teammate's job or needs a computer it hands on.
- It may now read a web page or an email and then act. Outside content marks the run as before (ADR 0117), so a
  change after it waits on a card, a send still asks a person, and its replies keep the scrub of §4.
- Its one budget on an API key (§13) now also carries the turns that read the web, write files and do long work for
  everyone who talks to it.

## Amended 2026-11-12: a computer of its own, a seat per person (§1, §4, §13)

ADR 0175 gives it a computer: on the workspace's own computer, where each agent is its own OS user, each person has a
seat (a stored id the computer takes for an agent's), with its own Linux user, home, browser profile and sign-ins.

- **§1 stands in the database, not in what it can do.** `agents.machine_id` stays null (it is still what its plan's
  settings read) and it still can't be given a computer by hand. Its tools use the workspace's own computer
  (`toolMachineId`), as the seat of the person behind the run.
- **Its computer's scopes are rows** it is made with (`sandbox:run`, `browser:use`, `desktop:use`), so its access tab
  and `request_permission` treat them like any agent's. This replaces "a row for one gives it nothing", the access
  tree leaving them out and the refusal of a card that asks.
- **A person's own seat only in that person's own DM.** Amended 2026-11-13 (ADR 0175's amendment): everywhere else (a
  channel, a widget, a routine that reports where others read) it works in one shared seat of the workspace, and a
  run nobody asked for in a person's own DM (a routine that reports there included) has no seat.
- **The locked turn on a plan is unchanged.** The CLI still gets our bridge and nothing else. The computer's tools are
  ours, and the server sends them to the seat. The hub refuses the agent's own id for anything but that turn.
- **Its prompt** says which of the three it has: this person's own seat, the workspace's shared one, or none yet.
- This replaces §1's "no computer tools, no desktop, no terminal as it", §4's and §13's "no computer", and the
  amendment above's "No computer yet" and "a skill's script needs a computer, so it runs none".

## Amendment (2026-11-12): work a person set up thinks with their AI (§11)

### Context

§11 gave a run with nobody behind it the workspace's AI and nothing else. A widget's build and a routine's run are such runs, so in a workspace where people brought their own plans and the workspace had none (or a plan that answers only its owner), every widget of the right hand read "no AI" although the person who made it had one, the same one that answered them in their DM.

### Decision

- **Whose AI.** A routine's run, a widget's build, and a run their work or report woke think for a person: of the people who set the work up, in order, the first still in the workspace for whom the right hand can think now (their own AI, else the workspace's as it would answer them in their DM), else the workspace's for nobody, as before. For a routine that is its creator. For a widget: who asked the change this run carries, then the widget's person (`dashboard_widgets.created_by_user_id`), then its routine's creator, each only while they still see its board. It is never "no AI" while one of these can think: a person whose own plan is signed out or away is passed over, not waited for.
- **Picked as it fires, kept by the run.** `rightHandWorkAi` (`ai-status.ts`) picks; a widget's check before its build (`widgetAi`) and the routine's firing use it, and the firing writes the pick on the brief (`RoutineBrief.aiUserId`, null: the workspace's). `rightHandPerson` reads it, so `resolveBrain`, `agentAiState`, the plan's refusal and the executor agree with the check that let the run start. A brief with no pick reads the rows instead (`ownAiPerson`).
- **A widget's person is who wrote its instructions.** An agent's `create_widget` records the person behind its run. Whoever rewrites a widget's instructions or moves it to another board becomes its person (`updateWidget`), and so does who asked a change that rewrote them (`update_widget`): one editor's words never spend another's plan. "Atualizar agora" by anyone builds the instructions as they are, on their person's AI. A change request thinks with its asker's.
- **Taking over.** "Atualizar agora" and a change request make the routine ready first (one whose creator left becomes the presser's), then check for an AI, so the person who takes it over is counted.
- **What the apps read.** `GET …/ai-status` keeps `background` as the workspace's for nobody, and adds `widgetsReady`: the right hand's widgets waiting for an AI, or stopped for the lack of one, whose build has one now, among the boards the viewer sees. The agent's state alone can't say it, since each widget has its own people.

### Consequences

- This replaces §11's "A run with no person behind it thinks with the workspace's" for runs a routine feeds. `plan_unattended` is left for work no person set up, or whose people are all gone.
- A person's plan now pays for builds nobody is watching, on the schedule they chose, and for readers of a shared board. It stops when they leave the workspace, lose sight of the board, or someone else rewrites the instructions.
- §11's consequence "a person's plan on a computer that is away doesn't fall to the workspace's" still holds in a DM. Unattended work does fall over, since nobody is there to read why it waits.

## Amendment (2026-11-15): it always has a runnable AI when the workspace has one (§7)

### Context

§7 (amended 2026-11-04) made the right hand the one agent that never falls back: whenever its plan couldn't think, its run failed with `no_ai`, and its routines too. A workspace could have a working AI next to it (an API key, or another plan on a computer that was online) and still read "Lodi has no AI". Two cases made that common. A plan the workspace's Claude was signed in with on a computer only (the CLI's own sign-in, which names no account, while the right hand thinks only with an account) gave its brain no computer at all. And `servingPlanFor` picked a plan by "mine, then most room", ignoring whether its computer was online or was the workspace's own, so a laptop that slept at night failed the night's routine.

`agents.machine_id` is null for the right hand by design (ADR 0175), so a readout of its row shows no computer whether it works or not. Its seats (ADR 0175) are for its tools only and are made on first use: neither was the cause.

### Decision

- **The plan it picks by itself.** `servingPlans` ranks the plans that may think for a person: on the workspace's own computer first (`workspaceHomeId`; in Cloud the always-on one), then on a computer online now, then their own, then the most room. `servingPlanFor` takes the first, for a person and now also for work nobody is behind (only plans that serve everyone), and also when the workspace's brain is a plan with no account. A plan signed in on Cloud's computer therefore thinks for the right hand without anyone choosing it.
- **The stand-in.** When its plan can't think now, `rightHandStandIn` (`right-hand.ts`) is the one place the order lives: another plan that serves the person on a computer online now (checked through the live status), else the workspace's API key (`modelReady`, the check the AI status uses). `agentAiState` returns `ready` with `standIn`, so the DM shows it available and routines run. `resolveBrain` returns the stand-in's plan (`BrainPlan.standIn`). Mid-turn (its computer dropped, its CLI failed) the executor hands the turn to the key as any agent's fallback does. Its CLI stopped for tools of its own (`tools_not_locked`) and a turn whose tools already ran there are never handed over.
- **One line, never silent.** A run that thought through a stand-in posts one quiet line under its reply, at most once per conversation every 6 hours (`postStandInLine`, `bodyCode: right_hand_stand_in`): "Answered with Acme OpenAI: Claude Max needs a computer.", with "Change", which opens its settings. The reply carries no fallback note of its own. Amended 2026-12-11: another plan of the same maker answering is the usual failover, at no extra cost, and posts no line. A line stays only when the workspace's API key (billed by use) or another maker's plan answered (`viaKind` `key` or `plan` in `meta.noAi.standIn`), in plain words ("The Claude Max account reached its limit, so I answered with the workspace's API key (billed by use).") with "See accounts", the workspace's AI accounts.
- **Nothing at all.** With no other plan online and no key, the run fails `no_ai` with its card as before. Its way out is the workspace's: on a billing hold the plan (`plan_hold`), otherwise Connect. There is no button of the right hand's own to give it a computer.
- **What can't think, shown.** The dialog that picks its AI lists, dimmed under the others, the plans it can't think with now, each with why: a computer's own sign-in, and an account on a computer that is away. On self-host, who may connect computers also gets "Connect a computer".

### Consequences

- This replaces "It never stands in on an API key" in §7's 2026-11-04 amendment, and §11's "a person's plan on a computer that is away doesn't fall to the workspace's": a person whose own plan can't think is answered by what can, with the line saying so.
- An API key may now be spent for the right hand without anyone choosing it, only while its plan can't think, and the line says so each time it starts. Its budget stops it as any agent's does.
- `mayFallBack` still excludes it: other agents' fallback rules are unchanged.

## Amendment (2026-11-18): the same AI choices and computer as any agent (§4, §11)

### Context

Its own AI could only be a plan signed in as an account. A person whose computer was already signed in to their plan
(the usual self-hosted setup, where people pair their own Mac or PC) could give any agent of theirs that sign-in, but
not their own DM with the right hand, so the only way left was an API key. Its DM also showed no computer, though it
has one since ADR 0175.

### Decision

- A person's own AI for the right hand may be the plan their own computer is signed in to (`account: null` with a
  plan's brain on `PUT …/brain`, scope `mine`), on a computer they paired, as for any agent they own.
  `right_hand_brains` keeps the computer (`machine_id`) when there is no account. It serves that person alone.
  `account: null` on its own, or `brain: "model"`, still goes back to the workspace's AI.
- The workspace's AI (scope `workspace`) still takes only a plan signed in as an account: it serves everyone, and a
  computer's own sign-in is one person's.
- Its DM shows its computer as any agent's: the header's computer button and the side panel's Computador, Rotinas
  and Tarefas, on web and phone. Its side panel's Como pensa stays the person's own AI. Its computer is never chosen:
  where the workspace has none, the panel says why and gives the way to one.

### Consequences

Self-hosted people connect their right hand's AI the way they connect any agent's. Its plan turns stay locked down
(§4): the same `chat` turn and runner check, now also on a computer's own sign-in.

## Amendment (2026-11-23): the router may pick it in a channel (§2, §5)

### Context

It was in no channel and the router never picked it, so a channel's question about setting the team up or how the
app works went to a channel agent that could not do it, or to nobody. The owner decided it answers in a channel when
it is the best fit.

### Decision

- For a person's message in a channel (`rightHandReaches`: a channel, not a DM or a task) that has at least one agent
  of its own that replies by itself, the right hand is one more candidate (`RoutingCandidate.rightHand`), described
  to the step by `RIGHT_HAND_ROUTING_ABOUT`, under the same audience rules. An agent's message never brings it in.
- It answers only when the step's scores pick it (`selectAgents`, at the full `minScore`, never the lower bar of a
  channel's only agent) or the person keeps talking with it (a reply to it, a follow-up). It is never the channel's
  only agent (R2), the failure default or the alone pick (R5, `bestPlaced`), nor counted as one of the channel's
  agents for those rules. A message for every agent brings it in only as the top pick, never as a second voice.
- A channel with no agent of its own is people talking: the router asks nothing there, as before, and an @mention
  still reaches the right hand.
- The receipts list it as having read a message only when it answers it, so channel messages don't all read "seen by
  Lodi".
- Its prompt's "Where you are" for a channel says it was named or found the best fit.

### Consequences

This replaces "the router never picks it" in §2 and in the 2026-11-12 amendment. Its channel runs work in the shared
seat (ADR 0175) and think with the AI of the person behind the message, as a mention's do.

## Amendment (2026-12-02): Lodi is masculine in languages with grammatical gender

### Context

Like every agent, the right hand stores no gender: the copy picks it from the name (`isFeminineName` in
`@agenteschat/i18n/format`), and "Lodi" reads as masculine. Its own replies had no such hint, so in Portuguese a model
could write about itself as "a Lodi" or "pronta" while the app around it says "o Lodi".

### Decision

- Lodi is masculine: "o Lodi", "do Lodi", "pelo Lodi", "ele" in Portuguese, and the same agreement in the other
  gendered languages. A workspace that renames it gets the gender of the new name, as any agent does.
- Its prompt states that gender (`genderLine` in `packages/engine/src/format.ts`, from the same `isFeminineName` the
  apps use), also when it answers another agent. Other agents' prompts leave it out: every run would pay for the words.
- The email that waits on a plan reads an agent's gender through that same function instead of a copy of it.

### Consequences

`packages/i18n/test/lodi-gender.test.ts` fails when "Lodi" reads as feminine or when a Portuguese file (apps, help,
legal, emails, push) writes "a/da/na/pela Lodi".

## Amendment (2026-12-02): its "Computador" row picks where it works (§4, §13)

The 2026-11-18 amendment kept its computer unchosen. Now, like any agent's, its "Computador" row picks where the
viewer's own place is: the workspace's computer or a computer the viewer connected (ADR 0175, amendment of
2026-12-02), on the web and the phone. The choice is each person's own and only for what they ask in their own DM.
Its channels, routines and every other run keep the shared place on the workspace's computer. Where workspaces have a
computer of their own and agents never live on a brought one (Cloud), the row has no choice, as for any agent there.

## Amendment (2026-12-02): its instructions are any agent's, and its block holds in every run (§1, §3)

### Context

People who wanted the right hand to work a certain way had nowhere to say it: its instructions were the product's,
its page had no Instruções tab, and an admin's change was refused. Its own block also loaded only when a person was
behind the run (who typed, or whose DM it answered): a run another agent's message started, in a channel or an agents'
room, read the generic agent block with no instructions. The owner decided it should differ from other agents only
where it must.

### Decision

- **One plain text of instructions, as any agent's.** `instructions` joins `RIGHT_HAND_EDITABLE`. Whoever may edit it
  writes them, by the same rule as its other settings (who manages agents; its owner, the workspace's owner), with the
  same size cap and audit as any agent. The web page gets the agents' own Instruções tab; on the phone its profile has
  an "O que o <nome> faz" row for who may change them, opening the same Editar screen and field other agents use.
  `propose_instruction_change` on itself (`my_instructions`) now applies like any agent's.
- **The product's prompt stays underneath and wins, invisibly.** The run reads its own block first, then
  `# Your instructions` as any agent does. Nothing on screen shows layers, a product block or precedence. What it may
  do is still decided in code (cards applied by whoever clicks, scopes, approvals), never by the text.
- **Its block loads in every run.** The run is for: who wrote; else the person behind it (`rightHandPerson`: in a
  person's own DM, that person; another agent's request; a routine); else nobody. With nobody, the block says so and
  holds no one's permissions, view or setup nudges: a stand-in (say, its owner) would show an admin's view of the
  team where others read it and frame another agent's text as a person's request, while its tools act for no one
  (`personBehindCall`). What only a
  person's own DM may hold (budgets, connected apps, its own features' blocks) stays in that DM: `inDm` now also needs
  that person to be its only reader. In an agents' room its block leaves "Where you are" to the room's own line.
- Its role, owner, built-in powers and permanence stay the product's, as does having no "Quem pode editar" list.

### Consequences

This replaces "its instructions are the product's" in §1, §3 and the 2026-11-12 amendment. A chat rule a person gives
it still holds only by its giver (ADR 0120) and never opens a card another person must decide. Other agents still
can't report to it (ADR 0148): `ask_agent` and `tell_agent` reach it, and those runs now read its block and
instructions.

## Addendum (2026-12-02): a webhook's run reads for nobody (§13)

A routine's run reads for its creator only where they alone read what it says (`readByCreatorAlone`). That no longer holds when a plain webhook's calls feed the run (`fedByWebhook`, ADR 0106): anyone holding the address wrote its text, so `rightHandReader` returns null even when it reports in the creator's own DM.

- **What follows.** No personal mailbox (`personalUseCheck`), no personal Vault item (`vaultPersonOfRun`), and `search_context` keeps the reach of a run nobody is behind. The creator's person-scoped memory isn't retrieved for it and their rules aren't applied (`ruleReaderOf`). Its prompt is the block of a run nobody is behind, not one built for the creator. The web asks first unless it never asks (ADR 0144 addendum of this date).
- **What stays.** It still posts only where its creator can, and approvals still go to them. Scheduled, manual, email and connector routines read for their creator as before.

## Addendum (2026-12-02): product answers come from the help pages (§3)

Every agent, the right hand included, answers questions about agentes.chat itself from the help pages the server already
ships (`@agenteschat/i18n/help`), not from facts copied into prompts.

- **`product_help`** (`packages/engine/src/product-help.ts`, `context:read`, read-only): a word match over the pages in
  the language of the person behind the run, with English beside it. Rarer words weigh more, a heading's twice. It
  returns the best three sections at most, each with its public docs link. No network, no database. A miss lists the
  pages and says not to guess. Only the pages of the server's edition (`HELP_PAGES`): a Cloud agent never
  answers from the self-host install, a self-hosted one never from the Cloud's managed computer.
- **One line in "What you can do"** for every run that has the tool: answer from it and link the page (or open the
  screen with `offer_open_page` when the run has it), say you're not sure rather than guess, and a computer, a server or
  a VPS is connected under Settings › Devices.
- **`AI_PLAN_ANSWER` is a pointer now.** It keeps the vetted stance on a provider's terms. Which AIs, when one sign-in
  thinks for several agents and how to switch come from the `ai-plans` page. Its old line "one sign-in thinks for every
  agent" was false for Cursor, Devin and OpenCode where each agent is its own OS user.
- The right hand's own lines point at Settings › Devices, where computers moved.

## Addendum (2026-12-04): every agent knows the app it works in

The help pages answered product questions only for an agent that held `context:read`, and nothing told an agent what
agentes.chat is beyond one line. An agent asked "where do I change this?" without the scope, or before it thought of the
tool, answered from memory.

- **`product_help` needs no scope**, like `web_search`: the pages are public, so every agent on every brain (API models,
  the computer brains through the engine's MCP bridge, the right hand, routines) has it. A person can still take it away
  (`deny:product_help`). A run an integration app's message started reads them unasked too, like the web (ADR 0252):
  they hold nothing of the workspace and fetch nothing.
- **A short map in the workspace block** (`PRODUCT_TOUR` in `context.ts`, in the cached prefix, about 260 characters): where
  people reach agents, what the sidebar opens and what Settings holds. Details stay in the pages.
- **A new page, `overview` ("agentes.chat at a glance")**, in all 14 languages: what agentes.chat is, every sidebar
  tool and every Settings section with the app's own words for them in that language, agents' pages, and the usual
  tasks. Its labels come from the app's strings, so the drift test on Settings paths covers it.

## Amendment (2026-12-07): its settings change when the person says so (§4)

"Every agent asks for its own settings, always with a click" (2026-11-12) and the team map's drag as a reviewed card
(2026-11-04) no longer hold: what a person who may make it asks for is made at once with Undo, an agent's own settings
included (ADR 0092, amendment of 2026-12-07). Deleting an agent always takes a click.

## Amendment (2026-12-12) · Personal model picker in the DM header (§11)

On web and desktop, the right hand's DM header shows the current model and opens the same personal choice as
"Sua IA" in its settings. This replaces "Como pensa" in the DM's Details panel. The choice still applies only to
the person making it. On the phone, the picker stays in the right hand's profile.

## Amendment (2026-12-12): a guard's stop is one turn, and whose Lodi answered (§4, §11)

- Grok's `use_tool` is read by its name key alone (`tool_name`, `tool` or `name`). It is ours as
  `agenteschat_agentes__…` (also with `mcp__` before it), or as a bare name that is none of Grok's built-ins or
  meta-tools: the `init` check already proved our bridge the only MCP server. A bare `use_tool` is our directory's only
  when the tool it runs passes the same check. Another server's name or `server`, a name in any other spelling, a
  built-in or `server_tool_use` still stops the turn, and the stop's reason (the name only) stays in the run's error
  step. One with no name waits for its result, which says who answered (ADR 0142 §5). `find_tools` gives the exact call
  (`{"tool", "arguments"}`).
- `plan_tools` names the tool in its line ("… outside agentes.chat (view_image)", from the runner's words, only as a
  name; amended 2026-12-25); with no name known, the line stays without one.
- `plan_tools` is one turn, not the plan: its way out is "Tentar de novo", never an API key. The turn starts over only
  if it did nothing that could happen twice: no message, no approval, no tool call but a look-up of our own
  (`find_tools`, `web_fetch`, `read_…`, `list_…`, `search_…`). Otherwise it is "ask again". A consultation that ended
  this way says that cause, not "no AI".
- When another agent asks the right hand, its conversation says whom it worked for and whose AI it took (the
  `thoughtWith` step), with names the viewer already sees.
- Its profile says how it works in four lines: acts as you, your chat and memory stay yours, thinks with your AI or
  the workspace's (left out where an AI picker already says it), acts for whoever asked in channels. Apps and databases an admin gave it work for everyone (behind an ⓘ).

## Amendment (2026-12-16): a task handed on is one row (§14)

Handing a task over makes it the taking agent's long work, and the conversation draws that work's hand-off line (ADR
0121, addendum of 2026-11-15): the two agents and how the work stands. The task's chip stayed beside it, so one task
showed twice, in two looks. A task whose hand-off line the conversation draws has no chip now: the line is the task.
It holds for the whole conversation, not only one message, since the chip sits on the message posted after the task
was made and the line under the run's last message here (`linedTasksOf` and `chippedTasksOf`,
`packages/client/src/lib/issues.ts`; `HandedTaskChips` on the web, `useChatRows` and `MessageRow` on the phone). A task
with no line here keeps its chip. Its `issue.created` receipt stays left out either way.

## Addendum 2026-12-21: `product_help` holds every setting, from the code

The help pages describe features. A setting with no page of its own (the sidebar's place for agents, a sound, a
chat look) was a string in the app and nothing more, so an agent asked where it is could not say, and the right hand
could not open its screen.

- **The settings map** (`packages/i18n/src/settings-map.json`, typed in `settings-map.ts`): every settings section by its
  own name and line, every tab of an agent's page, the right hand's settings and a channel's, each card or dialog on
  them, and in it each `SettingRow`, form field, labelled control and button that adds something. For each: the path a
  person clicks (team and personal words), the help line, its controls' words (a picker's choices), the permissions the
  section needs, the edition that has it and the `offer_open_page` page that opens it. A role's permissions are in it
  too, and a few places that aren't settings but are asked for as if they were (pausing every agent in the task manager,
  editing and deleting a message). It holds i18n keys only, so it answers in all 14 languages.
- **Made from the web app's source**, never written by hand: `bun run settings:map` (`scripts/settings-map.ts`) follows
  the components those screens render and reads their headings, rows and controls. The paths come from
  `settingsNavModel`, the permissions from each section's `allowed`.
- **Kept current by a test** (`apps/web/test/settings-map.test.ts`), so a setting added without remaking the map fails
  CI: the committed map must be what the script makes. A row or a control whose words it can't read, and a `SettingRow`
  on no screen it comes to, fail by name until they get a key or are listed as data, a form or another page's.
- **`product_help` searches it beside the pages** (at most three of each) and `page: "settings"` searches it alone. An
  answer is the path ("Settings › Appearance › Sidebar › Agents in the list"), the choices, the help line, who may change
  it and the page to open, in the words of the person's own screen. The words a question is asked with ("how do I turn
  off…") don't count, a setting's own name counts most, and "my…", "who can…" and "an agent's…" lead to the person's
  settings, the roles' permissions and the agent's page. A test holds the 20 plainest questions in English, Portuguese
  and German to the right place first.
- **Appearance is a page `offer_open_page` opens** (the phone's Você › Aparência), and its address opens the phone's
  screen. That card never repeats the text over it: its `why` is optional, left out when the text says the step, and the
  tool's answer says what the card reads.

## Amendment (2026-12-21): its name and handle are fixed, and it says what it is where people meet it (§1, §4)

Linked chats (WhatsApp, X) and the help pages reach the right hand by its name and handle, so a rename made it harder
to find there. Its name and handle can no longer change: `updateAgent` refuses a different `name` or `handle` with
`agent.right_hand_name` (the same values sent again pass, so a form that sends every field still saves), and a settings
card can't propose a new name. A workspace that renamed it before keeps that name and handle. Its web settings show
both read only, and so does the phone's edit screen.

What it is now shows where a person first meets it, besides its profile's four lines: under its name atop its DM
(`rightHand.dmLine`, one line, whole on hover), under its greeting at the top of the DM (`rightHand.intro.who`), as a
fixed row atop a channel's add-people list (it is never added, a mention reaches it and it acts for whoever asked),
and on the help page `right-hand`, which `product_help` reads in every language.

## Amendment (2026-12-21): it waits for a computer away for our own work (§7)

§7 fails the right hand's run at once when its plan's computer is away (`computer_away`), past a blip or a standby's
wake. Two kinds of away are our own doing and end by themselves, often after both graces are over: the workspace's own
computer (`managed`), which only our work takes away (its host rebooting, a restart, a wake its host holds up), and any
computer we say is away for our work (`moving`: a move, a restart, an update, its server's maintenance). Failing then
showed a person "the computer is down" for something they could not fix and that fixed itself minutes later, and
dropped routine firings and widget refreshes. Now a stand-in is still tried first, as before (`agentAiState`'s
`backSoon` is unchanged, so its status and the run's `resolveBrain` agree). With nothing to stand in, the background
status is `waiting`, not `no_ai` (`agentAiState`), and the run waits for the computer as any agent's does (the
executor's `waitsQuietly` in `brainUnavailable`) and goes on when the computer's hello resumes it
(`resumeRunsWaitingForMachine`). A computer a person connected, away for no work of ours, still fails at once with its
line, as §7 says.

## Amendment (2026-12-25): at its plan's limit it is any agent (§7)

§7 and the stand-in of 2026-11-15 treated the plan's limit as one more reason its plan can't think: the workspace's key
answered whatever "Continue with the API key when every plan is at its limit" said, and with no key the run failed on
its no-AI line, so the message had to be sent again after the reset. Every other agent waits there, and uses the key
only where that switch is on (ADR 0041 §6). Now the right hand does the same:

- **Order.** The person's next account and then another plan that serves them, as before. Then the workspace's key, only
  with the switch on and never for one model's limit alone (`rightHandStandIn`'s `scope`), in chats, background work and
  calls. Then its run waits (`waitForUsage`): the usual line says when it answers, the message menu can cancel it, and
  it goes on at the reset with no second message. A call says the limit, as any agent's does.
- **While it waits.** The minute's look (`wakeParkedWithRoom`) reads each of its parked runs for the person it answers,
  since its plans are each person's: once another plan that serves them has room, the run goes on there. A turn its plan
  cut stays with its own session.
- **Background work** at that limit is `waiting`, not `no_ai` (`agentAiState`), with the caps any agent's has. Work set
  up by several people (a widget's build) thinks for the first of them who can think now, and waits on the first one's
  plan only when none can (`rightHandWorkAi`).
- **The key refused, or the switch turned off meanwhile.** A key with no credit sends the run back to its plan also when
  it stood in from the run's start, and isn't asked again in that run (`standInRefused`). A run parked on the key at the
  limit (an approval, an answer, the budget) that resumes with the switch off goes back to its plan, in a fresh session
  told what it already ran.
- **The wait is that person's.** It doesn't put the right hand out of office for the others, whom it still answers. Its
  line (`usageQueue`) holds only what the viewer reads, with no count or account of the rest, "Don't run any" stops only
  that, and the notice of a plan silent about its reset goes to the person who waits.

Every other reason its plan can't think (its computer away, signed out, a CLI that fails) still stands in on the key
whatever the switch says, as the 2026-11-15 amendment decided.

## Amendment (2026-12-25): any agent makes a department (`workspace_action`, amending 2026-11-07 §1)

An agent asked to group agents under a new department could move itself into one that exists
(`request_settings_change`, `group`) but not make it: only the right hand has the catalog. Now every other agent has
`workspace_action` with one entry of it, `department` with `op: create` (`createDepartmentAction`). Its input schema
refuses any other action or `op`, `find` included. Everything else is the entry's own: the person behind the run needs
`manage_agents`, it is made at once with Undo when they asked for it, and otherwise a card waits for whoever may.
Changing, merging and deleting a department stay with the right hand and the app.

It has no scope, as `request_settings_change`, and its definition waits with the conversation's rarer tools
(`RARE_TOOLS`). The right hand's whole catalog keeps loading with its setup tools. The run policy names it beside
`request_settings_change`: a routine's run, and one its report started, can't use it, and on an agent that always asks
its card is the one question, with no approval before it.

What makes something the rest of the request may name (`makes`: a department, a role, a channel's copy), for the right
hand too, wakes the agent once it is made after the turn, by the check or by whoever applied its card: a call that named
it before was refused, and "create it and move into it" would stop halfway.

A department's card shows its lead, substitute and color, and is drawn with its mark. Its name is set under a lock per
workspace, so two made at the same moment never share one.
