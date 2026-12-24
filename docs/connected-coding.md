# Delegate code changes from chat

Ask the agent in a channel, direct message or thread. With **Automatic**, the default, the agent can choose
among its authorized coding apps without a saved preference. Name the app in your message to request one.
For example, “@ada use T3 Code to fix the cart total in Shop and test the change.” The agent should ask
when more than one target or project fits, or before substituting another app.

A new request in the main chat gets its own thread. A request inside an existing discussion stays there.
The agent sends a brief to the selected project. The coding app owns the checkout, tools and coding session.
People who can read the conversation can see the project name, progress, questions, result and links. Pick a
conversation with the right audience and keep credentials out of the brief.

The built-in **Code** mode is being retired. You can still open and start sessions on the **Code** page during
the transition. To use T3 Code, Orca or Maestri, ask your agent in chat. On the web, the link below the Code composer
opens a chat with the selected agent.

## Connect T3 Code

1. In T3 Code, open **Settings → Sharing & access**. Enable T3 Connect for a computer behind a private network.
   Copy the public HTTPS MCP URL. A server running elsewhere cannot use your laptop's localhost address.
   See [T3 Code's setup instructions](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md).
2. Open **App store → Development → T3 Code**. Choose **Connect T3 Code** (**Connect** on mobile)
   and paste the MCP URL.
   A person who manages apps connects it for the team. If the team already has a connection, open it
   under **Settings → Apps** to share it with more agents without signing in again.
3. Authorize supervised work in T3 Code. Check which agents can use the connection and the access each
   one has. The team connection can initially include every agent. Limit it to those who need it.
   Under **Review access**, verify the tools below. Start with approval for changes.
4. Optionally set a default model in T3 Code for the project or the environment. The project's choice
   takes precedence. If neither is set, the agent asks you in chat which model to use for this session.
   Select an option or enter `provider/model`. Only the requester can answer. Skipping cancels the launch.
   Your choice leaves the defaults unchanged.
5. Ask the agent in chat. To set a preference, open the agent's **Settings → Computer → Coding app**,
   choose T3 Code, its connection and an optional default project, then save.

| Tool | Access | Purpose |
| --- | --- | --- |
| `t3_project_list` | Read | Choose a project |
| `t3_thread_read` | Read | Get the result, outstanding questions and pull request |
| `t3_thread_launch` | Approval or write | Start a supervised thread in a worktree |
| `t3_thread_send` | Approval or write | Continue in that thread |
| `t3_thread_interrupt` | Approval or write | Request a stop |
| `orchestrator_capabilities` | Optional read | Offer up to four available models when there is no default. Without this permission, enter `provider/model` in the answer. |
| `t3_pending_request` | Optional write | Read and answer a single question in the thread |
| `t3_project_create` | Optional approval or write | Register an existing folder on this computer |
| `t3_project_clone` | Optional approval or write | Clone a GitHub repository before registration. Requires `t3_project_create` too. |

If you leave `t3_pending_request` off or require approval for it, answer in T3 Code. Native permission prompts and
forms with several answers always stay there. Open the session from its details when T3 supplies a link.

Each launch requests a separate worktree. For a project with a Git remote, the base is the remote's default
branch as recorded in the checkout (usually `origin/HEAD`). For a local project, the base is `HEAD`. If T3 Code
rejects the base, check that the reference resolves to a commit in the project on the connected computer.

## Connect Orca

1. Open **App store → Development → Orca** and choose **Connect Orca** (**Connect** on mobile).
   Pair the Mac or Linux computer running Orca. If it is already paired, check **Settings → Devices**.
   Allow commands on the computer, enable code execution for the workspace and give the agent permission
   to run code. Anyone who requests work on a separate paired device
   needs ongoing access under that device's sharing settings.
2. Open a local Git repository in Orca. Keep Orca running under the same OS account as the runner, with a default
   coding agent installed and signed in. On a Mac, the runner finds the command inside `Orca.app` in Applications,
   registered or not. On Linux, `orca-ide` must be on the runner's PATH (in Orca, **Settings → General → Orca CLI**).
   Use a build with [Orca Orchestration](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/cli/orchestration.mdx)
   enabled. That CLI feature is experimental and may be missing in some builds.
3. The runner checks for the CLI every minute without opening Orca. Once it reports the CLI, the agent can
   discover Orca automatically. **Settings → Apps** lists each computer
   that reports the CLI and lets you run commands. To use it, ask
   “Use Orca on the Mac to add PDF receipts in Shop.” The agent can also find a computer from a previous
   Orca session or a saved preference. To set one, select **Orca** under **Coding app**, choose a computer
   and optionally a repository, then save.

Orca creates a worker and a worktree. Questions sent through Orchestration can be answered in the thread.
For a native permission request, open Orca on that computer. Local workers have no universal web link.

## Connect Maestri

Maestri connects through a personal computer you paired with agentes.chat. It can run on that computer
or on another machine the computer reaches over Tailscale. The cloud server needs no access to your tailnet.

1. Open **App store → Development → Maestri → Connect**. Pair a computer if needed, enable commands on it
   and choose it in the connection dialog. Use an up-to-date runner (protocol 121 or later). Check the
   computer's sharing settings. People who can use this computer and agents with permission to run code
   can use the connected Maestri workspaces. Workspace code execution must be enabled.
2. On the machine running Maestri, open **Settings → Wire** and turn it on. Leave **Pairing** open.
   On [Maestri Box](https://www.themaestri.app/en/docs/maestri-box), run `maestri-box pair` instead.
   The six-digit code works once and expires in five minutes. Use **Full control** without screen access.
   Read-only access cannot start coding tasks.
3. For Maestri on the paired computer, keep the default port (7434) unless you changed it in Wire. For a
   Tailscale connection, open **Advanced settings** in agentes.chat and enter the Maestri host's Tailscale
   IPv4 address and Wire port. Copy the full **Security key** including the colons from **Settings → Wire →
   Manual**. If necessary, enable Manual in Maestri to see the key. The password stays in Maestri.
4. Enter the six digits in the connection dialog and choose **Connect**. Keep the code out of messages.
5. Open the workspace in Maestri and set a default Quick Start preset for Claude Code, Codex, OpenCode
   or Gemini CLI. Sign in on the host. Use the plain command or the built-in Codex preset
   (`codex --no-daemon`). Try “@dev use Maestri to fix the cart total in the project Shop.”
   A workspace name or exact folder works even without a
   Git remote. Wire's workspace list does not supply the repository URL.

Each task has its own floor, terminal and conversation. With Git, Maestri can isolate the checkout in a
worktree. Without Git, floors can share files. Keep concurrent changes to the same files separate. Answer
questions in the chat thread and handle permission prompts in Maestri. Codex may ask for permission to
report its answer with `maestri say`. Keep the task's conversation and agent running in that terminal.
Stopping work ends that terminal's process and leaves its floor and files in place.

You can connect Maestri on several computers. Each computer can have one active Maestri pairing.
To disconnect one computer, choose it in **Settings → Apps → Maestri**. This stops synchronization for
that pairing and leaves the work on the host. Other computers stay connected. To revoke the device at the source, open
**Settings → Wire → Devices** in Maestri. After revocation, pair again and start a fresh task. The
[Maestri Wire reference](https://www.themaestri.app/en/docs/wire) lists the protocol's beta capabilities.

## Choose a project in chat

Try “@dev use T3 Code to fix the total in the project Shop” or “@dev fix the total in
https://github.com/example/shop”. You can give an exact project title, a repository link, an owner/repository
pair or an absolute folder on the connected computer. Repository matching depends on the Git information
the app shares. For a fork, use the link to your copy. Put the project name in quotes to require
that exact name even if it is missing from the app. In ordinary messages, the agent checks unquoted
names against the available projects so a phrase like “the project has a bug” can use your default.

If several projects fit, the agent asks in chat before opening the coding thread. Pick a repository or
computer, or supply the exact folder. The agent can then continue the original request. Without a project
in the request, the agent can use your saved project or the only project available on the chosen connection.
If the saved project has disappeared, choose again.

If the project is missing, check the selected computer and account. A failed lookup calls for checking
the connection and permissions first. If the list is empty or the project is absent, you can open it
in the app and ask the agent to check again.

- In T3 Code, with the optional tools enabled, you can also ask the agent to register an existing folder
  or clone a GitHub repository into a new or empty folder and register it. For example, “@dev clone
  https://github.com/example/shop into /work/shop on T3 Code and fix the total.” Give the full path on that
  computer. Use quotes around a path with spaces. Importing and starting work have separate permissions.
  If T3 Code cannot confirm a clone, check the folder before trying again.
- In Orca, open the local repository on the paired computer first.
- For a different project during an existing task, make a new request in the main conversation.
  Follow-ups in the original thread stay with its coding session.

## Request and follow work

Try “@dev fix the coupon calculation in Shop, add a regression test and open a pull request.”
Manage which repositories the connection can access in the coding app.

- Approve the agent's request if prompted. The server tracks progress even when you close the chat.
- The agent replies in the main chat and opens a thread under that message. The app logo sits next to
  one action. Choose **Follow progress** while the agent works, **Reply in the thread** when a question
  needs your answer or **View result** when the work is ready. Opening the thread sends no instructions
  or approvals. In the thread header, **Ada via T3 Code** means Ada coordinates the work.
  **Forwarded from T3 Code** marks an external question or result. Ada's own replies have no forwarding label.
  For example, Ada can answer “Why test without signing in?” in chat and pass “Yes, test both cases” to T3 Code.
- In an agent’s direct messages, **Details → Open threads** sits below **Computer**. It lists up to three
  open discussions, including ordinary conversations, with pending requests first. Select **See all** to
  browse the conversation's threads. On your phone, use **⋯ → Open threads**.
- Reply in the usual chat field. In a dedicated thread, a follow-up from the requester reaches the agent
  even without an @mention. The agent can answer a question in chat or continue the same remote session.
  Address a teammate by mentioning them or replying to their message. Only the requester can instruct the
  agent to change the remote session. App permissions and approvals still apply.
- For another change in parallel, return to the main conversation and ask there. Each task has a separate
  thread, history and draft. Use the usual thread list to find previous work. Requests made inside an
  existing discussion stay there. If several tasks share that discussion, mention the agent and name the task.
- T3 Code and Orca threads open in the usual thread panel on the web. Closing the panel returns you to
  the conversation and its draft. Open **Coding details** in the thread header to see the project, open a
  linked session, copy a branch name or review a pull request. On the phone, use the thread menu.
  Each task in a shared discussion has its own details. Only available information appears. A requester
  with permission can see the connection or computer name.
- Finishing a coding turn makes its result available in the thread. The discussion stays open for review.
  Marking the session **Settled** in T3 Code organizes that app's inbox. It leaves the discussion in
  agentes.chat open. Closing the discussion here leaves T3 Code's organization unchanged.
- Choose **Close** in the thread menu to remove the discussion from **Open threads** and keep its history. A new reply
  from a person reopens it. An update from the app leaves a manually closed discussion closed.
  Archiving makes the discussion read-only until restored.
- When work is active, you can let it finish or explicitly stop it before closing or archiving.
  If the coding app cannot confirm the stop, the conversation stays available. Check the session
  before trying again.
- A GitHub pull request link works on its own. To see merge and CI updates and the lines added and removed
  in the pull request, connect a workspace GitHub account, grant the agent pull request read access and
  include the repository. Checks and commit statuses need read
  permissions on GitHub. Missing evidence leaves CI unknown. Open pull requests are tracked for up to 14 days
  from task creation. The monitor never merges a pull request.
- After a dropped connection, check the app and refresh. If the original launch could not be confirmed, look in
  the coding app before starting again. A change of preference affects new requests. Existing sessions
  stay on the original account or computer. To remove access, revoke the connector or the computer
  permission. Stop the worker before disconnecting if you want it to end.
- Earlier sessions remain accessible from Code while open. Use chat for new work.

## Give a coding client access to agentes.chat

This is optional and has its own consent. Add the workspace's `https://<server>/mcp` as an MCP server in the
coding client, sign in and choose the workspace and access. A client with read access can find `coding_task_id`
in `read_conversation` or `wait_for_reply` and use `read_workspace` with `what: "coding_task"` and `id`. That reads
the saved result as the signed-in person. A client with write access can also send work to an agent using
`send_to_agent` or update a board task with `work`. A reference to a card does not grant access to its conversation.

## Add another coding app

The app catalog and adapters ship with the code. The shared chat and settings screens support workspace MCP
connections and paired computers. To add an app that uses one of these transports, follow these steps.

1. Add its stable id, display name, target and translated setup instructions to the
   [app catalog](../packages/providers/src/coding.ts). The API validates ids against that catalog.
2. Implement [CodingProvider](../packages/engine/src/coding/provider.ts) for the app. Map project discovery,
   launch, read, follow-up and stop to the app's protocol. Keep remote ids and cursors on the server.
   Return a normalized state. Only include a branch, HTTPS link or pull request when the app provides it.
3. Add the adapter to the [registry](../packages/engine/src/coding/registry.ts). For MCP, map the five tool
   names and any optional question tool. The server discovers candidate connections from the launch tool
   and verifies every required grant before use. Computer adapters receive the authorized machine and agent.
4. Test the adapter with representative responses. Cover an unanswered question, missing optional data,
   access revocation and an interrupted connection. Exercise a complete conversation against a fake service.
   The [registry test](../packages/engine/test/coding-registry.test.ts) includes a small example.

A different transport requires its own connection setup, authorization and tests. An arbitrary MCP URL alone
does not define how to interpret that app's sessions.
