import { type AgentScope, findPullRequestUrl, ORCA_STDIN_PROTOCOL } from "@agenteschat/adapters";
import { z } from "zod";
import { shellQuote } from "../code-sessions";
import type { MachineCaller } from "../machine-hub";
import { branchSlug } from "../mission-worktree";
import { projectPath, repositoryKey } from "./projects";
import { type CodingProvider, type CodingSession, codingBranch } from "./provider";

// Orca Orchestration's --json receipts. Only our worker in our run can provide an answer.
// Keep machine paths, prompts and the rest of the CLI's output out of the session.
const id = z.string().regex(/^\w[\w.-]{0,255}$/);
const locator = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\p{Cc}]+$/u);
const repo = z.object({
  id,
  path: locator,
  displayName: z.string(),
  hiddenAt: z.number().nullish(),
  kind: z.string().optional(),
  connectionId: z.string().nullish(),
  executionHostId: z.string().nullish(),
  gitRemoteIdentity: z.object({ remoteName: z.string(), canonicalKey: z.string() }).nullish().catch(undefined),
});
const localGit = (r: z.infer<typeof repo>) =>
  r.hiddenAt == null &&
  !r.connectionId &&
  (!r.executionHostId || r.executionHostId === "local") &&
  (!r.kind || r.kind === "git");

function orcaProject(r: z.infer<typeof repo>) {
  const path = projectPath(r.path);
  if (!path?.startsWith("/")) throw new Error("Choose a local Orca Git repository");
  // Orca groups a fork with its upstream when both remotes are present. Only origin identifies the checkout.
  const remote = r.gitRemoteIdentity;
  const repository = remote?.remoteName === "origin" ? repositoryKey(remote.canonicalKey) : undefined;
  return { id: r.id, name: r.displayName.trim() || r.id, path, ...(repository ? { repository } : {}) };
}

const sender = z.string().regex(/^term_[\w.-]{1,255}$/);
const cursor = z.object({ dispatch: id, owner: sender.optional(), question: id.optional() });
const opened = z.object({
  dispatchId: id,
  runId: id,
  state: z.enum(["ready", "starting", "outcome_unknown"]),
});
const shown = z.object({
  dispatch: z.object({ id, runId: id, taskId: id, progressNote: z.string().nullish() }),
  worker: z.object({ state: z.string(), worktreeId: locator.nullish() }),
  projection: z.object({
    dispatchId: id,
    runId: id,
    outcome: z.enum(["in_progress", "succeeded", "failed", "stopped", "outcome_unknown", "finished_unverified"]),
    attention: z.object({ categories: z.array(z.string()) }),
    workspace: z.object({ id: locator }).nullish(),
  }),
  observation: z.object({ agentWait: z.unknown().nullish() }).nullish(),
});
const checkout = z.object({
  worktree: z.object({ id: locator, git: z.object({ branch: z.string() }) }),
});
const inbox = z.object({
  messages: z.array(
    z.object({
      id,
      run_id: id,
      from_handle: z.string(),
      to_handle: z.string(),
      type: z.string(),
      sequence: z.number(),
      body: z.string(),
      subject: z.string(),
      payload: z.string().nullish(),
    }),
  ),
});
// Inbox history also retains rejected completion attempts. They are never a worker's result.
const payload = z.object({
  dispatchId: id,
  taskId: id,
  options: z.array(z.string()).optional(),
  _orcaLifecycleRejection: z.never().optional(),
});

function details(raw: string | null | undefined) {
  try {
    return raw && payload.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

function address(session: CodingSession) {
  return { run: id.parse(session.id), ...cursor.parse(JSON.parse(session.cursor ?? "null")) };
}

/** Older runners can only pipe the brief through a quoted here-document. */
function legacyStdin(text: string) {
  const delimiter = `AGENTES_${Bun.randomUUIDv7().replaceAll("-", "")}`;
  if (text.includes("\0") || text.includes(delimiter)) throw new Error("Invalid Orca message");
  return ` <<'${delimiter}'\n${text}\n${delimiter}`;
}

export function orcaProvider(hub: MachineCaller, machineId: string, agent: AgentScope): CodingProvider {
  async function cli<T>(args: string[], schema: z.ZodType<T>, body?: string, timeoutSeconds = 20): Promise<T> {
    const host = await hub.status(machineId);
    if (!host?.online || host.paused || !(host.access?.tools?.commands ?? host.execAllowed))
      throw new Error("Orca needs an online computer with commands enabled");
    if (host.os !== "linux" && host.os !== "darwin") throw new Error("Orca needs a Linux or macOS computer");
    // Linux reserves 'orca' for GNOME's screen reader. Never follow ORCA_ENVIRONMENT to another host.
    const exe = host.os === "linux" ? "orca-ide" : "orca";
    const command = `${exe} ${args.map(shellQuote).join(" ")} --environment local --json`;
    const separate = body !== undefined && host.protocol >= ORCA_STDIN_PROTOCOL;
    const out = await hub.call<"exec">(machineId, {
      op: "exec",
      command: body === undefined || separate ? command : command + legacyStdin(body),
      ...(separate && { orcaInput: body }),
      agent,
      label: `Orca · ${args.slice(0, 2).join(" ")}`,
      stream: false,
      timeoutSeconds,
    });
    // A failure may echo command arguments, machine paths or the original request.
    if (out.timedOut || out.canceled || out.exitCode !== 0) throw new Error("Orca command failed");
    try {
      const receipt = z.object({ ok: z.literal(true), result: z.unknown() }).parse(JSON.parse(out.stdout));
      return schema.parse(receipt.result);
    } catch {
      throw new Error("Unexpected Orca response");
    }
  }

  // Orchestration requires a live coordinator identity. Give each request its own inert terminal,
  // never an active pane or another person's agent. Only the worker receives the task.
  async function coordinator(worktree: string) {
    const created = await cli(
      ["terminal", "create", "--worktree", worktree, "--title", "agentes.chat", "--command", "exec cat"],
      z.object({ terminal: z.object({ handle: sender }) }),
    );
    return created.terminal.handle;
  }
  async function release(owner?: string) {
    if (owner) await cli(["terminal", "close", "--terminal", owner], z.object({})).catch(() => {});
  }
  async function show({ dispatch, run }: ReturnType<typeof address>) {
    const worker = await cli(["orchestration", "worker-show", "--dispatch", dispatch, "--full"], shown);
    if (
      worker.dispatch.id !== dispatch ||
      worker.projection.dispatchId !== dispatch ||
      worker.projection.runId !== run ||
      worker.dispatch.runId !== run
    )
      throw new Error("Unexpected Orca worker");
    return worker;
  }
  async function mail(task: z.infer<typeof shown>["dispatch"], kind: "question" | "worker_done") {
    const { runId: run, id: dispatch } = task;
    const to = `run:${run}`;
    const { messages } = await cli(
      ["orchestration", "inbox", "--terminal", to, "--run", run, "--limit", "50", "--full"],
      inbox,
    );
    // An ask comes from the Dispatch, a worker_done can come from the worker's terminal.
    // Match both IDs in the report to the authoritative worker-show receipt.
    for (const m of messages.sort((a, b) => b.sequence - a.sequence)) {
      if (m.run_id !== run || m.to_handle !== to || m.type !== kind) continue;
      if (kind === "question" && m.from_handle !== `dispatch:${dispatch}`) continue;
      const data = details(m.payload);
      if (!data || data.dispatchId !== dispatch || data.taskId !== task.taskId) continue;
      const text = m.body.trim() || m.subject.trim();
      return { id: m.id, text: [text, ...(data.options ?? []).map((o) => `• ${o}`)].join("\n") };
    }
  }

  async function read(session: CodingSession): Promise<CodingSession> {
    const where = address(session);
    const { dispatch, owner } = where;
    const { projection, worker, observation, dispatch: task } = await show(where);
    const attention = projection.attention.categories;
    const outcome = projection.outcome;
    const settled = outcome === "succeeded" || outcome === "failed" || outcome === "stopped";
    const approvalRequired = !settled && attention.includes("approval");
    let state: CodingSession["state"] = "working";
    let text = task.progressNote?.trim() || undefined;
    let question: string | undefined;
    if (settled) {
      state = outcome === "succeeded" ? "completed" : outcome;
      text = state === "stopped" ? undefined : (await mail(task, "worker_done"))?.text;
      await release(owner);
    } else if (approvalRequired) {
      // Native permission prompts must be decided by a person in Orca.
      state = "waiting";
      text = undefined;
    } else if (attention.includes("input")) {
      state = "waiting";
      // A reply needs the coordinator that opened this dispatch.
      const message = owner ? await mail(task, "question") : undefined;
      question = message?.id;
      text = message?.text;
    } else if (
      observation?.agentWait ||
      attention.some((reason) => ["guidance", "interruption", "unverifiable"].includes(reason)) ||
      outcome === "finished_unverified"
    ) {
      state = "waiting";
      text = undefined;
    }
    // Read the actual checkout by identity, never by its guessed name or path. A missing
    // checkout on an older host must not prevent receiving a question or a final answer.
    const tree = projection.workspace?.id ?? worker.worktreeId;
    let branch = session.branch;
    if (tree && (!branch || settled)) {
      const info = await cli(["worktree", "show", "--worktree", `id:${tree}`], checkout, undefined, 5).catch(
        () => null,
      );
      if (info?.worktree.id === tree) branch = codingBranch(info.worktree.git.branch);
    }
    return {
      id: session.id,
      state,
      ...(approvalRequired ? { approvalRequired: true } : {}),
      branch,
      text,
      cursor: JSON.stringify({ dispatch, owner: settled ? undefined : owner, question }),
      prUrl: findPullRequestUrl(text) ?? session.prUrl,
    };
  }

  return {
    async projects() {
      const { repos } = await cli(["repo", "list"], z.object({ repos: z.array(repo) }));
      const projects = repos.filter(localGit).map(orcaProject);
      // The coordinator uses a path and the worker uses an id. Both must identify the same single checkout.
      for (const key of ["id", "path"] as const) {
        if (new Set(projects.map((p) => p[key])).size !== projects.length) throw new Error("Ambiguous Orca repository");
      }
      return projects;
    },
    async start({ projectId, project, requestId, title, prompt }) {
      const target = `id:${id.parse(projectId)}`;
      const { repo: selected } = await cli(["repo", "show", "--repo", target], z.object({ repo }));
      if (selected.id !== projectId || !localGit(selected)) throw new Error("Choose a local Orca Git repository");
      const current = orcaProject(selected);
      if (
        project &&
        (current.id !== project.id || current.path !== project.path || current.repository !== project.repository)
      )
        throw new Error("The Orca repository changed. Choose it again");
      const { agents } = await cli(
        ["agent", "installed"],
        z.object({ agents: z.array(z.object({ id, default: z.boolean() })) }),
      );
      const selectedAgent = agents.find((a) => a.default) ?? (agents.length === 1 ? agents[0] : undefined);
      if (!selectedAgent) throw new Error("Choose a default installed agent in Orca");
      const owner = await coordinator(`path:${selected.path}`);
      try {
        const name = `${branchSlug(title) || "agentes"}-${requestId.replace(/[^\w]/g, "").slice(-12)}`;
        // The CLI generates its own request ID. Never retry a lost launch as new work.
        const worker = await cli(
          [
            "orchestration",
            "worker-start",
            "--from",
            owner,
            "--repo",
            target,
            "--worktree",
            "new-top-level",
            "--name",
            name,
            "--agent",
            selectedAgent.id,
            "--spec-file",
            "-",
          ],
          opened,
          prompt,
          120,
        );
        return { id: worker.runId, state: "working", cursor: JSON.stringify({ dispatch: worker.dispatchId, owner }) };
      } catch (error) {
        await release(owner);
        throw error;
      }
    },
    read,
    async send(session, prompt) {
      const where = address(session);
      const { run, dispatch, question } = where;
      const worker = await show(where);
      let owner = where.owner;
      if (session.state === "waiting") {
        if (
          !owner ||
          !question ||
          worker.projection.attention.categories.includes("approval") ||
          !worker.projection.attention.categories.includes("input") ||
          (await mail(worker.dispatch, "question"))?.id !== question
        )
          throw new Error("Check this request in Orca");
        await cli(
          ["orchestration", "reply", "--id", question, "--from", owner, "--run", run, "--body-file", "-"],
          z.object({ messageId: id }),
          prompt,
        );
        return { ...session, state: "working", text: undefined, cursor: JSON.stringify({ dispatch, owner }) };
      }
      try {
        if (!owner) {
          // Sending to a settled Dispatch starts a follow-up in the same Run.
          const tree = worker.projection.workspace?.id ?? worker.worker.worktreeId;
          if (!tree) throw new Error("The Orca workspace is unavailable");
          owner = await coordinator(`id:${tree}`);
          const resumed = await cli(
            ["orchestration", "run-use", "--id", run, "--from", owner],
            z.object({ runId: id }),
          );
          if (resumed.runId !== run) throw new Error("Unexpected Orca run");
        }
        const result = await cli(
          [
            "orchestration",
            "send",
            "--from",
            owner,
            "--run",
            run,
            "--to",
            `dispatch:${dispatch}`,
            "--subject",
            "agentes.chat",
            "--body-file",
            "-",
          ],
          z.union([opened.extend({ followUpOf: id }), z.object({ messageId: id })]),
          prompt,
          120,
        );
        if ("followUpOf" in result && (result.followUpOf !== dispatch || result.runId !== run))
          throw new Error("Unexpected Orca follow-up");
        const next = "dispatchId" in result ? result.dispatchId : dispatch;
        return { ...session, state: "working", text: undefined, cursor: JSON.stringify({ dispatch: next, owner }) };
      } catch (error) {
        if (!where.owner) await release(owner);
        throw error;
      }
    },
    async stop(session) {
      const where = address(session);
      await show(where);
      const receipt = await cli(
        ["orchestration", "worker-stop", "--dispatch", where.dispatch],
        z.object({ dispatchId: id, state: z.string(), alreadySettled: z.boolean() }),
      );
      if (receipt.dispatchId !== where.dispatch) throw new Error("Unexpected Orca worker");
      if (receipt.alreadySettled) return read(session);
      if (receipt.state !== "stopped") throw new Error("Orca could not confirm the stop");
      await release(where.owner);
      return {
        ...session,
        state: "stopped",
        approvalRequired: undefined,
        text: undefined,
        cursor: JSON.stringify({ dispatch: where.dispatch }),
      };
    },
  };
}
