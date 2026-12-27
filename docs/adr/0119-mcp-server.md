# 0119. agentes.chat as a remote MCP server for AI apps

- Status: Accepted
- Date: 2026-11-01
- Code: `packages/db/src/schema/apps.ts` and migration `0170_ai_apps.sql`; `packages/engine/src/apps/` (`urls.ts` addresses and scopes, `clients.ts` DCR, CIMD and how an app is shown, `oauth.ts` authorize, consent and tokens, `grants.ts` the bearer gate, Settings and personal tokens, `tools.ts` the six tools, the waits and the MCP handler); `packages/engine/src/net-guard.ts` (`fetchPublicDocument`, `pinnedLookup`); `apps/server/src/routes/oauth.ts` (discovery, `/api/oauth/*`, `/mcp`), `apps/server/src/routes/app/apps.ts` (consent and Settings API); the `via` line in `packages/engine/src/context.ts`; tests `apps/server/test/oauth.test.ts`, `mcp.test.ts`

## Context

People already work in their own AI app: a game developer in Unity or Blender asks Claude for help all day. Asking an agentes.chat agent for something means leaving it. Linear and Notion solved the same problem with a remote MCP server: the person pastes a URL into Claude, ChatGPT, Cursor or Claude Code, signs in, and the app can act for them. We want the same: "send this task to the marketing agent" from the local Claude, and the answer comes back.

## Decision

1. **A stateless remote MCP server at `PUBLIC_URL/mcp`.** Short, never changes, and the OAuth resource identifier. Streamable HTTP, POST only (GET and DELETE answer 405), JSON answers with a `Content-Length` (ChatGPT refuses a chunked JSON answer), no SSE and no session. `@modelcontextprotocol/server@2.3.1` (exact pin, Apache-2.0) serves the 2026-07-28 protocol (`server/discover`, which ChatGPT uses for every request) through `createMcpHandler` in JSON mode, and the 2025 protocol (`initialize`) through a stateless transport set to answer JSON. One `McpServer` per request, from the principal. The v1 SDK stays for the outgoing connectors.

2. **Our own minimal OAuth 2.1 authorization server**, ported from Dinzo's (TypeScript, on Bun), not `@better-auth/oauth-provider` + `@better-auth/cimd`. Better Auth stays the session of the consent page. Why:
   - a token must belong to one workspace (`org_id` on every row, a live membership check on every call); the provider binds a workspace only through the session and issues JWTs, whose revocation lags by up to an hour, and with a database read per call a JWT buys nothing;
   - at MillionSend the provider needed about eight hooks, each one a production bug (`offline_access` injection, scopes pinned at registration, resource seeding, host-bearing custom schemes, metadata sanitising, client updates, expired consents, tokens outliving their consent);
   - the CIMD fetch needs an SSRF guard either way;
   - its table names collide with the outgoing connectors' `oauth_clients` and `oauth_states` (ADR 0016).
   The cost is security code of our own, covered by Dinzo's test list and MillionSend's and Real Oficial's edge cases as tests.

3. **Discovery.** `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` (Claude asks the second first, ChatGPT documents the first) serve the same RFC 9728 document; `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` the same RFC 8414 one (no OIDC scopes, no id_token). `issuer` has no trailing slash and every address comes from one helper (`appsUrls`), so the metadata, the challenge and the address in Settings can't drift. `offline_access` is never advertised: refresh tokens are always issued, and the scope is dropped when sent. CIMD needs both `client_id_metadata_document_supported` and the `none` auth method advertised (Claude picks CIMD only then); the only auth method is `none`. Both documents are cacheable for an hour. A missing or bad bearer gets 401 with `WWW-Authenticate: Bearer resource_metadata="…/mcp", scope="read write"` and a JSON-RPC error `-32010` carrying the same challenge in `data.www_authenticate` and `_meta["mcp/www_authenticate"]` (a bare 401 may not start ChatGPT's sign-in).

4. **Clients.**
   - **CIMD** (an https `client_id`): https with a path, no user, fragment, IP literal or localhost. Fetched through `fetchPublicDocument`: every resolved address public, the socket pinned to one (IPv4 first, no fallback), the `lookup` answering Bun's `all: true` form with an array (Dinzo: `results.sort is not a function`), no redirects, 3 s, 64 KB, `application/json`. The document must name its own address, with 1 to 10 return addresses under the DCR rules; `private_key_jwt` connects as a public client with PKCE. Three fetches at a time, six waiting, then "busy"; a good copy kept 5 minutes, a failure 20 seconds (in memory), a copy under a day old used when a refetch fails.
   - **DCR** (`/api/oauth/register`): JSON up to 16 KB, 1 to 10 return addresses of at most 512 characters, no fragment: https, http on `localhost`/`127.0.0.1`/`[::1]` (no `application_type` needed: Cursor and Grok Bot send none), or exactly `cursor://anysphere.cursor-mcp/oauth/callback`; every other custom scheme refused. Cursor's three addresses register in one call. Always `none`. Only a cleaned name (no control, invisible or direction characters, 64 at most) and the return addresses are kept: never a logo, a home page or pinned scopes, so nothing else an app claims reaches a consent screen.
   - A loopback return address matches on scheme and path whatever its port (RFC 8252 §7.3), across the three loopback names.
   - `/api/oauth/authorize` sends parameter errors (response type, PKCE, resource) back to the app only once it has been issued a token; before that they stay on `/autorizar?erro=pedido_invalido`, since anyone can register any https return address and the endpoint would bounce links through this domain (RFC 9700 §4.11.2).

   | App | Way in | Notes |
   |---|---|---|
   | claude.ai, Claude Desktop, the phone | CIMD or DCR, `https://claude.ai/api/mcp/auth_callback` | One connector serves all three. |
   | Claude Code, VS Code, Gemini CLI | DCR, loopback (VS Code 33418, moves when busy) | Shown as "a program on this computer". |
   | Cursor | DCR with three addresses | `cursor://` shown as Cursor; 8-hour access tokens (its refresh is reported flaky). |
   | ChatGPT | CIMD with `private_key_jwt` | Public client with PKCE; QA gate G3 before its card ships. |

5. **Tokens.** Opaque: `aga_` access (1 hour, 8 for Cursor), `agf_` refresh (90 days, sliding), `agp_` personal, each 43 base62 characters; only sha256 is stored (enough for 32 random bytes, and it survives an `AGENTES_SECRET` rotation). Codes: 120 seconds, used once by an atomic update; a replayed code revokes every family it minted. Each family carries the access it was consented with and its access-token lifetime, fixed at the code exchange from that request (`app_tokens.scopes`, `access_seconds`): one app on two computers keeps each connection's own, and the `/mcp` gate enforces the family's within the grant's. Refresh rotates in a family: a rotated token presented again within 60 s while no pair it minted has been refreshed is a client's retry (two calls refreshing at once) and gets a sibling pair, the earlier ones left alive; the first sibling refreshed revokes the others; anything later revokes the family; an expired or revoked one is refused and leaves its family alone. The access token before a rotation stays valid until it expires (clients refresh with calls in flight). `/api/oauth/token` takes forms only, answers `no-store` and OAuth JSON even on a crash; `/api/oauth/revoke` always 200.

6. **One connection is one workspace**, picked on the consent page (`/autorizar?req=`, the web app's), the form's `orgId` checked again on the server (member, not paused). A grant per person, workspace and app, shared by its connections (disconnecting ends all of them; its scopes are the widest of theirs); connecting again reactivates it and revokes every token it had. Every revocation (Settings, a removed or departed member, a password reset, 90 days unused, a personal token revoked with itself) goes through `revokeAppGrants`, which takes the tokens and audits each grant. How the app is shown is computed from this request's return address and stored on the grant (Dinzo: the first registered address showed): `verified` (a CIMD document on a known app's own host), `https` (the return host, or a CIMD document's host anywhere else, its name unverified and checked), `loopback` ("on this computer", whatever document it names: any local program can present a known app's `client_id` with its own port), `app_scheme` (Cursor). A brand mark only from a verified address; an unverified name holding claude, chatgpt, openai, cursor or agentes off that vendor's host is flagged. A request answers once: a second answer (Back, a link scanner) is 409 and revokes nothing. Allowing sends the person an "App conectado" email, and so does giving a live connection write access (`apps.scopes_changed`).

7. **Tools act as the person.** `send_to_agent` (write), `wait_for_reply`, `list_agents`, `list_channels`, `read_conversation`, `list_recent_tasks` (read), through the engine calls the apps make, so every check is the person's own. None decides an approval, changes a setting or manages people; write tools aren't even listed for a read grant. A sent message carries `meta.via` (`{ kind: "app", grantId, name, brand, host }`, never accepted from a client), the agent reads "(sent by X through Y, an app connected to agentes.chat; the reply is read there)", and the send is audited (`apps.message_sent`). It also carries `meta.readOutside` (ADR 0117): the person authorized the app, so the run acts with their permissions and approvals go to them, but the text comes from their AI, which may carry what it read elsewhere, so learning treats it as outside content (low trust, the agent's own memory, never a person's words for `remember`) and what the run posts is marked as relaying it. Text others wrote comes back only in `untrusted_text` fields, cleaned and capped, fenced in the text block between `BEGIN MESSAGE <nonce>` and `END MESSAGE <nonce>` with any marker inside broken, under a notice that it is content. Descriptions state facts in English, with no directive words (a test), every hint as a boolean, closed input schemas without root combinators and without `$schema`; errors are tool results with actionable words, unknown failures reported and generic. **Waits** (send's `wait_seconds`, `wait_for_reply`): at most 45 s, subscribed to the channel before reading, a check every 3 s, ended by the client's abort; the run is the message's, the one it was delivered to, or that agent's active one in the conversation; an unknown status is `failed`; a run waiting for its computer or parked on a provider outage is `still_running` (nobody has to answer it), `waiting_input` only for a wait on a person; 3 waits per person, 20 per workspace and 200 per process, past that `still_running` at once. No progress notifications in v1.

8. **Limits and audit.** Per grant 120 requests a minute and 5,000 a day (429, `Retry-After`, JSON-RPC `-32013`, never a challenge); sending 20 a minute and 500 a day per person and workspace; authorize 30 a minute per address; register 60 an hour per address and 2,000 successful an hour in all; token 30 failures a minute per address and 60 refreshes an hour per grant, never keyed on success by address or client (one CIMD id behind shared vendor egress is everyone's). Audit: `apps.connected`, `apps.scopes_changed`, `apps.disconnected`, `apps.token_created`, `apps.token_revoked` (a system actor with a reason when the server revoked), `apps.message_sent`. A personal token with no expiry needs a sign-in in the last 10 minutes (403 `reauth.sign_in`). `/mcp` refuses JSON-RPC batches (-32600; MCP dropped them in 2025-06-18) so one request is one call, and counts tool arguments (10,000 elements at most).

9. **Data** (migrations `0170_ai_apps.sql` and `0171_app_token_family.sql`): `oauth_app_clients` (global, the schema test's allowlist), `oauth_app_requests`, `app_grants`, `app_tokens`, `app_sends`, each of the last four with `org_id`. Hashed: codes and tokens, nothing else. Hourly cleanup: requests a day past their end, tokens 30 days after expiry or revocation, registrations with no connection 90 days after their last use (apps keep their `client_id` for good, and an abandoned sign-in never gets the `invalid_client` that makes them register again), sends after 90 days, grants unused for 90 days revoked. A password reset revokes every grant of the person; a removed member's grants are revoked there and at their next call; deleting an account or a workspace cascades.

10. **Network.** `/mcp` reads no cookies and checks no `Origin` (a DNS-rebound page holds no credential; Electron sends `Origin: null`). CORS `*` without credentials on `/mcp`, the discovery documents and token/register/revoke, with the MCP headers allowed and `WWW-Authenticate`, `Retry-After` exposed; `x-agentes-client` is never allowed, so the phone app's CSRF rule holds. `/mcp/` is the same endpoint. An envelope-less `initialize` is served without a modern `MCP-Protocol-Version` header (it negotiates from its body), and an Accept without `text/event-stream` gets both (every answer is JSON). Bodies on `/mcp` are capped at 128 KiB in the app (16 MB in the compose file's Caddy and the nginx snippet; a signed-in connection's larger ones: addendum of 2026-12-25). `serverInfo` lists a 512 px PNG icon, then the SVG. Behind Cloudflare these paths are never challenged (a WAF skip rule; on the free plan an IP Access allow for Claude's `160.79.104.0/21` and ChatGPT's ranges). Waits under 45 s fit Cloudflare's 100 s.

11. **Self-host parity.** On in every edition with no new environment variable; SELF_HOSTING.md says which apps need a public https address (claude.ai, the Claude apps and ChatGPT call from their servers) and which don't, and that an http-only LAN server uses a personal token. `bun run smoke --apps` checks the resource document and the exact challenge through the proxies in front.

12. **Rejected.** JWT access tokens (no gain with a per-call lookup, slower revocation). SSE in v1 (JSON is simpler behind every proxy; progress can come later for clients that send `progressToken`). A per-workspace switch for AI apps in v1 (default-allow; admins see and revoke everyone's connections, and every send is audited: an open question for the owner). `private_key_jwt` (added with Dinzo's assertion rules only if gate G3 fails). One connection for every workspace (a token would act across tenants; connect again from the other workspace).

13. **QA gates before beta**, on production with the operator's own account: G1 claude.ai Free and Pro, Claude Desktop, the phone; G2 Claude Code with and without `--scope user` (CIMD or DCR, its loopback); G3 ChatGPT custom MCP on Business and Pro (its card ships after); G4 the Cursor deep link and its three-address registration; G5 Codex login (listed after); G6 the VS Code deep link and MCP Inspector (CLI and browser).

## Consequences

- The person's own AI app becomes a front door to the workspace, with the same permissions they have in the chat, visible in the chat ("via Claude") and in the audit log.
- We own an authorization server. Its tests pin every edge case met in Dinzo, MillionSend and Real Oficial; changing it means changing them.
- Settings → Apps de IA (web and phone), the consent page and the via tag are the web and phone work on top of this API.

## Addendum (2026-11-02): tools that create, for imports from an AI app

Copying an export prompt into another app and pasting its reply back breaks on every app's own format. The person's AI app already knows its agents, instructions, skills and routines, and it can connect here: told "connect `PUBLIC_URL/mcp` and create here the equivalent of everything you have", it does the import itself.

1. **A third scope, `manage`.** Scopes are a ladder: `read` < `write` (sends tasks) < `manage` (creates and edits agents, routines and skills). A request's widest scope brings the ones below it (`parseScopes`); none asked is all three. The challenge and both metadata documents advertise `read write manage`. The consent page offers "Criar e editar agentes, rotinas e skills" only when the app asked for it, never pre-selected: clients ask for every advertised scope by default, so `write` stays the pre-selected access and the person opts into `manage` (the import card says to pick it), with its line under Pode; personal tokens can take it too. A connection made before keeps what it had: reconnecting with `manage` widens the grant (`apps.scopes_changed`, the "App conectado" email).

2. **The tools** (`packages/engine/src/apps/manage-tools.ts`, listed only with `manage`): `import_summary` (what exists, by name: agents, skills, routines, channels; roles and skill descriptions, which others wrote, come back as `untrusted_text`, fenced like the v1 read tools), `create_agent` (name, role, instructions, avatar color, optional handle; owned by the person, on the workspace's default AI, `NEW_AGENT_DEFAULTS`, which the person changes later), `update_agent_instructions`, `list_skills`, `create_skill` (a SKILL.md, or Markdown with name and description apart; optionally turned on for an agent), `create_routine` (agent, instructions, a schedule phrase read by the schedule reader, optional channel, else the person's DM with the agent: a routine a person asked for posts where they asked), `add_memory` (a fact or preference for an agent), `create_channel`. `list_channels` stays the v1 one. Each calls the engine function the web app calls (`createAgent`, `updateAgent`, `saveSkill`, `setAgentSkills`, `createRoutine`, `addContextItemByPerson`, `createChannel`), so every permission is the person's: a member without `create_agents` can't create an agent, without `manage_agents` can't install a skill or replace instructions, and only an agent's owner or an admin writes its memory.

3. **No duplicates.** An item with the same name (an agent's, case-insensitive; a skill's; a routine's for the same agent; a channel's) comes back as `existing: true`, unchanged: a skill is never overwritten by an import. Each create also takes an `idempotency_key`: the same key on the same connection within 7 days returns what it made, read from the `apps.created` audit row (`details.grantId`, `details.key`), so no table or migration. Two calls with one key at the same instant can both create; a unique row per key is the upgrade if that shows up.

4. **Audit, limits, telling the person.** Each creation is audited as the person, `apps.created` with the app's name (`details.client`), next to the engine's own row (`agent.created`, `routine.created`…); `update_agent_instructions` is `apps.updated`. Creations are limited to 30 a minute and 300 a day per person and workspace, across their apps, on top of the connection's own limits. Each creation tells the person in their inbox: `app_created`, one notice per connection that merges while unread and sums what was made (`latest.created`), read as "Claude criou 3 agentes e 2 rotinas pelo app", opening the newest agent, else the newest routine. Inbox only, no push.

5. **Memory sent through an app is outside content.** Text that comes through an app counts as outside content (ADR 0117), even under `manage`: the app wrote it, the person may never have read it. `add_memory` (`addContextItemByPerson` with `viaApp`) writes only the target agent's own memory (scope `agent`, never the team, the workspace or a person), with `app` evidence (`ref` the person) and no `human` evidence, so the item is high trust for that agent (its runs use it, labeled an unverified hint) but unverified: `isPromotable` never turns it into instructions or org context, and team sharing (`shareAcrossAgents`) and skills (`promoteHowTos`) take only lessons and how-tos, which `add_memory` never writes. The Memory tab shows it under Aprendizados as "Enviado por … por um app de IA" (`origin.by: app`), with Editar and Esquecer: a person's save adds `human` evidence and confirms it (a reworded save makes a new version, an unchanged one confirms the same item in place), Esquecer archives it. Still through the judge that refuses text changing permissions, audited and in the notice.

6. **The import UX.** The import step (web onboarding, Configurações › Importar e exportar, Criar agente › Trazer agentes; the phone's onboarding and import) gives each source app two ways in, side by side above its steps: "Conectar com MCP" and "Só o pedido" ("Por arquivo" for apps that hand back a file). MCP is the default wherever the app takes a remote MCP server and apps reach this server; ChatGPT dots offers it without defaulting to it (a dot reaching a custom plugin is undocumented, and custom MCP on some plans is read-only); Paperclip and an agentes.chat export have no MCP way. The MCP way shows that app's own steps (`IMPORT_APP_CLIENTS` in `packages/client/src/lib/app-clients.ts`), with "pick Criar e editar…" at the sign-in step, then the request to copy, then the person's agents created since the step opened, arriving live (the agents list, refreshed on `agents.changed`). It shows only where apps on the internet can reach the server (`serverPublic` on `GET …/apps`: https on a public DNS name that does not resolve to a private, loopback or link-local address, `reachableFromInternet`, resolved once per process with `publicHostAddress`; a failed lookup counts as public and is tried again); a self-hosted server on a private host shows the request way and one line saying why. Self-hosters with a public https name get it too.

## Addendum (2026-11-03): a guide for every major app, the QA gates as a note

"Conectar um app" listed Claude, Claude Code, Cursor and "Outro app" (VS Code, and Codex behind a gate). It now has a card with step-by-step instructions for 23 apps that support a remote MCP server, from each vendor's own docs as of 2026-11-03 (third-party guides where the vendor publishes none: Perplexity, Le Chat, the Gemini app's plans, Copilot CLI).

1. **Two groups, most used first.** Chat apps: ChatGPT, Claude, Gemini, Grok, Perplexity, Le Chat, Raycast. Editors and terminals: Claude Code, Cursor, Codex, VS Code, Gemini CLI, Devin Desktop (formerly Windsurf), JetBrains AI Assistant, GitHub Copilot in JetBrains, Xcode and Eclipse, Zed, Cline, Warp, Goose, OpenCode, Visual Studio, Continue, Copilot CLI. "Outro app" stays last, alone, as the generic fallback with the token button. VS Code and Codex leave "Outro app"'s tabs for cards of their own.
2. **One data file.** Each app's guide is data in `packages/client/src/lib/app-clients.ts`: its steps (shared words in `apps.dialog.step.*` with the vendor's own menu paths, buttons and fields as values, kept in its English), the address or a command/config with the address in it, deep links (Cursor, VS Code, Goose), and its notes (plans, who can add it). The vendor's names aren't translated: they are what the person sees in that app.
3. **Sign-in.** Every app signs in through this server's OAuth (DCR or CIMD, §4) except three: GitHub Copilot in JetBrains, Xcode and Eclipse, and Continue, whose docs show only a header for a remote server, and Warp, whose sign-in returns to `warp://mcp/oauth2callback`, a custom scheme §4 refuses. Their guides put `Bearer <token>` in the config and offer "Criar um token pessoal".
4. **The gates no longer hide or mark a card (changes §13's "its card ships after").** Every app is listed with its guide, verified on production or not, and no guide carries a note about it. Still unverified: ChatGPT (G3), Codex (G5), the Gemini app (its return address), Grok (sign-in not documented), Le Chat (said to skip DCR when the client secret is empty), Raycast (a `raycast://` return address would be refused by §4), JetBrains AI Assistant (whether it signs in at all), Perplexity and Copilot CLI (third-party docs only), Devin Desktop and Zed (their return address isn't documented; a custom scheme would be refused by §4) and Cline (its docs show OAuth only in the CLI). A gate that fails on production changes that app's guide, or removes its card.
5. **Left out.** Microsoft Copilot Studio (a business agent builder, and no official mark to draw), and the consumer Microsoft Copilot (no documented way to add a server).
6. **Marks.** Thirteen new official marks in `packages/ui/src/brand/marks.ts`, each with its source: Grok, Perplexity, Mistral (Le Chat), Raycast, Devin, JetBrains, GitHub Copilot, Zed, Cline, Warp, Goose, Visual Studio and Continue, all path marks, so the phone draws them too.

## Addendum (2026-11-06): changing what was imported

The second pass of a migration is changing what came over. `update_skill` (a skill's body and description, as a new version, through `updateSkill`) and `update_agent` (role, name and look, through `updateAgent` and `setAgentAppearance`) join `manage`, audited as `apps.updated` and limited like the creations. Every permission stays the person's, and `create_skill` still never overwrites.

## Addendum (2026-11-16): the wiki, for scripts that keep pages current

A team keeps its knowledge in Markdown notes elsewhere (a git repository edited in Obsidian) and a script mirrors them into the wiki, so agents get the right page in their runs. The import makes a page once and never updates one that exists, a personal token opens only `/mcp`, and `/mcp` had no wiki: the script signed in as a member with a stored password and called the app's own API, which changes between versions (ADR 0056) and can't be scoped or revoked like a token.

1. **Five tools** (`packages/engine/src/apps/wiki-tools.ts`, `APP_WIKI_TOOL_NAMES`). With `read`: `list_wiki_pages` (the pages the person sees, most recently changed first, without their text: slug, title, folder, version, who changed each one last and when; `folder` keeps a folder and its subfolders, `updated_since` the pages changed since a time; 1 to 100 a call, an offset cursor tied to its filters) and `read_wiki_page` (by slug, earlier slug, title or id: the text, version, folder, tags, `locked` and `can_edit`, which is the save's own checks: `edit_wiki`, the lock, the editors). With `manage`: `create_wiki_page` (title, text, folder, tags), `update_wiki_page` (the text, the tags or both, with `base_version`) and `delete_wiki_page` (to the trash, for 30 days). Reading comes with every connection, as the other reads do; writing the wiki is managing, like creating agents, so `write` (sending tasks) doesn't bring it.
2. **As the person, through the web app's calls.** Each tool calls what `routes/app/wiki.ts` calls (`listWikiPages`, `getWikiPage`, `createWikiPage`, `updateWikiPage`, `deleteWikiPage`) with the person as the `WikiActor`, so a page's audience, its folder's, its editors, a lock and `edit_wiki` decide as they do in the app. A page outside the person's audience isn't listed, and reading, changing or trashing it is "You don't have access to this page" (`wiki.no_access`); off the editors' list it is `wiki.edit_limited`; a title whose address a page the person doesn't see holds takes the next free address, so a create never confirms a hidden title. `listWikiPages` gained `updatedSince` and `offset`, and orders by id among pages saved at the same instant (an import's batch shares one), so a list read in pages holds still.
3. **Optimistic saves, answered with facts.** A `base_version` behind the page saves nothing and is an error result that starts `version_conflict:` and carries `{"code":"version_conflict","current_version":N}`, as `send_to_agent` carries `retry_after`. The same text and tags save no version (`changed: false`). A title in use by a page the person sees comes back as `existing: true`, unchanged, with its version (as an import's items do, addendum of 2026-11-02 §3), so a script that creates what it finds missing never makes a second page.
4. **Audit, history, limits.** Each write is audited as the person with the app's name, `apps.created`, `apps.updated` (with `changed` and the version) or `apps.deleted`, target `wiki_page`, beside the engine's own `wiki.page_*` row. The version records the app in its note, with no migration: "through Vault sync: edited" (`noteThroughApp`), as an agent's says "by Theo, at Walter's request: edited"; `wikiNoteDetail` reads the action under either, so the history shows "editou" in every language as before. Writes are limited to 60 a minute and 1,000 a day per person and workspace, across their apps (`mcp:wiki:*`), apart from the creations' 30 and 300: a vault of a few hundred notes syncs on its first day, and the connection's own 5,000 requests a day still hold.
5. **Text others wrote.** The page's text comes back as `untrusted_text`, fenced and cleaned of hidden characters like every read tool's, up to the page's 200,000 characters; titles, folders and tags are cleaned too. A page written back from what was read loses those characters (an emoji joined by U+200D splits in two).
6. **The consent page says it.** "See the agents, channels and wiki pages you see" for every access, and under `manage` "Write wiki pages and move them to the trash as you". English and Portuguese changed; the other languages follow them through the translation tools (ADR 0122).
7. **Left out.** Renaming and moving (a sync sends a renamed note as a new page and trashes the old one), restoring from the trash, and changing who sees a page: those stay in the app. A notice for pages an app writes: the history and the audit already say who wrote it through which app, and `app_created`'s words for a page would be new in every language. The help page's list of tools, which every language keeps the same.

## Addendum (2026-11-26): `propose_first_agents`, and a workspace waiting for its first plan

The new onboarding asks the person's own AI for their first agents (ADR 0264): it connects here, finds the repetitive
tasks that take most of their time and sends three options, of which the person picks one in agentes.chat. That runs
before Checkout, while a new Cloud workspace is on the `payment` hold (ADR 0079), which refused the sign-in and every
tool.

1. **The tool** (`packages/engine/src/apps/first-agents-tool.ts`, `APP_FIRST_AGENT_TOOL_NAMES`). `propose_first_agents`
   takes `firstAgentsInput` (ADR 0264 §2): `about` and 1 to 3 options, each a name, role, why, tasks, apps, routine (its
   words and its cron), first-day deliveries and instructions. It creates nothing: it keeps the proposal for the person
   the connection acts as, through `saveFirstAgents`, audited with the app's name and limited to 10 an hour, and answers
   `{ received, pickIn, options, next }`, `pickIn` being `/onboarding` for an owner whose onboarding is open and the
   workspace otherwise. Since it only stores something for the caller, it is listed under `read`, so every connection
   has it. Its description says, without directing the model, that nothing is created and the person picks in
   agentes.chat; `appsInstructions` names it.

2. **The hold exemption.** A workspace whose only refusal is waiting for its first plan (`waitsForPlan`: the billing
   hold `payment`, shown, not being deleted) takes the consent (`consentView` no longer marks it paused, `decideConsent`
   allows it) and personal tokens (`createPersonalToken`), through `workRefusalBeforePlan`. Its connections' principal
   keeps a refusal, worded for the wait ("waits for its first plan… propose_first_agents is the one tool that works"),
   with `stillOpen: ["propose_first_agents"]`: that tool runs, every other one answers with the refusal as before, and
   the instructions say so. A suspension, a deletion, the `unpaid` and `ended` holds and every trust hold refuse as
   before. Once the plan starts the refusal goes, and the connection made during the onboarding keeps working.

3. **The apps.** The import's way in (`aiAppImport`) still says the workspace is held: its `manage` tools are refused
   until the plan. The onboarding's ask has its own helper (`aiAppAsk`), open on the `payment` hold.

## Addendum (2026-12-08): parity with the web app

A person connected through an AI app could send tasks and read, and a few `manage` tools created what an import needs,
but most of what the person does in the app (a routine's triggers, a channel's members, a connector, an agent's
approvals level, an approval) was missing, so the app sent them back to the browser. A connection now does what the
person may do in the app, with the same permission, and nothing more. It ships in three parts: A (routines, channels,
members, direct conversations, threads), B (connectors and MCP servers, agents' remaining settings, approvals, the
Vault's reads), C (everything else, and a test that keeps parity).

1. **One file per area, one tool per area.** Each area (`packages/engine/src/apps/*-tools.ts`) lists its tools with
   their scopes (`APP_ROUTINE_TOOLS`, `APP_CHANNEL_TOOLS`…) and registers them through `registerAreaTools`
   (`areas.ts`); a new area adds a line there and nowhere else. A tool takes an `action` enum and flat optional fields,
   which is how the app's API groups them and keeps every input schema closed with no root union; the engine names the
   fields an action still needs. Existing tool names stay, with new optional fields only, so connected apps keep working.

2. **Which scope.** Reads are `read`. Acting in a conversation as the person (posting, reacting, joining, leaving,
   threads, pins, answering a block, the inbox, tasks) is `write`. Every other change is `manage`. Each scope still
   brings the ones before it, and the consent page says it: `manage` is "Everything you can do", and the "never" lines
   now say what the person couldn't do themselves.

3. **The same call and the same check as the app.** Each action calls the engine function the route calls, with the
   person, and the check the route makes first (`managedWebhookRoutine`, `requireChannelAccess`…); a check local to a
   route file moves to the engine. A refusal is the route's own words. Confirmations are the app's: where it makes the
   person type a name (deleting a channel or an agent), the tool takes `confirm_name`; where it asks to confirm (leaving
   a channel, removing a member, deleting a routine, replacing a webhook's address or secret, turning its signature
   off, making a private channel public), `confirm: true`; without it the tool refuses with the dialog's words about
   what goes.

4. **Keys and audit** (`writes.ts`). Every change is audited as the person with the app's name (`apps.created`,
   `apps.updated` with `op` and `changed`, `apps.message_sent`), with the creations' notice and limits (30 a minute, 300
   a day; conversation acts count with `send_to_agent`'s 20 and 500). `once` runs an action once per `idempotency_key`
   on the connection within 7 days and answers a repeat with the first call's ids and outcomes and `repeated: true`,
   from the audit row, which keeps no text (names, topics, titles, votes: people who can't see the thing read audit
   rows); the same key on another action, or on a call with other arguments, is refused, never answered
   with the first call's result. One `writes.ts` serves every area's tools. Actions that make something new (create, duplicate, run now, a webhook's
   new address, secret or test, a post, a thread, a lesson, an answer, later invitations and connections) need a key;
   the others take one. Two calls with one key at the same instant can both act; a unique row per key is the upgrade.

5. **Approvals through an app (changes §7).** With B, a person who may decide an approval can decide it from their
   AI app. The app's model could approve what an agent asked for, with the person's own permission: the decision is
   recorded with the app's name and shown as "through <app>" on the card, on the web and the phone. The instructions
   say approvals are decided in agentes.chat, or through the app when that tool is listed.

6. **Secrets.** What the person sends in (an API key, a custom MCP server's headers, a connection string, a Vault
   value, a pasted webhook secret, an OAuth client secret) is write-only: never answered, in an audit row, in a repeat's
   answer or in an error. What we make (a routine's webhook secret, an integration app's token or webhook secret, a
   password link) is answered once with `shown_once: true` and kept nowhere on our side; a repeat with the same key
   answers `secret: null`, and the tool's regenerate action makes a new one. A routine's webhook address works as a key
   too (we keep only its hash): a change's answer carries it, its audit row doesn't, and a repeat answers it as null. Text others wrote (topics, instructions,
   task text, comments, page and file bodies, a webhook call's body) comes back as `untrusted_text`; a confidential
   message is its stub (`stubOf`).

7. **The size of `tools/list`.** With every scope it stays under the test's 60,027 characters: 35,000 after A,
   49,000 after B, 58,600 after C (60,000 until chat_actions' mark_unread added 27). Lengths, counts and ids are
   checked by refinements `tools/list` doesn't print
   (`text`, `int`, `list`, `ID` in `writes.ts`), a field has a description only where its name doesn't say it, and a
   tool's description says in one line what each action needs. C's tools take their fields in one `fields` object,
   listed by the `describe_actions` read tool.

8. **App-only.** Signing in, signing up, a password, a sign-in method, an email change; deleting or restoring an
   account or a workspace (each needs a code sent by email); accepting an invitation or asking to join (no grant before
   membership); AI apps and personal tokens (an app could give itself more access or outlive its revocation); paying
   (the MCP answers the billing link, payment stays on Stripe's page); delivering a sealed secret (it is sealed in the
   person's browser). C's parity test lists each of these routes with its reason, and fails on any app route that is in
   neither its covered list nor this one.

## Addendum (2026-12-09): a program on this computer, shown calmly

The consent page showed every program on the computer (Claude Code, VS Code, Gemini CLI) with a red alert saying its
name wasn't confirmed, plus a notice that any program there could take the access: the most common sign-in looked
like an attack, which no other app's consent screen does for a program on the person's own computer.

1. **Its name in the title, where it runs under it.** A `loopback` request reads "**Claude Code** wants to access your
   account", "A program on this computer" under it, with the computer's mark (never a brand). One with no name keeps
   "A program **on this computer**", and the lines that would name it leave the name out ("Send messages as you", "You
   can go back to the program"). Nothing can confirm a local program's name: any program on the computer can start a
   sign-in with a known app's `client_id` and a port of its own. So the name is shown as the program's own, never with
   a brand's mark, and the note before the buttons (3) names it.
2. **No reserved-name flag for a program on this computer** (`appIdentity`): it has no address to check the name
   against. The flag, and its red alert, stay for a site whose unverified name borrows a known one.
3. **One quiet note, the spec's warning for a program on this computer.** The MCP authorization spec (2025-11-25,
   Client ID Metadata Document Security, "Localhost Redirect URI Risks") says an authorization server SHOULD display
   additional warnings for `localhost`-only redirect URIs and MUST clearly display the redirect URI's hostname. A
   program on this computer gets its own line in place of the general one, naming the program the person should have
   just used, "Continue only if you just started this in Claude Code", with "Returns to localhost:PORT" under it: a
   muted line, no box, no red. Any other app reads "Continue only if you started this connection just now", with where
   the browser returns when the page hasn't already said it (a verified app's host is the address it returns to). The
   access options carry their titles only, since the "can" list under them says what the chosen one gives, and the
   line about disconnecting in Settings went: the "App connected" email links to the list.

## Addendum (2026-12-13): the consent page, shorter and on the sky

The consent page read as dense and unlike the app's other "connect" screens. This reverses the "titles
only" line of the 2026-12-09 addendum (3).

1. **No Can and Never lists.** Each access option carries its one line (`writeHelp`, `readHelp`, `manageHelp`, the
   same lines the personal-token dialog shows). What the app never does is one line, "Never more than you can do
   yourself", with the three "never" sentences behind its ⓘ. The "via {app}" fact on sent messages is no longer said
   here: every message an app sends still carries it.
2. **One note line before the buttons.** "Continue only if you just started this in {app}" (or "...this connection
   just now") and "Returns to {host}" are one muted line, joined as sentences. Neither is dropped: the spec's MUST
   (show the redirect's hostname) and SHOULD (warn for a program on this computer) still hold.
3. **The account line holds the workspace when there is one.** "Acme · walter@example.com · Switch account": the email
   only, no "Signed in as". With several workspaces the picker stays, labelled.
4. **The band.** The card opens with the team sky (ADR 0160): the agents a new workspace starts with (Theo, Ada, Lia,
   drawn from `PRESET_LOOK`, since the page is outside any workspace), asleep at night, and the app's mark on the white
   plate with pixels walking between them. The mark keeps `appMark`'s rules: a program gets the computer, and only a
   verified app its brand. On Allow day comes and the team wakes, and the browser goes back after `DAWN_MS` plus a
   beat (`LEAVE_MS`). On Cancel it stays night. Decorative: `aria-hidden`, what it says is said in words.

## Addendum (2026-12-13): a `manage` connection's messages are the person's words (changes §7)

`send_to_agent` and `send_message` through a connection holding `manage` no longer carry `meta.readOutside`: they are
the person's own words, as if typed in the app (ADR 0250, amendment of 2026-12-13), so an agent may set a routine, a
rule or a memory from them as from the app. A `write`-only connection's messages stay outside content as §7 says.
`meta.via` and the "sent through" line are unchanged. `add_memory` (addendum of 2026-11-02 §5) is unchanged.

## Addendum (2026-12-14): who sees and edits a wiki page or folder, read and set

The wiki's "Acesso" dialog sets who sees a page or a folder and who edits among them, for people, roles and agents.
Through `/mcp` the who-sees half was there (`knowledge` `wiki_audience`, `wiki_folder_audience`), but which agents edit
was always "every agent that reads", and nothing read the access back, so a connection had to send the person to the
dialog. A connection is meant to be as autonomous as the person in the app, so:

1. **Set.** `knowledge` `wiki_audience` and `wiki_folder_audience` take `agent_editor_ids` beside `editors`, and any
   of `role_ids`, `user_ids`, `agent_ids`, `editors`, `agent_editor_ids` may be null (everyone). They pass what the
   app's routes pass: a folder call sets the folder's whole access, as the dialog's Save (an omitted list is
   everyone); a page call keeps the page's agents when `agent_ids` is omitted, and its editors when both `editors` and
   `agent_editor_ids` are, so changing who sees alone still needs only to edit the page. Who sees is always said
   (`everyone`, or `role_ids` or `user_ids`): a default would open a page or close it. Same engine calls
   (`setWikiPageAudience`, `setWikiFolderAudience`), so the same people may (choosing agents or editors, and any
   folder, takes `edit_wiki` and `manage_roles`), the same checks hold (keep yourself in, only narrower than the
   folder above) and the same `wiki.page_*`/`wiki.folder_*` audit rows are written, beside the app's `apps.updated`.
2. **Read.** `read_wiki_page` answers `access` (`everyone`, `role_ids`, `user_ids`, `agent_ids`, `editors`,
   `agent_editor_ids`, null = everyone, and `follows_folder`), in the fields the writes take. `list_wiki_pages` with
   `folder` answers `folder_access` (`own` and the closest limited folder `above`, as the dialog shows them) to the
   people who may open the folder's dialog, and leaves it out for the others (`getWikiFolderAudience`).
3. **Budget.** The field details live in `describe_actions`; `tools/list` grew by 49 characters, under §7's budget.

## Addendum (2026-12-21): windows of minutes, never a day

A connection that writes all day hit §8's 5,000 requests a day. The window starts at its first call, so the 429 asked it
to wait the rest of the day: over an hour, with nothing saying which limit it was.

1. **Per connection**, 120 requests a minute and a number per 10 minutes: the workspace's own (`mcpCallsPer10Min`,
   which a billing service sets through the operator API's limits, ADR 0079), else `APPS_MCP_CALLS_PER_10_MIN`
   (1,000). No day window, so `Retry-After` is 600 seconds at most. The 429 says which limit it hit in its message
   ("at most 1000 in 10 min") and in `data` (`retry_after`, `limit`, `window_seconds`, `resets_at`).
2. **Per person and workspace**, the same: creations 30 a minute and 150 per 10 minutes, sending 20 and 100, wiki
   writes 60 and 400. A refusal names the limit and the seconds to wait, with the same `data`. Integration apps (ADR
   0251) count 1,000 calls and 200 posts per 10 minutes the same way.
3. **Keys.** Each window has its own key (`mcp:t:<grant>`, `mcp:send:<person>:<org>:<windowMs>`…): a day window's
   count left in `rate_limits` never holds a shorter window shut.
4. **A task changed** (`issue.updated`) is a routine event, so a routine can start once a task is saved: a person's
   change, or another routine's work, which starts the next routine and never itself, at most 20 runs a day of each
   routine from other routines' changes. The event carries the task's id and what changed (`changes`), never its text.

## Addendum (2026-12-25): files, opened and sent

An app got the name of a file and a link that needs the person's browser, and put none on a message. An upload through
`knowledge` past about 95 KB never got in: `/mcp` refused the request.

1. **Who.** `files` (`APP_FILES_SCOPE`) is stored with a connection's scopes at the consent, and with a personal
   token's when it is made, whatever the access picked: the page's words for each access name files. It is no access
   level: not in the metadata, not in what an app may ask for, and left out of the token answer's `scope`. A connection
   from before doesn't hold it, its refreshes neither, and its tools say to connect again; the app's older connections
   on other computers keep what they were allowed. Connecting again widens the grant, which is audited and emailed.
   A personal token from before is told to make a new one: it has no page to allow again.
2. **Opening.** `read_workspace` `file` reads what an agent reads (`fileForModel`): text, code, Office and OpenDocument
   files, RTF, books, emails and archives as text, a recording as its words, `inside` for one file in another. A
   picture comes as an MCP `image`, a PDF as its text and an embedded `resource`, once, beside the first part of the
   text. `noteForApp` takes the agents' own tools out of the reader's notes. 60 files per person and workspace every 10
   minutes; the later parts of a long text (`cursor`) count apart, 600 of them. `attachments` carry each file's id.
3. **Sending.** `send_message` and `send_to_agent` take `files`, 10 at most: a `file_id`, or a name with text or
   base64, stored in the conversation as the composer's uploads are, under the composer's own rule (a file the person
   uploaded, or one of that conversation). A refused message leaves none in the Drive and a repeated key stores none twice.
4. **Size.** A request whose declared length is past 128 KiB is read only for a person's live connection that can bring
   files (`files` with `write`, or `manage`, which uploads to the Drive), checked first, up to 15 MB (about 11 MB of
   files), 60 of them per person every 10 minutes. It takes four times its size of the room all uploads share
   (`withUploadRoom`), since its text, its JSON and its files are copies in memory; past it, it waits up to 30 s, then
   gets 503. Past 128 KiB every tool that waits for an agent answers `still_running` at once, so no
   request that large is held while an agent works. With no such connection it gets the 401
   challenge unread, so an app whose token ran out refreshes it. Integration apps (ADR 0251) and a request that declares
   no length keep 128 KiB.
5. **Confidential threads** (ADR 0190). A file made in one or on one of its messages is refused to every connection,
   an older one included: it isn't opened, changed, shared, copied, handed to an agent or put on a message, and no list
   or search names it. It is asked at each call, not when the file is indexed, since a thread becomes confidential
   after its files were stored. A folder with one in it can still be deleted: the file goes to the trash, unnamed.
6. **Budget.** `tools/list` grew by 594 characters.

## Addendum (2026-12-26): a file from the computer, past the model

`files` on a message takes base64, and the app's model writes a tool call letter by letter: a note fits, an 8 MB zip
never does. An app that works on a computer had the file on its disk and no way to send it.

1. **`upload_file`** (`write`, with `files`) takes a name and a conversation (`channel_id`, `person` or `agent`), checks
   that the person may add a file there, and answers a `curl` command and the `file_id` the file will have. The app runs
   the command, then puts that id in `files` of `send_message` or `send_to_agent`. An app with no shell keeps base64.
2. **The link** goes to `PUT /api/app-files` in an `Authorization` header, never in the address, where proxies log it. It
   is signed and not stored (`apps/file-links.ts`): the connection, the conversation, the file's name and id, good for 30
   minutes. When the bytes come the connection, its access, the person's place in the workspace and their permission are
   asked again, so disconnecting the app ends its links. It makes one file: sent again, it answers the same one.
3. **The bytes** go through the server, one 8 MB part in memory at a time (ADR 0328), up to 95 MB, since a proxy's own
   limit for one request is often 100 MB. A send cut short leaves no file and gives its room back. They count with the
   large requests of the addendum before: 60 per person every 10 minutes.
4. **Not under `/mcp`**, whose bodies the compose file's Caddy caps at 16 MB on servers already installed.
5. **Left out.** Links straight to the bucket: an app's sandbox often reaches only the addresses its person allowed, and
   this server is one of them. Larger files, in parts, until someone asks.
6. **Budget.** `tools/list` grew by 725 characters.
