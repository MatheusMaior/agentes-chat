import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type AgentScope,
  OWN_TERMINAL_GROUP,
  type RunnerTerminalInfo,
  STREAM_CLOSE,
  STREAM_LIMITS,
  TERMINALS_MACHINE_FULL,
  TERMINALS_OWN_FULL,
  TERMINALS_SESSION_FULL,
  type TerminalList,
} from "@agenteschat/adapters/machine-protocol";
import type { Launcher } from "./agent-users";
import { type DesktopSystem, NOT_AS_ROOT, runnerEnv } from "./desktop-session";
import { RunnerError } from "./errors";
import { behindPerson } from "./exec";
import { hasBunTerminal, runtimeName } from "./launch";
import { agentFolderName, normalizeRequestPath, resolveInWorkspace } from "./paths";
import { applySharedBin } from "./shared-folder";
import type { DataSocket } from "./streams";

/**
 * Terminals people open on an agent's computer (ADR 0058 §6): the login
 * shell of the agent's OS user in a PTY (`Bun.Terminal`), in the agent's
 * folder (or a folder inside it: a code session's worktree, ADR 0215), with
 * none of the agent's secrets in its environment. Its bytes go
 * both ways over the stream's data socket; a resize comes as a control frame,
 * and how the shell ended goes back as `exit` before the socket closes.
 *
 * - A PTY can't stop reading, so output the data socket can't take (more than
 *   `terminalBufferMax` queued) is dropped, and a marker says so once it
 *   drained.
 * - Hung up after `terminalIdleMs` with nothing either way, and after
 *   `terminalMaxMs` in any case. Nothing is kept: a new stream is a new shell.
 * - From `TERMINAL_GROUP_PROTOCOL` on (ADR 0215 §4) each terminal counts in a
 *   group, the agent's own folder (`OWN_TERMINAL_GROUP`) or a code session
 *   (its id), each with a cap of its own within the computer's. A group's
 *   terminals are numbered (the lowest free number), listed and ended one by
 *   one (`terminal.list`, `terminal.end`).
 */

const encode = (text: string) => new TextEncoder().encode(text);
const SKIPPED = encode("\r\n[output skipped: too fast]\r\n");
/** A shell told to hang up is killed this long after. */
const KILL_GRACE_MS = 3000;
/** A shell's last output is read right after it exits: it is waited for this long at most. */
const LAST_OUTPUT_MS = 500;
/** How often a terminal that skips output looks whether the data socket drained. */
const DRAIN_POLL_MS = 50;

/** As whom and where an agent's terminal runs. */
export interface TerminalUser {
  /** Runs the shell as the agent (`[]`: as the runner's own user). */
  prefix: string[];
  /** The shell's whole environment; the terminal adds TERM and COLORTERM. */
  env: Record<string, string>;
  cwd: string;
}

/**
 * Where a terminal asked to start in `cwd` (`TERMINAL_CWD_PROTOCOL`, relative to `agentFolder`, a real path) starts:
 * there, through its links, when it is a folder; the agent's folder when it isn't there. One that leaves the agent's
 * folder is refused (`outside_workspace`), as any request path is.
 */
export async function terminalFolder(agentFolder: string, cwd: string): Promise<string> {
  const found = await resolveInWorkspace(agentFolder, cwd);
  if (!found.exists) return agentFolder;
  const st = await stat(found.abs).catch(() => null);
  return st?.isDirectory() ? found.abs : agentFolder;
}

/**
 * Single-user mode: the runner's own user, HOME as the agent's commands have it, in the agent's folder, or in `cwd`
 * inside it (`terminalFolder`); the shared folder's tools by name, as the agent's own commands find them
 * (`withSharedBin`).
 */
export const runnerTerminalUser = async (
  agentFolder: string,
  cwd?: string,
  shared?: string | null,
): Promise<TerminalUser> => {
  const env: Record<string, string> = { ...runnerEnv(os.homedir()), LANG: process.env.LANG || "C.UTF-8" };
  applySharedBin(env, shared);
  return {
    prefix: [],
    env,
    cwd: cwd ? await terminalFolder(agentFolder, cwd) : agentFolder,
  };
};

/**
 * System mode: the agent's own OS user through its launcher, in the agent's folder in its home once its
 * worker made it, else in its home. Root changes only into the home, which root made where the agent can't
 * replace it; the agent can swap its folder for a link at any moment, even between a check and the spawn,
 * so the agent's own user changes into it. Root never makes that folder (it would be root's).
 *
 * `cwd` (`TERMINAL_CWD_PROTOCOL`), inside the folder, is checked as words only (no `..`, nothing absolute): root
 * follows none of the agent's links, the agent's own user changes into it after its folder, so a link there reaches
 * no further than that user does anyway. Not there: the shell stays in the agent's folder. `./` in front: a name
 * that starts with `-` is never one of `cd`'s options.
 */
export function systemTerminalUser(launcher: Launcher, agent: AgentScope, cwd?: string): TerminalUser {
  const folder = path.join(launcher.home, agentFolderName(agent).name);
  const inside = cwd ? normalizeRequestPath(cwd) : "";
  return {
    prefix: [
      ...launcher.prefix,
      "/bin/sh",
      "-c",
      'cd "$1" 2>/dev/null && cd "$2" 2>/dev/null; shift 2; exec "$@"',
      "sh",
      folder,
      inside ? `./${inside}` : ".",
    ],
    env: launcher.env,
    cwd: launcher.home,
  };
}

export interface PtyOptions {
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  /** The shell's output. */
  data(bytes: Uint8Array): void;
}

/** A process in a PTY. */
export interface Pty {
  write(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  /** Closes the PTY: the shell and what runs in it get SIGHUP, as when a terminal window closes. */
  hangup(): void;
  kill(): void;
  /** Settles once it exited and its last output was read: its exit code, or null after a signal. */
  exited: Promise<number | null>;
}

export type SpawnPty = (argv: string[], opts: PtyOptions) => Pty;

const spawnPty: SpawnPty = (argv, o) => {
  let eof: () => void = () => undefined;
  const lastOutput = new Promise<void>((resolve) => {
    eof = () => resolve();
  });
  const proc = Bun.spawn(argv, {
    cwd: o.cwd,
    env: o.env,
    terminal: { cols: o.cols, rows: o.rows, data: (_t, bytes) => o.data(bytes), exit: () => eof() },
  });
  behindPerson(proc);
  const terminal = proc.terminal;
  if (!terminal) {
    proc.kill("SIGKILL");
    throw new RunnerError("terminal_unavailable", "This runtime opened no terminal");
  }
  const close = () => {
    try {
      terminal.close();
    } catch {
      // closed already
    }
  };
  return {
    write: (data) => {
      terminal.write(data);
    },
    resize: (cols, rows) => terminal.resize(cols, rows),
    hangup: () => {
      close();
      proc.kill("SIGHUP");
    },
    kill: () => proc.kill("SIGKILL"),
    exited: proc.exited.then(async (code) => {
      await Promise.race([lastOutput, sleep(LAST_OUTPUT_MS)]);
      close();
      return proc.signalCode === null ? code : null;
    }),
  };
};

/** The user's login shell when it is there, else bash, else sh. */
const loginShell = (shell: string | undefined) =>
  [shell, "/bin/bash"].find((s): s is string => !!s && path.isAbsolute(s) && existsSync(s)) ?? "/bin/sh";

export interface TerminalLimits {
  /** Output queued on the data socket beyond which it is dropped. */
  bufferMax: number;
  idleMs: number;
  maxMs: number;
  /** A kept terminal with nobody watching ends after this long. */
  keptMs: number;
  /** The last output a kept terminal shows again to whoever comes back. */
  replayMax: number;
  /** An agent's terminals; with a group (`TERMINAL_GROUP_PROTOCOL`), those in its own folder. */
  perAgent: number;
  /** `TERMINAL_GROUP_PROTOCOL` (ADR 0215 §4): a code session's terminals, per session. */
  perSession: number;
  /** Every terminal open on the computer, in every group. */
  perMachine: number;
}

export interface TerminalsOptions {
  /**
   * As whom and where the agent's terminal runs (single-user mode: `runnerTerminalUser`); `cwd`: the folder inside the
   * agent's own it was asked to start in (`TERMINAL_CWD_PROTOCOL`).
   */
  user(agent: AgentScope, cwd?: string): Promise<TerminalUser>;
  /** System mode: `user` runs each agent as its own OS user (its launcher), so a runner running as root may serve. */
  agentUsers?: boolean;
  log(line: string): void;
  /** Tests: the PTY, the computer and shorter limits. */
  spawn?: SpawnPty;
  system?: Pick<DesktopSystem, "platform" | "pty" | "runtime" | "uid">;
  limits?: Partial<TerminalLimits>;
}

/** One open terminal: whose, where it counts, and how to end it with a word for the person. */
interface Live {
  agentId: string;
  /** What `terminal.list` names it by and `terminal.end` takes: 12 characters of base64url (`isTerminalId`). */
  id: string;
  /**
   * The group it counts in (`TERMINAL_GROUP_PROTOCOL`, ADR 0215 §4): `OWN_TERMINAL_GROUP` or a code session's id;
   * null when the server sent none (an older one), counted by agent as before groups.
   */
  group: string | null;
  /** Its number in its group: the lowest free one when it opened, kept while it lives. */
  label: number;
  /** The name it is kept under (`keep`, the person's id in front), or null. */
  keep: string | null;
  /** When it opened (epoch ms). */
  openedAt: number;
  /** A viewer shows it now. */
  watched(): boolean;
  end(why: string): void;
}

/** A terminal that outlives its viewer (`TERMINAL_KEEP_PROTOCOL`): a new viewer takes it, at its own size. */
type Attach = (size: { cols: number; rows: number }, dial: () => Promise<DataSocket>) => Promise<void>;

export class Terminals {
  private readonly live = new Set<Live>();
  /** The kept terminals, by agent, group (when one was sent) and name. */
  private readonly kept = new Map<string, Attach>();
  private readonly limits: TerminalLimits;

  constructor(private readonly opts: TerminalsOptions) {
    this.limits = {
      bufferMax: STREAM_LIMITS.terminalBufferMax,
      idleMs: STREAM_LIMITS.terminalIdleMs,
      maxMs: STREAM_LIMITS.terminalMaxMs,
      keptMs: STREAM_LIMITS.terminalKeptMs,
      replayMax: STREAM_LIMITS.terminalReplayMax,
      perAgent: STREAM_LIMITS.terminalsPerAgent,
      perSession: STREAM_LIMITS.terminalsPerSession,
      perMachine: STREAM_LIMITS.terminalsPerMachine,
      ...opts.limits,
    };
  }

  private get system() {
    return (
      this.opts.system ?? {
        platform: process.platform,
        pty: hasBunTerminal(),
        runtime: runtimeName(),
        uid: process.getuid?.() ?? null,
      }
    );
  }

  /** `hello.terminal`: whether people can open terminals here, and what is missing when they can't. */
  info(): RunnerTerminalInfo {
    const sys = this.system;
    if (sys.platform === "win32") {
      return {
        available: false,
        reason: "Terminals run on Linux and Mac computers only",
        code: "terminal_unsupported",
      };
    }
    if (sys.uid === 0 && !this.opts.agentUsers) return { available: false, reason: NOT_AS_ROOT, code: "not_as_root" };
    if (!sys.pty) {
      return {
        available: false,
        reason: `The terminal needs the runner on Bun 1.3.5 or newer (it runs on ${sys.runtime})`,
        code: "runner_bun_old",
      };
    }
    return { available: true };
  }

  /** Open terminals: an agent's, or all of them. */
  count(agentId?: string): number {
    if (agentId === undefined) return this.live.size;
    let n = 0;
    for (const t of this.live) if (t.agentId === agentId) n++;
    return n;
  }

  closeAgent(agentId: string, why: string) {
    for (const terminal of [...this.live]) if (terminal.agentId === agentId) terminal.end(why);
  }

  /** Every terminal hangs up (the machine's terminal switch went off). */
  closeAll(why = "the terminal was turned off on this computer") {
    for (const t of [...this.live]) t.end(why);
  }

  /**
   * `terminal.list` (`TERMINAL_GROUP_PROTOCOL`, ADR 0215 §4): `agentId`'s terminals in `group` by number, the group's
   * cap, and every terminal open on the computer with its cap.
   */
  list(agentId: string, group: string): TerminalList {
    const { perAgent, perSession, perMachine } = this.limits;
    const terminals = this.inGroup(agentId, group).sort((a, b) => a.label - b.label);
    return {
      terminals: terminals.map((t) => ({
        id: t.id,
        label: String(t.label),
        keep: t.keep,
        openedAt: t.openedAt,
        watched: t.watched(),
      })),
      max: group === OWN_TERMINAL_GROUP ? perAgent : perSession,
      computer: { open: this.live.size, max: perMachine },
    };
  }

  /**
   * `terminal.end` (`TERMINAL_GROUP_PROTOCOL`): ends `agentId`'s terminal `id` in `group`, never one of another group,
   * and its viewer sees why. False when it has no such terminal open (it had ended).
   */
  end(agentId: string, group: string, id: string): { ended: boolean } {
    const terminal = this.inGroup(agentId, group).find((t) => t.id === id);
    terminal?.end("it was closed from the code session");
    return { ended: terminal !== undefined };
  }

  /** `agentId`'s terminals in `group` (null: those opened without one). */
  private inGroup(agentId: string, group: string | null): Live[] {
    return [...this.live].filter((t) => t.agentId === agentId && t.group === group);
  }

  /** The lowest number none of `agentId`'s terminals in `group` has. */
  private freeLabel(agentId: string, group: string | null): number {
    const taken = new Set(this.inGroup(agentId, group).map((t) => t.label));
    let label = 1;
    while (taken.has(label)) label++;
    return label;
  }

  /**
   * Why one more terminal of `agentId` in `group` can't open, or null when it can. With a group (ADR 0215 §4), the
   * group's cap first, then the computer's, each saying which it met; without one (an older server), the agent's and
   * the computer's, as before groups.
   */
  private refusal(agentId: string, group: string | undefined): RunnerError | null {
    const { perAgent, perSession, perMachine } = this.limits;
    if (group === undefined) {
      if (this.count(agentId) < perAgent && this.live.size < perMachine) return null;
      return new RunnerError("too_many_streams", "As many terminals are open here as this computer takes");
    }
    const own = group === OWN_TERMINAL_GROUP;
    const cap = own ? perAgent : perSession;
    if (this.inGroup(agentId, group).length >= cap) {
      const why = own
        ? `This agent already has ${cap} terminals open in its own folder`
        : `This code session already has ${cap} terminals open on this computer`;
      return new RunnerError(own ? TERMINALS_OWN_FULL : TERMINALS_SESSION_FULL, why);
    }
    if (this.live.size < perMachine) return null;
    return new RunnerError(
      TERMINALS_MACHINE_FULL,
      `This computer already has ${perMachine} terminals open, the most it takes`,
    );
  }

  /**
   * `stream.open` of a terminal: the shell as the agent in a PTY of that
   * size, then its data socket (`dial`); resolves once both are up, and the
   * bytes go on flowing until either ends. What the shell prints before the
   * socket is ready waits for it. `cwd` (`TERMINAL_CWD_PROTOCOL`): a folder
   * inside the agent's own to start in (a code session's worktree, ADR 0215).
   *
   * `keep` (`TERMINAL_KEEP_PROTOCOL`) names the terminal: its shell stays when the viewer's socket drops, and an open
   * with the same name comes back to it, shown what it printed last (`replayMax`) and sized again so a full-screen
   * program draws itself. One viewer at a time: a new one takes it from the one before. It ends as any other (its
   * shell exits, nothing typed or shown for `idleMs`, `maxMs`), when its viewer says `end`, or `keptMs` after its
   * viewer left with nobody back.
   *
   * `group` (`TERMINAL_GROUP_PROTOCOL`, ADR 0215 §4): the agent's own folder (`OWN_TERMINAL_GROUP`, `perAgent`) or a
   * code session's id (`perSession`), all within `perMachine`; one more is refused with the code of the cap it met. A
   * kept terminal is found again only in its own group, and coming back to it is never refused. Without a group (an
   * older server) the agent's terminals and the computer's are counted, as before groups.
   */
  async open(
    agent: AgentScope,
    size: { cols: number; rows: number },
    dial: () => Promise<DataSocket>,
    cwd?: string,
    keep?: string,
    group?: string,
  ) {
    const info = this.info();
    if (!info.available) throw new RunnerError("terminal_unavailable", info.reason ?? "No terminal here");
    // A kept terminal is found again by its agent, its group (never another session's shell) and its name.
    const where = group === undefined ? agent.id : `${agent.id} ${group}`;
    const name = keep === undefined ? null : `${where} ${keep}`;
    const back = name === null ? undefined : this.kept.get(name);
    if (back) return back(size, dial);
    const refused = this.refusal(agent.id, group);
    if (refused) throw refused;
    const limits = this.limits;
    // Ended while it opens (the switch went off): it ends once it is up.
    let endWhenUp: string | null = null;
    const live: Live = {
      agentId: agent.id,
      id: randomBytes(9).toString("base64url"),
      group: group ?? null,
      // Taken before anything is awaited: two terminals opening at once never get one number.
      label: this.freeLabel(agent.id, group ?? null),
      keep: keep ?? null,
      openedAt: Date.now(),
      watched: () => false,
      end: (why) => {
        endWhenUp ??= why;
      },
    };
    this.live.add(live);
    let pty: Pty | null = null;
    try {
      const user = await this.opts.user(agent, cwd);
      if (this.system.uid === 0 && user.prefix.length === 0) throw new RunnerError("terminal_unavailable", NOT_AS_ROOT);
      let socket: DataSocket | null = null;
      let socketOpen = false;
      live.watched = () => socketOpen;
      const early: Uint8Array[] = [];
      let earlyBytes = 0;
      // A kept terminal's last output, for whoever comes back to it.
      const replay: Uint8Array[] = [];
      let replayBytes = 0;
      let skipping = false;
      let drain: ReturnType<typeof setInterval> | undefined;
      let last = Date.now();
      const drained = () => {
        if (!socket || socket.bufferedAmount > limits.bufferMax / 2) return;
        clearInterval(drain);
        drain = undefined;
        skipping = false;
        if (socketOpen) socket.send(SKIPPED);
      };
      const output = (bytes: Uint8Array) => {
        last = Date.now();
        if (name !== null) {
          replay.push(bytes.slice());
          replayBytes += bytes.byteLength;
          while (replayBytes > limits.replayMax && replay.length > 1) replayBytes -= replay.shift()?.byteLength ?? 0;
          // Nobody watching: it is kept for the next viewer.
          if (!socketOpen) return;
        }
        // Skipping, or the person left and the shell is hanging up.
        if (skipping || (socket && !socketOpen)) return;
        if ((socket ? socket.bufferedAmount : earlyBytes) > limits.bufferMax) {
          skipping = true;
          drain = setInterval(drained, DRAIN_POLL_MS);
          return;
        }
        if (socket) socket.send(bytes);
        else {
          early.push(bytes.slice());
          earlyBytes += bytes.byteLength;
        }
      };
      const shell = loginShell(user.env.SHELL);
      pty = (this.opts.spawn ?? spawnPty)([...user.prefix, shell, "-l"], {
        cwd: user.cwd,
        env: { ...user.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
        ...size,
        data: output,
      });
      const shellPty = pty;
      let ending: string | null = null;
      let exited = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let keptTimer: ReturnType<typeof setTimeout> | undefined;
      const end = (why: string) => {
        if (ending !== null || exited) return;
        ending = why;
        if (socket && socketOpen) socket.send(encode(`\r\n[${why}]\r\n`));
        shellPty.hangup();
        killTimer = setTimeout(() => shellPty.kill(), KILL_GRACE_MS);
      };
      /** A viewer's socket takes the terminal: what waited for it first, then the bytes both ways. */
      const attach = (data: DataSocket) => {
        const before = socket;
        if (before && socketOpen) {
          // Before its own `closed` runs: it finds another viewer here and leaves the shell alone.
          socket = data;
          before.send(JSON.stringify({ type: "moved" }));
          before.close(STREAM_CLOSE.normal, "opened again elsewhere");
        }
        socket = data;
        socketOpen = true;
        clearTimeout(keptTimer);
        clearInterval(drain);
        drain = undefined;
        skipping = false;
        for (const chunk of name === null ? early.splice(0) : replay) data.send(chunk);
        earlyBytes = 0;
        data.listen({
          bytes: (bytes) => {
            last = Date.now();
            shellPty.write(bytes);
          },
          control: (frame) => {
            if (frame.type === "resize") shellPty.resize(frame.cols, frame.rows);
            if (frame.type === "end") end("the person closed it");
          },
          closed: () => {
            if (socket !== data) return;
            socketOpen = false;
            if (name === null || ending !== null || exited) return end("the person closed it");
            const minutes = Math.round(limits.keptMs / 60_000);
            keptTimer = setTimeout(() => end(`closed: nobody came back to it in ${minutes} minutes`), limits.keptMs);
          },
        });
      };
      attach(await dial());
      // From here an ending says why on the socket; one asked for while it opened ends it below (`endWhenUp`).
      live.end = end;
      if (name !== null) {
        this.kept.set(name, async (next, again) => {
          const data = await again();
          if (ending !== null || exited) {
            data.close(STREAM_CLOSE.normal, "the shell ended");
            return;
          }
          attach(data);
          // A size of one row less, then its own: a program that fills the screen is told to draw itself again.
          shellPty.resize(next.cols, Math.max(1, next.rows - 1));
          shellPty.resize(next.cols, next.rows);
          this.opts.log(`the terminal as ${agent.handle} was opened again (${next.cols}×${next.rows})`);
        });
      }
      const idle = () => {
        const left = limits.idleMs - (Date.now() - last);
        if (left > 0) idleTimer = setTimeout(idle, left);
        else end(`closed after ${Math.round(limits.idleMs / 60_000)} minutes with nothing typed or shown`);
      };
      idleTimer = setTimeout(idle, limits.idleMs);
      const maxTimer = setTimeout(
        () => end(`closed: a terminal stays open ${Math.round(limits.maxMs / 3_600_000)} hours at most`),
        limits.maxMs,
      );
      this.opts.log(`a terminal as ${agent.handle} opened${cwd ? ` in ${cwd}` : ""} (${size.cols}×${size.rows})`);
      if (endWhenUp !== null) end(endWhenUp);
      void shellPty.exited.then((code) => {
        exited = true;
        clearTimeout(idleTimer);
        clearTimeout(maxTimer);
        clearTimeout(killTimer);
        clearTimeout(keptTimer);
        clearInterval(drain);
        this.live.delete(live);
        if (name !== null) this.kept.delete(name);
        if (socket && socketOpen) {
          socketOpen = false;
          socket.send(JSON.stringify({ type: "exit", code }));
          socket.close(STREAM_CLOSE.normal, "the shell ended");
        }
        const minutes = Math.round((Date.now() - live.openedAt) / 60_000);
        this.opts.log(
          `the terminal as ${agent.handle} ended after ${minutes} min (${ending ?? (code === null ? "a signal" : `exit ${code}`)})`,
        );
      });
    } catch (err) {
      this.live.delete(live);
      if (pty) {
        pty.hangup();
        pty.kill();
      }
      if (err instanceof RunnerError) throw err;
      throw new RunnerError(
        "internal",
        `The terminal couldn't start: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500),
      );
    }
  }
}
