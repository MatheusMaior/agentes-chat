# 0109. One permission model, the web for every agent, and giving up needs evidence

- Status: Accepted (built: the server, the runner, the web and the phone app)
- Date: 2026-11-01
- Amends: ADR 0053 (§2 and §3 and the addendum of 2026-10-31: a routine's `read` access is gone, no run gets the read-only computer profile for who woke it), ADR 0097 (a new `untried` verdict, a routine's report held once, the judge reads `means` and `tried`)
- Code: `packages/engine/src/routine-brief.ts` (`routineAccessOf`), `tools/run-policy.ts`, `mission-worktree.ts` (`missionTurnPermissions`), `apps/server/src/engine.ts` (`turnPermissions`), `apps/server/runner/mcp.ts` (`PLAN_DENY`), `apps/server/runner/brain.ts` (`PLAN_BUILTIN_TOOLS`), `web-tools.ts`, `browser/tools.ts` (`readPage`), `context.ts` (`HOW_YOU_WORK`, the routine block), `capabilities.ts` (`## Your means`), `tools/directory.ts` (`turnMeans`, `find_tools`), `continuation.ts` (`untried`, `triedCalls`, `untriedNudge`), `hand-off.ts` (`holdUntried`, `handOffHolds`), `executor.ts`, `autonomy-report.ts`, `packages/config/src/schema.ts`, the web and phone routine forms

## Context

A weekly routine asked an agent to research the news about a company and summarize it. The routine had been created to only look and tell, so its run had no web: the runner's `plan` profile removed Claude Code's `WebSearch` and `WebFetch`, the run policy held the browser back as "it can send data out", and the prompt said "no web". The agent called `find_tools` once, found nothing, and handed the problem to a person. The continuation judge graded that hand-off done ("said plainly what it couldn't do"), and a routine whose `hand_off` already posted was never judged at all.

Two causes, both general: the run had no means, and nothing made it use the means it had. Other agent products keep reading the web even in their most restricted profiles, tell the model that an empty result means vary the attempt, and define a blocker narrowly. Research and design: the owner's evidence folder (`resourceful-agents-research.md`, `resourceful-agents-design.md`).

## Decision

The owner's decision: **one permission model, the agent's own.** It overrides the design's links-only rule, URL caps and read tiers for routines.

1. **No more read-only runs.** Every run of an agent can do what the agent can do, whatever started it (a person, a routine, a webhook, a task's end, another agent). `routineAccessOf` reads every routine as `act`; the column stays (no data migration) and an old client's `read` is accepted and ignored. The access choice is gone from the routine form on the web and the phone and from `create_routine`/`update_routine`. The computer's `plan` profile is only a mission's (before Start and while a write item runs, ADR 0044): routine and unattended turns work. Governance stays at the agent: its tools and connectors, scopes, computer, audience, and each tool's approvals; sensitive or outward actions still ask a person; a routine still never manages routines, reminders, channels, secrets or permissions and still reaches only its creator's rooms and agents; text a routine read (`fedByRoutine`) keeps credentials refused and masked and every connected-app write and mail send asking; injected text never grants permissions. A routine's prompt now may be changed only by its creator (anyone else takes it over first), since every routine reaches what its creator reaches.
2. **Web reading for every agent.** A core `web` source, no scope, so every agent has it and a person can still deny one tool (`deny:web_fetch`): `web_search` (titles, links, snippets) and `web_fetch` (one GET through the public-URL guard on every redirect hop, 10 s, 2 MB, HTML to text, a block or captcha said as such with the alternatives, which is a refusing status or a short HTML page that asks for a check, never a page that only speaks of one; 20,000 characters a call, a cut saying how many are left, `offset` to read on and `find` for the passages that mention some words, with their offsets: whole words, accents ignored, the exact phrase in page order, else the places where most of the words meet, a word weighing less the more often the page has it; `offset` and `find` calls reuse the run's last download of that address for 5 minutes, so offsets point into one text). Both are `external` (their output reaches the model as data). Search providers, the first that answers: `BRAVE_SEARCH_API_KEY`, `SEARXNG_URL`, the agent's own browser when it may use one (Google, then Bing, then DuckDuckGo on a captcha, a block or a page that didn't open, a site off the agent's list included), DuckDuckGo's HTML page. Computer brains reach them through the engine's MCP bridge, and Claude Code's own `WebSearch`/`WebFetch` are allowed in `plan` too. Every call is a run step (the Tool Gateway's) and a usage row (`kind` `agent`, provider `web`, cost 0, `billedTo` `platform`: never the agent's budget; the readers of model calls, the model line under a reply, the usage summary, plan usage and telemetry, leave provider `web` out). Provider-native search (a model's server tools) is not used.
3. **The browser** is every run's wherever the agent has browser access; no routine-specific hold.
4. **One prompt for every brain.** `HOW_YOU_WORK` says: an empty or blocked result means change the words, the source or the tool; check your tools, computer, browser, terminal and teammates before saying you can't; a real blocker is only something a person must give (a code, a sign-in, a payment, a permission, a decision); say what you tried. A generated `## Your means` block lists what the run really has (`turnMeans`: web, browser, terminal, tool directory, teammates), never a means it lacks.
5. **`find_tools`** with no match, or only weak ones (the best match has under half the query's words), lists the general means, with the teammates the person behind the run (or the routine's creator) may talk to and their roles.
6. **The controller's `untried` verdict.** The judge reads `means` and `tried`: each tool call of the run with its argument and outcome, from the gateway's run steps (API brains, and computer brains' calls to our tools through the bridge) and from a computer brain's own tools. Those arrive as `brain.event` frames of type `tool_call` with `executed` (Claude Code's `Bash`, `WebSearch`… since the runner's parser forwards Claude Code's own tools, an older runner sends only ours; Codex's commands), which the executor keeps in `transcript.harnessTried`. "Couldn't" is done only after several different attempts or a person-only blocker; otherwise `untried` continues once with a nudge listing the means and the attempts (a second "couldn't" with no new tool call ends). A routine's `hand_off` judged untried is held once, before anything posts and outside the delivery's transaction: the tool answers with the nudge and the next `hand_off` always posts. The bounds are the existing ones (2 extra turns per run, 1 per routine; a hold uses the routine's one), and every judgment is recorded like any other (`follow_through`). The autonomy report counts untried nudges and those that acted after it and ended done.

## Consequences

- A routine that used to only look can now change things inside the workspace and reach its creator's agents. Existing "read" routines start acting on their next firing; approvals still guard what is sensitive or outward.
- DuckDuckGo's HTML page may answer the Cloud's addresses with a bot check, and its terms don't welcome automated use: the Cloud should set `BRAVE_SEARCH_API_KEY` or `SEARXNG_URL`. A self-hosted server works with no key.
- Runner change (`PLAN_DENY`, `PLAN_BUILTIN_TOOLS`): only a mission's planning turns notice it; a Cloud pin follows. No protocol bump: an older runner's `plan` keeps the web out, which is only a mission's planning now.
- Resilience is measured by `bun run eval:resilience` (real models, manual) and the autonomy suite's scenarios (fake provider, CI).

## Addendum (2026-11-01): asking a person goes through the same check

A second production case: asked to pull its owner's spend on one product from an external API with no connector, an agent on a computer with a browser searched the tool directory and the workspace, found nothing, and asked the person for the API's address and what the product's name meant. Both were on the web; only the API key was the person's to give.

1. **`ask_user` is judged like giving up** (`holdAsk` in `hand-off.ts`, wired in `questions.ts`). Before the card posts, one judgment (`ask_check`, recorded like every judgment) reads the question, the task, the run's `means` and `tried` and answers `findable` (what its means could find: an API's address or docs, what a name the person used refers to, a public fact, something in the workspace), `secret` (a password, key, token or code typed in the chat) or `person` (a decision, a preference, an approval, a payment, an access, a request ambiguous beyond finding, or `tried` already shows the search). A `findable` question is held once: the tool answers with the means and what it tried (`findableNudge`) and the run goes on; the next findable question is asked. A `secret` question is turned to `request_secret` (or, with no secure request at hand, the agent says which key it needs without asking for it in the chat). A findable question is held at most once; a `secret` question is refused every time (it is a refusal, not a nudge, so other holds don't spend it), and when the judgment fails a question naming a key, a token or a password is refused while any other goes.
2. **The controller's question card**: the turn-end judge's `untried` now covers asking a person for what its means could find, and `ask` only what the means can't find, so a turn that describes a findable need is told its means instead of turned into a card.
3. **The prompt** (`HOW_YOU_WORK`): before asking a person, find what you can, ask only for what only they can give, state an assumption when something stays unclear, and a secret always through `request_secret`.
4. **Codex and the web**: computer brains list our tools through the bridge (`bridgeToolsFor`, the gateway's own list), and the core `web` source has no scope, so Codex and Claude Code turns get `web_search` and `web_fetch` with the browser's tools. The production run predates this ADR's web source; no runner change.
5. **Measured**: autonomy scenarios S59–S62 (fake provider) and three `eval:resilience` cases (`ada-external-api-key`, `ambiguous-one-question`, `secret-never-in-chat`, graded on `request_secret` and on the questions that reached the person).
6. **A secret through the controller**: the turn-end judge has a `secret` verdict (the reply asks for a key, a token or a password in the chat, or needs one and hasn't used a secure request). Such a reply is neither posted nor made a question card: the run reads `SECRET_NUDGE` once (`request_secret` when it has it, otherwise say which key and where it is set up) and its next reply ends the run as it is. A routine's or an agents' DM run ends as `ask_elsewhere`. Scenarios S63–S64; `eval:resilience` fails a reply that asks for the key in the chat.

## Addendum (2026-11-03): no stop on a person-only step

§4's blocker line ("a real blocker is only something a person must give: a code, a sign-in…") is replaced: a step only a person can do is handed to them with its request, then the agent goes on, and `untried` covers a stop on it while the means can hand it over. See ADR 0097, addendum 2026-11-03.

## Addendum (2026-12-15): the brain's own web search first, the visible browser last

A production case: asked to research a subject on the web, an agent on a computer called `web_search` three times.
With no search service set, each call opened a search engine in the agent's own browser, which the person watched.
Google showed a captcha, so Bing answered, with a bot page that had its own frame (search box, menus, footer) and
not one result. That page passed as a result, so the agent got nothing and went on to drive the browser itself
through more search engines. The tool texts invited it ("read it in your browser", "search in your browser if you
have one").

1. **Native search on computer brains.** Claude Code turns keep its `WebSearch` (`NATIVE_SEARCH_TOOLS` in
   `runner/brain.ts`: work, plan, a code session, the owner's settings and a shared sign-in), allowed without our
   prompt tool: it only reads, and its calls count as outside content (`HARNESS_OUTSIDE`, ADR 0117). Its `WebFetch`
   stays off: our `web_fetch` opens only public addresses. Codex `plan` and `work` turns search live
   (`CODEX_LIVE_SEARCH`, exec and app-server), and each search is forwarded as a `WebSearch` call, so it is outside
   content and on the trail too. A locked turn (`chat`, `files`) has no web of its own. A computer brain never
   holds a confidential thread's text (ADR 0190 §6), so the confidential lock has nothing to add here.
2. **Our `web_search` is the fallback** where a brain has its own search, and the only search of API brains. Its
   providers now try DuckDuckGo's HTML page before the browser, and the browser last; a search engine's page counts
   as results only when it names another site's address (`listsResults`), so an empty bot page tries the next engine.
3. **Texts.** No tool text sends the agent to its browser to search or to read a public page. "How you work" and the
   browser tools say the browser is for pages that need a real browser (a sign-in, clicks, forms, a web app), never
   to search, read public pages or open files, and that a request to plan or schedule is answered with the plan.
4. **Not done here.** API brains still search with our tool: the providers' server-side search tools change the
   transcript's blocks and are priced per search. The Cloud's fallback is a real search service only once
   `BRAVE_SEARCH_API_KEY` or `SEARXNG_URL` is set.

## Addendum (2026-12-24): several pages at the same time

Asked to research a subject, an agent read ten pages one after another. Claude Code and Codex run the calls of one step
at the same time only for MCP tools marked `readOnlyHint`, and ours marked only `get_context`. Measured on Claude Code
2.1.353 and Codex 0.177.3 with a made-up `web_fetch` that takes 3 s, ten calls in one step: 30 s without the mark, 5 s
and 3 s with it. API brains already ran a step's reads side by side, four at a time.

1. **The mark.** The runner's bridge lists `web_search`, `web_fetch` and `image_search` as read only
   (`READ_ONLY_TOOLS` in `runner/mcp.ts`). `show_image` saves a file, so it isn't. An older runner goes on as before.
2. **API brains read ten web pages at a time** (`PARALLEL_WEB_READS`); a step that also reads a connected app keeps the
   four, because of the app's rate limits.
3. **One call reads up to ten pages** (`urls` on `web_fetch`), opened at the same time on the server, so it depends
   neither on how an AI runs its calls nor on how fast it writes them. They share 44,000 characters: the short ones come
   whole and the long ones get equal parts, each cut saying where to read on. A page that fails says why under its own
   address and the others stand. One the outbound check refuses is told by its place in the list, never by its address:
   an address in a web result counts as seen and could be opened next.
4. **What can't be shared waits its turn.** A search that falls to the agent's browser has one tab, so an agent's
   searches there go one at a time; a run makes at most four at once on DuckDuckGo's page, where a burst gets a bot
   check. The text of recent pages, kept for `offset` and `find`, is bounded by its size and no longer by eight pages,
   which ten read together would already push out.
5. **Claude Code's own search is found.** Claude Code 2.1.353 only names its `WebSearch` among its deferred tools, while
   ours is always listed, so agents called ours first and, with no search service set and a bot check on DuckDuckGo's
   page, guessed page addresses. The text of `web_search`, and its answer when it finds nothing, now say to load
   `WebSearch` with ToolSearch and never to guess an address.
6. **People see the sites while it looks.** Each page tells the conversation as it opens and as it ends (`agent.web`,
   `web-looks.ts`), by its site alone, never its path or query string: our `web_fetch` and the pages an AI opens itself
   alike (Claude Code's `WebFetch`, and what Codex opens in its own search, which was dropped before). The row that says
   the agent works counts them ("reading 6 sites…") and lists them under it, on the web and the phone (`webSites` in
   `packages/client/src/lib/web-sites.ts`): each site once, the first 12 by name and the others as a number. One that
   didn't open turns quiet in its place. The list only grows until the reply takes the row's place, so nothing in it
   moves. A search's results are not listed: the agent hasn't read them.

Measured with the real app and Claude Sonnet on one research question, no search service set: 53 of 90 pages failed to
open over four runs before point 5 (404 on guessed addresses, 403), 1 of 16 over three runs after it. Reading at the same
time saves what slow pages cost and little else: Claude Code starts each call as the model writes it, about 0.4 s
apart, so quick pages end before the next one starts, and one to three were open at once. Codex reads pages mostly
through its own search and rarely calls ours.

With `urls` (point 3), on the same day and one run each: Claude Code read ten given pages in two calls of five and
Codex and OpenCode asked for theirs together too, so what opens at once no longer hangs on the AI. OpenCode has no
search of its own: with no search service set, it looked for one for over three minutes.
