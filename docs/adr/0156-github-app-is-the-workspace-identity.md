# 0156. The GitHub App is the workspace's GitHub identity

- Status: Accepted
- Date: 2026-11-07
- Amends: 0033 (the app is a connection by itself, removing an installation uninstalls it, the panel reconciles, only
  an installation made from agentes.chat links),
  0024 (the proxy's upstream permissions), 0116 (agents' commits are the app's bot's)
- Code: `packages/engine/src/git/github-app.ts` (tokens by permission sets, `installationToken`, `botIdentity`,
  `uninstallInstallation`, `installationStatus`, `installationOrigin`), `github-app-installs.ts` (binding, removal,
  reconcile, webhook),
  `github-app-settings.ts` (the server's app: env or made with GitHub's manifest flow, the manifest, its state),
  `github-call.ts` (`githubCallAuth`, `githubListingHeaders`, `appPermissionsFor`), `signature.ts`;
  `connectors/connections.ts` (`syncGitHubAppConnection`, `GITHUB_APP_AUTH`, `revokeConnection`), `connectors/mcp.ts`,
  `connectors/catalog.ts` (`sign`); `git/machine.ts` (bot author, the turn's credit line), `git/proxy.ts`, `git/tools.ts`,
  `git/co-author-tool.ts`, `machine-hub.ts` (`withAgentName`), `apps/server/runner/co-authors.ts`;
  `apps/server/src/routes/github-app.ts`; migration 0242; screens: `packages/client/src/lib/github-app.ts` (what the
  panel shows, shared by the web and the phone), `apps/web/src/components/GitHubAppPanel.tsx` (the panel and the
  server's app card), `ConnectFlow.tsx`, `Connectors.tsx`, `apps/mobile/src/features/connectors/GitHubApp.tsx`

## Context

In a shared workspace GitHub was connected by one person (an OAuth app, or a pasted token), so every agent opened pull
requests, issues and comments as that person: a member's agents wrote with another member's account. ADR 0033 had
built a public GitHub App, but only the git proxy, direct fetches and four of our own tools used its tokens, and only
next to a person's connection. GitHub's MCP tools, which do most of the writing, always went as the person.

## Decision

1. **Where a workspace's installation of the app covers what a GitHub call names, the call goes as the app.** Every
   GitHub MCP tool call asks for its token per call (`githubCallAuth`): one repository named, a token for that
   repository alone with the permissions of the tool's scope (`appPermissionsFor`); an account, or several
   repositories of one account, the installation's token; nothing named, the workspace's connection. Our own tools,
   proxy pushes and fetches already did. Pull requests, issues, comments, reviews, merges and API commits then come
   from `<slug>[bot]`. Where no installation covers the call, the workspace's account connection is used, as before.
   Permission sets are asked most first: a push asks for `workflows: write` and falls back to contents alone on an
   installation that lacks it; `actions.run` asks for `actions: write`, which an installation that hasn't accepted it
   yet refuses, and the account runs it. A person's Projects never go through the app (GitHub Apps can't reach
   them); an organization's do since the addendum below.
2. **The app alone is a GitHub connection.** Binding a workspace's first installation without a GitHub connection
   makes one (`auth_type = github_app`, no secret, the installations' accounts as `account_label`), every agent's
   like any first connection, so grants, "Aprovar sempre", the proxy URL, repository lists and approvals work
   unchanged. Its tools are listed with an installation's token. Connecting an account later replaces it (grants
   and rules move, as on Reconectar). Disconnecting an account while installations remain keeps
   the row as the app alone (same id, secret cleared, the token still revoked at GitHub); disconnecting the app alone
   unbinds every installation and uninstalls them. The last installation unbound ends it, as disconnecting does.
3. **Signature.** Every body an agent writes to GitHub ends with one line, in the workspace owner's language, naming
   the agent and the person it works for (who asked, a routine's creator, else the agent's responsável; members only):
   "Theo, agente de Ana no agentes.chat", inside `<sub>` after the marker `<!-- agentes.chat -->`, names escaped so
   they never mention or link anyone. An edit takes our earlier line out (the marker on a line of its own and the
   line under it), nothing else: a signed comment quoted in a reply stays the reply's text. It is added whichever
   token the call goes with, when the call runs: approval cards show the agent's own words. The tools that sign say so in the
   catalog (`sign`); a pull request without a body gets the line alone.
4. **Commit credit.** Commits credit the person (`Co-Authored-By: Name <id+login@users.noreply.github.com>`) only when
   they linked GitHub to sign in: the id from that sign-in, the login GitHub has for it now (cached for a day). Never
   their email; no linked account or no answer, no trailer. API commits (`push_files`, `create_or_update_file`) get it
   in their message; on agents' computers each turn says it next to where the turn starts, for the person behind the
   turn's run as the signature names them.
5. **Agents' computers.** With an installation bound, commits are authored as `{agent} (agentes.chat)` at the bot's
   noreply address, so GitHub shows them as the app's; pushes already went through the proxy with the app's token.
   Fetch tokens stay read-only. No token is handed to `gh` (below).
6. **The server's own app.** `GITHUB_APP_*` win. Without them the server's pinned owner, never on agentes.chat, creates
   the app from Settings with GitHub's manifest flow: a server page posts the manifest (agentes.chat's own app's
   permissions, in the addendum below; its addresses from `PUBLIC_URL`; the webhook off without https) to GitHub,
   which creates the app under their account and returns a code; `POST /app-manifests/{code}/conversions` gives its
   id, slug, client id and secret, private key and webhook secret, kept sealed in `instance_secrets` (`github_app`,
   AAD `instance-secret|github_app`, the slug as hint) and read again a minute after the last read. The flow is bound to the owner's session: a leaked
   state with someone else's code can't plant their app. The owner's account deletion removes it, like the Jev key.
7. **Remove means uninstall.** Removing an installation from a workspace also uninstalls the app from that GitHub
   account (`DELETE /app/installations/{id}`, best effort; the response says when GitHub didn't). Deleting the
   workspace uninstalls its installations with its other outside grants (`org.delete` retries one GitHub refused).
   A personal account's installation binds only for that account itself: collaborators on its repositories see it in
   `GET /user/installations` too.
8. **No webhook needed.** Reading the panel asks GitHub about each installation, at most once a minute per
   workspace: uninstalled there, it is unbound as `installation.deleted` does; otherwise its account, selection and
   suspension are refreshed. The webhook still works when set up; a suspension event follows what GitHub says of the
   installation then, so a delivery sent again later changes nothing. A repository change made on GitHub's own page
   comes back without our state and lands on the web app with nothing to finish.

9. **The app first, in every place GitHub is connected.** Where the server has the app, connecting GitHub (Settings ›
   Conectores, an agent's connect card, the phone's sheet) offers **O app agentes.chat** (recommended) before **Uma
   conta do GitHub**, which stays for what the app can't reach (a personal account's GitHub Projects).
   **Repositórios do GitHub** lists each account the app is installed on with its reach, **Gerenciar no GitHub** (GitHub's page of the installation, where
   its repositories are picked) and **Remover** (asked first, it uninstalls, and says when GitHub didn't confirm,
   with its page as the way out); a workspace using an account sees who agents act as today. GitHub through the app
   alone has no Reconectar and offers **Conectar uma conta do GitHub**; Desconectar says what happens to the app. The
   phone does the same: the install opens GitHub in the browser and comes back to the app, which finishes it. The
   server's own app is a card for its pinned owner (`setup`), made in the web's browser session; the other admins
   are told the owner can make it (`ownerCreates`, false on agentes.chat).

10. **Only an installation made from agentes.chat links.** Seeing an installation proves little:
    `GET /user/installations` shows an organization's installation to every member who can read one of its
    repositories, so a read-only member could link one made on GitHub itself (or kept there when its uninstall was
    refused) to their own workspace and write to every repository it covers. A new link therefore also needs GitHub's
    own word on the installation (`GET /app/installations/{id}`, signed as the app, `installationOrigin`): made at or
    after the install's state was issued (`oauth_states.created_at`, two minutes allowed for the clocks and GitHub's
    whole seconds), on the account the person sees. `setup_action=update` (an existing installation whose
    repositories changed) only refreshes one already linked to this workspace, never links one. Anything else is
    refused as `github_app.installed_outside` (`github_app_error=installed_outside`), whose words give the way out:
    remove the app on GitHub and install it again from Conectores › GitHub. An install that comes back without a
    state of ours (started on GitHub's own page, or approved there) is told the same. The phone's return doesn't carry
    `setup_action`, so there the creation time alone decides, which already refuses every installation older than
    the state.
    - **Why not Members: read.** The other way was to ask GitHub for the organization permission Members (read) and
      link only for an owner of the organization. Every installation would have to accept a new permission before it
      linked, and a role says who may install, not that this installation was meant for this workspace. The state,
      issued to this person in this workspace minutes before GitHub made the installation, says exactly that, with no
      new permission, and it covers personal accounts and refused uninstalls the same way.
    - **The request flow.** A member without rights on the account asks its owner (`setup_action=request`). The owner
      approves later on GitHub, after the member's state expired, so that installation is older than every state and
      never links: an owner starting the install from agentes.chat is shown the existing installation and refused. The
      account's owner installs from Conectores › GitHub in the workspace instead (as one of its admins), after
      removing an installation already approved on GitHub. The member's notice says who installs it and where.

## Consequences

- An agent's writing on GitHub says whose agent it is, on repositories the app doesn't cover too.
- One GitHub account's installation still belongs to one workspace (ADR 0033); a second one is refused with
  `other_workspace`.
- An installation made on GitHub itself never links, configured from agentes.chat or not (ADR 0033 bound it then): it
  is removed on GitHub and installed again from agentes.chat. So is one whose uninstall GitHub refused, or one approved
  from a request.
- The server's clock must stay within two minutes of GitHub's, or fresh installations are refused as made outside.
- Branch protections that restrict who may push or merge must allow the app.
- Display names are public in signatures on public repositories.
- The remote MCP server must accept installation tokens (github-mcp-server#1610, fixed 2025-12-17): checked with one
  real call before the Cloud turns it on.

## Not done

- **`gh` as the bot.** It would need a token with pull requests and issues but never contents (which would let a push
  skip the proxy), one installation per turn (gh takes one token per host), a way to hand it over without an
  environment variable (the agent user's own `hosts.yml`, system mode only), an optional `gh` field in `git.sync` with
  a protocol bump, and it could never be signed. Brains already reach the signed tools through the bridge.
- Assigning the pull request to the person, and listing repositories per installation in searches.
- A `prepare-commit-msg` hook for the computer's credit, if the instruction proves unreliable (the agent's own line
  got its hook: addendum of 2026-11-13).

## Addendum (2026-11-08): agents work on GitHub on their own, as the app

Agents read and write on GitHub without a person in the loop, within their grants, as the app. The app holds wide
permissions; each call still gets a token with only what its tool needs, and what is destructive asks a person.

- **The app's permissions** (agentes.chat's own app, and `githubAppManifest` for a server's): on repositories,
  Actions, Administration, Attestations, Checks, Code scanning alerts (`security_events`), Commit statuses
  (`statuses`), Contents, Custom properties (`repository_custom_properties`), Dependabot alerts
  (`vulnerability_alerts`), Dependabot secrets, Deployments, Discussions, Environments, Issues, Merge queues, Packages,
  Pages, Projects (classic) (`repository_projects`), Pull requests, Repository security advisories
  (`repository_advisories`), Secret scanning alerts, Secrets, Variables (`actions_variables`, not `variables`),
  Webhooks (`repository_hooks`) and Workflows, write; Metadata read; on organizations, Members read and Projects
  (`organization_projects`) write. Not asked: Codespaces (agents have their own computers, and Codespaces bill the
  organization) and an organization's administration, member management, secrets, variables, runners and webhooks.
  GitHub asks each installation's account to accept new permissions; until it does, calls that need them fall back
  (below). A server's app made before keeps its permissions until its owner adds them on GitHub.
- **Least privilege per call** (`github-call.ts`): the token is minted for the call's repository alone (or the account
  it names) with its tool's permissions (`TOOL_PERMISSIONS`), else its scope's (`SCOPE_PERMISSIONS`), sets asked most
  first. An installation that hasn't accepted a permission refuses that set and the next is asked; with none granted
  the account connection runs the call, and through the app alone the agent is told an admin accepts the new
  permissions on GitHub (Manage on GitHub) or connects an account. The new scopes and what they mint:
  - `repo.admin` (Manage repositories): `administration: write`.
  - `discussions.read`, `discussions.write`: `discussions` read, write.
  - `security.read` (Read security alerts): one permission per tool, the kind of alert it reads: code scanning
    `security_events`, Dependabot `vulnerability_alerts`, secret scanning `secret_scanning_alerts`, a repository's
    advisories `repository_advisories: read` (an organization's list is `write`: GitHub shows it only to who may
    write them).
  - `org.read` (Read teams): `members: read`.
  - `projects.read`, `projects.write`: `organization_projects` with issues and pull requests read (an item's title and
    fields are its issue's or pull request's), then `organization_projects` alone.
  - `repository_ruleset_read` (in `repo.read`): `administration: read` (rule suites), then metadata.
- **Organizations only.** GitHub Apps can't reach a person's Projects and create repositories only in an
  organization: a Projects call or `create_repository` goes as the app only on an organization's installation it
  names (`owner`, `org` or `organization`); on a personal account's, or naming none, it goes as the account, and
  through the app alone the agent is told it needs one. Projects' tools are no longer hidden through the app alone.
- **Toolsets** (`X-MCP-Toolsets`): `discussions`, `labels`, `code_security`, `dependabot`, `secret_protection`,
  `security_advisories` and `governance` besides the earlier ones (an unknown one is ignored by the server). The
  catalog takes the tools that use the new permissions: discussions (`list_discussions`, `get_discussion`,
  `get_discussion_comments`, `list_discussion_categories`, `discussion_comment_write`, signed), labels (`list_label`,
  `label_write`), security alerts (`list_`/`get_code_scanning_alert(s)`, `…_dependabot_alert(s)`,
  `…_secret_scanning_alert(s)`, `list_repository_security_advisories`, `list_org_repository_security_advisories`),
  rulesets (`repository_ruleset_read`, `create_repository_ruleset`), repositories (`create_repository`,
  `delete_repository`) and `get_team_members`. A tool the catalog doesn't list is still never exposed.
- **Approvals.** Deleting a repository and creating a ruleset (branch protection: who may push or merge from then on)
  are sensitive, like merges, workflow runs and reviews: every call asks a person, with its own title. Reads and
  ordinary writes run on the agent's grant: comments, issues, pull requests, labels, discussions, and creating a
  repository (GitHub's server makes it private unless the agent says otherwise).
- **Not done.** GitHub's MCP server has no tools for secrets, variables, webhooks, deployments, environments, Pages,
  packages, Dependabot secrets, merge queues or attestations, nor for dismissing an alert, classic branch protection,
  deleting a branch (our `delete_branches` asks a person) or a repository's visibility: the app holds the permissions
  for when it does. Notifications, gists and stars are a person's, which GitHub gives no app. Custom properties,
  forks, the global advisory database, Copilot and Code Quality wait for a need. An account connection's sign-in asks
  no new scope, so deleting a repository as an account fails (GitHub wants `delete_repo`). GitHub's REST schema for
  installation tokens doesn't list `repository_advisories` (its permissions reference does): one real advisory call
  checks that GitHub mints it.

## Addendum (2026-11-08): what happens on GitHub wakes the agent

The app subscribes to `issues`, `issue_comment`, `pull_request`, `pull_request_review`, `pull_request_review_comment`,
`pull_request_review_thread`, `discussion` and `discussion_comment` (`GITHUB_APP_EVENTS`, in `githubAppManifest`). An
app made before keeps the events it was made with: the server's owner sees in Settings › Connectors which to tick, with
its page on GitHub (`missingGitHubAppEvents`, from `GET /app`). `git/github-events.ts` does the rest.

- **Intake.** The webhook checks the signature, keeps installation events as before, and queues any other event agents
  hear as one job (`github_app.event`) per `X-GitHub-Delivery` (the outbox's dedupe key, kept with the finished row),
  so it answers at once and GitHub's Redeliver adds nothing. An event for an installation no workspace bound is dropped.
- **What agents hear.** A comment (issue, pull request, review comment, discussion), a submitted review with a body or
  a verdict, the app's bot asked to review, a pull request, issue or discussion opened naming the app (`@slug`), a pull
  request merged or closed, an issue closed. Never a bot's text (the app's own included) nor a body that ends with our
  signature line (an agent writing through an account's connection); a close by the app itself is an agent's own: an
  issue's is dropped, a pull request's only reaches the tasks it is linked to (addendum of 2026-12-25).
- **Which agent.** `github_items` keeps each item (repository and number: issues, pull requests and discussions share
  them) an agent opened or wrote on through its GitHub tools (the signed ones, and `open_pull_request`), with the
  conversation it worked from (a routine's run: where it reports) and the run (the last one on a task: a run GitHub
  woke, with none, keeps the one before, so a merge still names the task). The agent that opened an item keeps it;
  one only written on goes to whichever agent wrote last. Events on an item go to its agent, in that conversation; a
  merge or a close only to the agent that opened it. An agent taken out of that conversation since isn't brought back
  there, as a mention wouldn't be: the event is dropped, and so is "Pedir resposta" on an older notice
  (`github_event.agent_not_here`). A mention of the app on an item no agent worked on goes to the
  right hand, to hand on: in the DM of the member who wrote it, or for anyone else in the DM of whoever connected that
  GitHub account here (the installation's `createdByUserId`, while a member), where it wakes nobody until they ask.
- **Who is behind it.** A commenter whose GitHub account is a member's sign-in (`accounts`, `providerId` `github`), who
  reads that conversation (work handed to the agent in the agents' DM, which no person reads: who belongs to the
  workspace) and may talk to the agent, wakes it with them behind the run (the notice's server-set `refs.personId`,
  which `messageRoot` follows). Anyone else leaves a notice that wakes nobody (`refs.outside`), with
  "Pedir resposta" for whoever reads the conversation and may talk to the agent: once, a second notice with that person
  behind it wakes the agent. A merge or a close wakes the agent whoever did it, with nobody behind it but a member.
- **What the agent reads.** A `github_event` notice: the server's line ("Ana commented on PR #12 (acme/app) on GitHub",
  with the link), the GitHub text inside the outside-content envelope, and what to do: answer there with its GitHub
  tools (signed as always) and keep the conversation short; hand an unowned item on; bring its task in line with a
  merge or a close. A notice with GitHub text is outside content (`meta.readOutside`, ADR 0117), a member's own words
  included: the run it wakes posts and learns as one that read outside (low trust, ADR 0120), and so does a later run
  of that conversation. People see the same line in their language, the text and the link on "Ver". Conversation lists and
  notifications show that line with what they wrote (`previewMeta`, `bodyCode` `github_event`), never their words
  alone under the agent's name, and a push never quotes it.
- **Not done.** `pull_request_review_thread` (resolved threads) is subscribed but wakes nobody. Who wrote a review the
  bot left isn't known from a reply to it: the item's agent hears it. An edit to a comment wakes nobody.

## Addendum (2026-12-02): GitHub read every minute where its webhook doesn't reach

A self-hosted server on a private network (or with an app that has no webhook secret) never got GitHub's events, so its
agents heard nothing on GitHub. `git/github-poll.ts` reads GitHub instead, on the worker loop every 60 seconds
(`githubPoll`), whenever the server has an app and `githubPolls` holds: no webhook secret, or `reachableFromInternet
(PUBLIC_URL)` is false (the rule Telegram's `getUpdates` fallback uses, ADR 0170). Nothing to set. agentes.chat's
servers are reachable and keep the webhook alone.

- **What it reads.** Per workspace with a bound, unsuspended installation: the repositories of its `github_items`
  touched in the last 30 days and of its open code sessions, at most 25 per installation (`GITHUB_POLL_REPOS`), with
  the installation's short repository token (`issues` and `pull_requests` read, no new permission). Per repository:
  `GET /repos/{r}/issues/comments`, `/pulls/comments` and `/issues?state=all`, each with `since`, ascending by update,
  100 at most (the rest comes next minute); and `GET /pulls/{n}/reviews` for the 10 items agents opened there most
  recently (a number that answers 404 is an issue and isn't asked again). A merge or a close of an item an agent
  opened asks `GET /issues/{n}` once for `closed_by`, which the list leaves out. A pull request opened on a repository
  with an open code session asks `GET /pulls/{n}` once for its head branch, so one opened by hand from an agent's
  `agentes/*` branch reaches its code session (ADR 0215) as the webhook's would.
- **Cursors.** `github_poll_cursors` (migration 0379): per workspace, repository and stream, `since` (GitHub's own time
  of the newest item read) and the answer's `etag`. A stream's first look only sets `since` to now, so no backlog
  arrives. `since` is asked inclusively, so an unchanged answer keeps the same URL and comes back as a 304 to its
  ETag, which GitHub doesn't count against the rate limit. Fewer than 100 calls left in the installation's hour, a 429,
  or a 403 with `Retry-After` (GitHub's secondary limit) ends the workspace's round. Any other 403 is a permission the
  installation lacks (an install that hasn't accepted `pull_requests`): that stream is skipped, and so are that
  repository's reviews this round; the other streams and repositories are still read.
- **Same path as the webhook.** Each new item is shaped as the webhook's payload and goes through `githubAppEventOf` and
  `queueGitHubAppEvent`, so bots, our agents' signed text, who is behind the run, outside content and the right hand
  stay as above. Only comments new since the cursor count (an edit isn't news, as on the webhook).
- **Once, whichever comes first.** The job's dedupe key is now the event's own identity where GitHub's payload has one
  (`issue_comment:<id>`, `pull_request_review_comment:<id>`, `review:<id>`, `closed:<repo>#<n>:<closed_at>`,
  `opened:<repo>#<n>`), the webhook's delivery id otherwise: a webhook and a poll of the same event, or the poll's
  inclusive re-read, queue it once.
- **The panel.** `GET …/github-app` says `polled`. Settings › Connectors on the web and the phone then add one line
  under the installed accounts: GitHub can't send its events here, agents check every minute on the repositories they
  worked on, and mentions of the app elsewhere aren't heard.
- **Not done.** Up to a minute late. Mentions of the app on repositories no agent worked on, review requests,
  discussions and failed checks on an agent's branch (`check_run`) aren't polled. Reviews past the first 100 on one
  pull request are missed. Several processes on one database each poll (deduped, at the cost of more calls).

## Addendum (2026-11-11): an organization's installation links only for one of its owners

Decision 10 ties a new link to an install started here, by time: GitHub made the installation after the state was
issued. Time alone doesn't say who made it. A member whose own install can't go through (GitHub turns it into a request
to the owners) still holds a fresh state while an owner makes the installation on GitHub, and
`GET /user/installations` shows it to them the moment it exists.

- **The rule.** Linking an installation on anything but a personal account also needs GitHub to say the authorizing
  person owns that organization: `GET /user/memberships/orgs/{org}` with their token from the callback, `state`
  `active` and `role` `admin`. Anyone else (a member, a billing manager, an invitation not yet accepted, an outside
  collaborator, whom GitHub answers 404) is refused as `github_app.owner_required`
  (`github_app_error=owner_required`), told what the request flow already says: the account's owner installs it from
  Conectores › GitHub in this workspace. The personal account rule and the time rule stay as they are. A return for
  an installation already linked to this workspace (a refresh) links nothing new and asks no owner. Nothing changes
  for agents: tokens are minted as before once it is linked.
- **The permission.** The call is made with the organization permission Members (read), which agentes.chat's app and
  `githubAppManifest` already ask (first addendum of 2026-11-08): no installation accepts anything new. Whether
  GitHub answers it to an app without that permission isn't in its documentation and wasn't probed. This revisits
  "Why not Members: read" in decision 10: the role is asked besides the state, not instead of it, and of the person,
  not of the installation.
- **When GitHub won't say.** A 403 links nothing (`github_app.owner_unknown`, `github_app_error=owner_unknown`):
  GitHub refused the app the answer. The likely cause is a server's own app made before it asked for Members, so the
  words tell whoever runs the server to add the permission on the app's page on GitHub and install again; an
  organization that blocked the app answers the same. Any other failure (GitHub down, a rate limit) links nothing
  either and reads as the plain "try again".
- **Not done.** Who made an installation isn't in what GitHub says of it (`GET /app/installations/{id}`), and the
  `installation.created` delivery that names its sender needs the webhook, which a server may run without (decision 8):
  the owner's role is what can always be asked.

## Addendum (2026-11-13): every commit an agent makes ends with its own line

Every commit an agent makes ends with `Co-Authored-By: Nick <noreply@agentes.chat>`, the agent's name (its handle when
the name has nothing left once made one line without `<`, `>` or control characters, as for a person) at
`AGENT_CO_AUTHOR_EMAIL` in `signature.ts`. That address is verified on agentes.chat's own GitHub account, so GitHub
links every agent's line to it. It stacks with the coding CLI's own trailer (Claude Code's `Co-Authored-By: Claude …`)
and with the person's credit of decision 4: the agent's line, then the person's, each never twice (compared in any
capitals). On by default on agentes.chat and on every server. The lines are written `Co-Authored-By`, the
capitals Claude Code uses (amended 2026-11-25; git and GitHub read the key in any capitals). A runner older than protocol
85 (`CO_AUTHOR_CASE_PROTOCOL`) takes only `Co-authored-by` and drops any other line, so the server sends it that; a
runner from 85 on takes either, as an older server sends.

- **API commits.** `push_files` and `create_or_update_file` end their message with both (`runCoAuthors`,
  `creditedMessage`), and so does a merge's `commit_message` when the agent writes one (`merge_pull_request`, the
  catalog's `sign`). A merge without one keeps GitHub's own message: a squash's lists the merged commits, lines
  included.
- **Agents' computers.** The hub puts the agent's line on every `exec`, `brain.turn` and `task.start` it sends
  (`AgentScope.coAuthors`, protocol 63), unless the workspace turned it off. The runner hands git, in the agent's own
  processes only, `GIT_CONFIG_PARAMETERS` with `core.hooksPath` at `<runner home>/git-hooks` and the lines in
  `AGENTES_CO_AUTHORS` (`apps/server/runner/co-authors.ts`, through `agentSecrets`): no repository and nobody's git
  config changes, so a person's own git on that computer (self-host's user mode on someone's laptop) never sees it.
  Every hook name is one shim that runs the repository's own hook of that name first, found by `git rev-parse --git-path
  hooks` with the env's config as it was before ours: a repository's `core.hooksPath` (husky's `.husky/_`) keeps working
  and keeps its hooks, and the shim never finds itself. A repository on Git LFS (an `lfs` folder in its git dir) with
  none of its own gets LFS's four (`git lfs pre-push`, `post-checkout`, `post-commit`, `post-merge`): LFS installs its
  hooks where `core.hooksPath` points, our folder, so in the agent's processes it never does, and without its `pre-push`
  a push would leave the files out of the remote without a word. `commit-msg` then adds the lines the message lacks
  (`git interpret-trailers --if-exists addIfDifferent`). One variable, never `GIT_CONFIG_COUNT`'s three: a CLI that
  drops variables named like a key (Codex's default `*KEY*` filter) would leave git a count without its key, and git
  refuses every command then. It covers the CLIs' and shells' commits in chat turns (delegated ones in system mode too,
  through the bridge's agent), `run_code` and skill scripts, background tasks and a mission item's commit at its end
  (the task's journal keeps the lines for it and for a start again). A live Claude Code process starts again, resumed,
  when the lines change; Codex's app server already does when its env changes.
- **Hook installers.** One run in an agent's process (lefthook, simple-git-hooks, `git lfs update --force`) writes where
  `core.hooksPath` points, our folder, and `pre-commit install` and `git lfs install` refuse while it is set. The
  computer brains' note (`COMPUTER_TOOLS_NOTE`) says to run them with `GIT_CONFIG_PARAMETERS=` before: the hooks land in
  the repository, where the shim runs them. What one wrote into our folder anyway is put back at the agent's next piece
  of work, so it never runs for another repository for long.
- **The turn's instruction too.** The line next to where a chat turn starts names every line (the agent's and the
  person's): an older runner has no hook, and `--no-verify` skips every hook. The person's credit stays on that line
  alone on computers: it changes from turn to turn, and a live CLI's environment is its first turn's.
- **The switch.** `organization_settings.agent_co_author` (migration 0262), on by default, and no screen: a person asks
  any agent, which calls `commit_co_author` (`on`, `off` or `status`, `git/co-author-tool.ts`). It acts at once for the
  whole workspace (each agent from its next turn), asks nobody at any approvals level (a `self` tool, as
  `set_reply_style`), and needs a person behind the run, a member of the workspace (a routine's run changes nothing).
  Each change is audited as `organization.agent_co_author_changed`: the agent, on behalf of the person who asked, the
  run and the conversation, `details.on`.
- **Not covered.** `git commit --no-verify` and `git -c core.hooksPath=…` on a computer whose turn had no instruction
  (a shell command, a task), git inside an agent's containers, and what people type in an agent's terminal or desktop.
  Git runs no `commit-msg` for a rebase, a cherry-pick or a revert: commits of others picked again get no line, and
  neither does a revert.

## Addendum (2026-12-03): GitHub's returns go back to the desktop app's window

Creating the server's app and installing it from the desktop app ran GitHub in the system browser and ended there, on
the web app, with the desktop window left where it was. Both now start with the window's `desktop:` + Conectores path
(apps/web `oauthReturnPath`, only in apps that take connector returns), kept in the manifest's signed state and in the
install's `oauth_states.returnTo`. The callbacks (`/github-app/manifest/callback`, `/github-app/callback` for
`setup_action=install` and `update`, and every refusal they say) finish in the browser exactly as on the web, then land
on `/desktop/back` with the app's link `agenteschat://desktop/connectors/oauth?org=…&state=github_app&code=created|installed`
(or `error=` the web's `github_app_error` reason): the tab says the person went back to the app, with a button when the
link doesn't open. The window's `/desktop/connector` says it as the web's return does, reads the GitHub app's state
again and opens Conectores. The manifest has no organization of its own, so the link names the one in its path. No
desktop release is needed: `deep_link.rs` already passes `org`, `state`, `code` and `error`. An update made on GitHub's
own page carries no state, so it still lands on the web app. The server app's setup card also says, in one line, that
the app asks for broad repository permissions while each call's token holds only what its tool needs (above).

## Addendum (2026-12-03): who owns the server's app, its face, and linking a person's GitHub account

- **Who owns it.** Creating the server's app asks who owns it on GitHub: the owner's own account (the default) or an
  organization they own, by its login (we hold no token that lists a person's organizations). An organization's
  manifest goes to `https://github.com/organizations/{org}/settings/apps/new`; the state carries the organization and
  the app's name, "{workspace} agents" in the owner's language (34 characters at most; GitHub asks again and says when
  a name is taken). `githubAppFacts` (`GET /app`) gives the panel the owner and the app's settings page.
- **Its face.** GitHub has no API for an app's logo, and a logo-less app's bot shows its owner's picture, so readers
  take its pull requests and comments for that person's. Creating the app lands on its page in Conectores, which asks
  for one: our logo to download (`/icon-512.png`, 512 × 512) and the app's settings page, where Display information
  takes it. A person's app installed on an organization also gets a line to move it there (Advanced › Transfer
  ownership: the same id, keys and installations).
- **Linking a person's GitHub account.** A comment on GitHub wakes an agent only from a member whose GitHub account is
  linked (`accounts.providerId = 'github'`), which a person who signs in another way never had. The app's own sign-in
  (its client id and secret, from the manifest conversion or `GITHUB_APP_CLIENT_*`) links it, so a self-hosted server
  needs no separate OAuth app: `POST /github-app/link` → `/github-app/link/start` → GitHub's authorize page →
  `/github-app/callback`, which tells this flow's signed state (`github-account-link`, ten minutes, the same person's
  session) from an install's. The row it writes is the `github` sign-in row, so where the server also signs in with
  GitHub it signs in too; one GitHub account maps to one person (`github_link.other_user`). The panel says whether the
  reader is linked, with Link; the app's page offers "This is me" to a person who owns the app on GitHub.
- **Sua conta › Formas de entrar** (`GET /me/sign-ins`, `DELETE /me/sign-ins/{provider}`) lists each provider linked,
  or linkable: GitHub through the app where there is one, the others through Better Auth's `link-social` (the same
  email only). Unlinking never removes the last way in (`sign_in.last`): a password, or another provider this server
  signs in with. A GitHub account linked through the app on a server without GitHub sign-in never counts as one.
- **Told every time.** Linking needs only a session, so a stolen one could link someone else's GitHub account, which
  then wakes agents as the person and, where the server signs in with GitHub, signs in as them. Each new link (not the
  same account again, nor one that fails) emails the person in their language: the login, when (their first
  workspace's time zone) and "This wasn't me", a random token kept hashed in `verifications` (`github-undo:`), single
  use, 7 days. Its page (`/email-undo?kind=github`, signed out, only its button acts since mail scanners open links)
  calls `POST /github-link-undo`, which unlinks that account, puts back the GitHub account the link moved away from
  (unless another person has it now) and ends every session of the person. A server that sends no email puts a
  `new_sign_in` row (`reason` `github`) in the inbox instead, which opens Sua conta, where Unlink is.
- **Phone.** Conta lists the linked providers with Unlink, and GitHub to link through the app. Linking Google or Apple
  needs a browser session, so it is on the web only.
- **Not done.** Choosing the organization or the name on the phone (it creates under the owner's account with the
  default name).

## Addendum 2026-12-04: the app's callback URL after the server's address moves

GitHub sends a person back from linking only to a callback URL saved in the app's settings, and no API reads or
changes them. A server on someone's computer can move from `:8443` to `:443` (ADR 0265), after which GitHub refused the
link ("The redirect_uri is not associated with this application").

- The saved app keeps the callback URLs it has on GitHub (`GitHubAppConfig.callbackUrls`): the manifest's, from the
  `PUBLIC_URL` it was made at. One made before gets its manifest's from its homepage on GitHub (`GET /app`
  `external_url`, the manifest's `url`), kept from then on. A `GITHUB_APP_*` app's are unknown: links go to this address,
  as before.
- `linkRedirectUri`: this address when the app has it; else, on a native server only, one it has on the same host name
  at another https port, which the old port sends here (308, ADR 0265; anywhere else that port may be another service,
  which would get the code); else nobody goes to GitHub: `POST /github-app/link` answers 409
  `github_app.callback_missing` with the URL, and a link started before lands with `github_link_error=callback` (also
  GitHub's own `redirect_uri_mismatch`).
- The owner sees "Callback URL" on the server's app (a step to set up again, web and phone): the URL to copy, Open app
  settings, and Done, try again, which keeps it (`POST /github-app/settings/callback`) since GitHub can't be asked.
  Anyone else linking is told to ask the owner, with the URL to copy.

## Addendum (2026-12-10): an event on a live work's item reaches that work

"Events on an item go to its agent, in that conversation" (2026-11-08 above) started a run beside the agent's long work
that opened the item: the work kept polling a pull request a person had merged meanwhile while the second run acted on
it too. Now an event that would wake the agent, about an item whose recorded run is a live work run in that
conversation, is delivered into that run (`deliverNoticeToRun`, read at its next step, `readOutside` as before). A work
held on a decision (an approval, a question) reads nothing new until it comes, so there the event still starts a run of
its own.

## Addendum (2026-12-25): a merged pull request closes the tasks it is linked to

A task whose pull request was merged stayed In review until someone moved it; only the tasks waiting on it heard.

- **What it does** (`settleLinkedPull`, `issues.ts`). Each task the pull request is linked to keeps how it ended on
  that link (`pullRequests[].state`, `merged` or `closed`). A merge moves a task In review to Done, and its history
  says who merged it. With something still open (`openOnTask`: a criterion unchecked, a sub-task open, another linked
  pull request not ended yet, work on it still going or stopped on something), the task stays In review and the
  history says that instead. A close without a merge only marks the link: it never closes a task, nor holds it open;
  opened again (`reopened`, or open on the poller's list), the mark comes off. Each end counts once per link, so a job
  run again, or GitHub's Redeliver, leaves a task someone reopened as it is.
- **Work still going.** Background work on the task, and any run linked to it or asked in its conversation that is
  queued, running or waiting for an approval or an answer: it may still open another pull request. When one of them
  ends done and nothing else is open, the task closes (`closeHeldTask`; a run's end queues it as `issue.work_ended`),
  unless someone moved it since the merge. The run whose own call made the merge is no exception: its task closes when
  that run ends. One that failed or was stopped leaves the task In review, for a person or for the next run on it.
  A run with no task reads nothing at its end. In the task's conversation only its assignees' runs are work on it.
  A merge while the task is out of review only goes in its history: someone wants more work on it.
- **Out of order.** GitHub doesn't deliver in order. A link keeps GitHub's own time of the last close or reopening heard
  (`pullRequests[].at`, from `closed_at`, else `updated_at`), and an older one changes nothing. A merge is final.
- **The agent is told what was done.** The notice of a merge that wakes the pull request's agent says its task is done
  already, or what is still open on it and to finish that first, or, with only work still going, that the task closes
  by itself. It never asks to close a task the merge left open.
- **An agent's own merge counts.** A pull request the app itself merged or closed reaches the job too, marked `own`:
  its tasks follow, the ones waiting on them start, and nobody is woken or told.
- **Who merged it.** GitHub's `merged_by`, since a merge queue's bot is the event's sender: the member it is linked to,
  or for the app the agent whose call merged it (its `pr_merged` outcome). Anyone else's row is written as whoever
  linked the pull request, with their GitHub login (`textParams.login`), which the apps show in the author's place, and
  the right hand names that login too.
- **Linked after the merge.** Every merge heard is kept as a `pr_merged` outcome (with no agent when no agent's call
  made it), and linking a pull request reads it: the task is settled then, as the event would have.
- **One pull request, any address.** A link is kept as `https://github.com/<owner>/<repo>/pull/<n>`, and compared
  without regard to case, `www.` or the page after the number.
- **Limits.** Only what the server hears from its GitHub App. Without a webhook (`git/github-poll.ts`) that is the end
  of the pull requests an agent opened through its GitHub tools: one opened by a person or with the `gh` command never
  closes its task there. A pull request that merged before the server kept merges, or was closed without merging before
  it was linked, has no `state` and counts as open.
