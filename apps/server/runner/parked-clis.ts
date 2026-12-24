import { rmSync } from "node:fs";
import path from "node:path";
import { defaultSystem, type HoldsSystem } from "./holds";
import { writeJson } from "./json-file";
import { agentCategorySlice, agentSlice } from "./service";

/**
 * System mode under systemd: the Claude Code processes kept open between turns that only wait for their next one, in
 * `<runner home>/parked-clis.json`, for an operator's guard that decides whether the computer may be paused. What the
 * file promises, and what it doesn't (a parked process's children), is in ADR 0057 §2.
 */
export const PARKED_CLIS_FILE = "parked-clis.json";
/**
 * How long a CLI's state stays as it is before it is listed: one just started still loads its tools, and one whose
 * background task ended may be about to start a turn of its own. It leaves the list at once.
 */
export const PARKED_SETTLE_MS = 5_000;
/** What one worker may list. */
const MAX_PARKED = 64;

export interface ParkedCli {
  pid: number;
  /** `/proc/<pid>/stat`'s start time: a pid used again by another process isn't this one. */
  startTicks: string;
}

type ProcReader = Pick<HoldsSystem, "started" | "owner">;

/** Those processes with their start times; one already gone is left out. */
export const parkedClis = (pids: number[], system: ProcReader = defaultSystem()): ParkedCli[] =>
  pids.flatMap((pid) => {
    const startTicks = system.started(pid);
    return startTicks ? [{ pid, startTicks }] : [];
  });

/** A worker's `brain.parked` list: only what has the shape of one, `MAX_PARKED` at most. */
export const parseParked = (list: unknown): ParkedCli[] =>
  (Array.isArray(list) ? list.slice(0, MAX_PARKED) : []).flatMap((c: Partial<ParkedCli> | null) =>
    Number.isSafeInteger(c?.pid) && Number(c?.pid) > 1 && typeof c?.startTicks === "string"
      ? [{ pid: Number(c.pid), startTicks: c.startTicks }]
      : [],
  );

export class ParkedClis {
  private readonly listed = new Map<string, ParkedCli[]>();
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly system: ProcReader;
  private readonly file: string;
  private readonly self: ParkedCli;
  private saved = "";

  constructor(
    private readonly opts: { home: string; log: (line: string) => void; system?: ProcReader; settleMs?: number },
  ) {
    this.system = opts.system ?? defaultSystem();
    this.file = path.join(opts.home, PARKED_CLIS_FILE);
    this.self = { pid: process.pid, startTicks: this.system.started(process.pid) ?? "" };
    this.save();
  }

  /**
   * The CLIs `source` (an agent's id; "" for root's own) has parked now, all of them. One no longer among them is off
   * the file when this returns; a new one joins after `PARKED_SETTLE_MS` with no other change of that source's. `uid`:
   * a worker's word, so each must be a process of that agent's user, in its AI CLIs' slice.
   */
  set(source: string, clis: ParkedCli[], uid?: number) {
    clearTimeout(this.settling.get(source));
    this.settling.delete(source);
    const before = this.listed.get(source) ?? [];
    const kept = before.filter((b) => clis.some((c) => c.pid === b.pid && c.startTicks === b.startTicks));
    if (kept.length < before.length) this.list(source, kept);
    if (clis.length <= kept.length) return;
    const timer = setTimeout(() => {
      this.settling.delete(source);
      this.list(
        source,
        clis.filter((c) => this.isOne(c, uid)),
      );
    }, this.opts.settleMs ?? PARKED_SETTLE_MS);
    timer.unref?.();
    this.settling.set(source, timer);
  }

  /** The session is over, and every CLI with it. */
  clear() {
    for (const timer of this.settling.values()) clearTimeout(timer);
    this.settling.clear();
    this.listed.clear();
    this.save();
  }

  private isOne({ pid, startTicks }: ParkedCli, uid?: number) {
    if (uid !== undefined) {
      const owner = this.system.owner(pid);
      const slice = `/agents.slice/${agentSlice(uid)}/${agentCategorySlice(uid, "cli")}/`;
      if (owner?.uid !== uid || !owner.cgroup.startsWith(slice)) return false;
    }
    // Last: still the same process once its owner was read.
    return this.system.started(pid) === startTicks;
  }

  private list(source: string, clis: ParkedCli[]) {
    this.listed.set(source, clis);
    this.save();
  }

  private save() {
    const state = { version: 1, ...this.self, parked: [...this.listed.values()].flat() };
    const text = JSON.stringify(state);
    if (text === this.saved) return;
    try {
      writeJson(this.file, state);
      this.saved = text;
    } catch (err) {
      this.opts.log(`${PARKED_CLIS_FILE}: ${err instanceof Error ? err.message : String(err)}`);
      // A full disk: with no file nothing is parked, where the old one would still list a CLI that works again.
      this.saved = "";
      try {
        rmSync(this.file, { force: true });
      } catch {
        // A read-only disk: the file can't change, and a turn must not fail for it.
      }
    }
  }
}
