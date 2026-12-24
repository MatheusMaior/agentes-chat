import { closeSync, constants, openSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentUser } from "./agent-users";
import { AGENTS_CGROUP, agentCategorySlice, agentSlice } from "./service";

/** Ten times what every agent's slice has (`agentLimits`). */
const CALL_WEIGHT = 1000;
const USUAL_WEIGHT = 100;
/** systemd puts its own values back when it realizes a slice again (a reload, a new sub-slice). */
const REWRITE_MS = 2_000;
/** A turn that outlives its call by far goes back to an equal share. */
export const CALL_HOLD_MAX_MS = 30 * 60_000;

/**
 * System mode: while an agent works for a live call, its processes come first among the agents'. Its slice gets
 * `CALL_WEIGHT` for the CPU, its browser the same inside it, and the kernel takes some of its memory back last. Weights
 * and protection only divide what is short: nobody else's work is paused or stopped. Its processes stay where they are,
 * so whatever they start is covered too.
 *
 * Written to the cgroup files and never with `systemctl set-property`: systemd up to v258 attaches one more copy of the
 * slice's bind program each time it realizes the slice (`prepareAgents`). The slices are never made here: a file that
 * isn't there (no such controller, no process of the agent yet) is left for the next rewrite.
 */
export class CallPriority {
  private readonly holds = new Map<symbol, { agentId: string; until: number }>();
  /** Agents' slices that may carry more than the usual. */
  private readonly raised: Set<number>;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly opts: {
      users: () => AgentUser[];
      root?: string;
      totalBytes?: number;
      now?: () => number;
      everyMs?: number;
    },
  ) {
    // A runner that was killed left its values behind.
    this.raised = new Set(opts.users().map((u) => u.uid));
    this.apply();
  }

  /** Until the returned function is called; an agent's holds add up, so its last one ends it. */
  hold(agentId: string): () => void {
    const key = Symbol(agentId);
    this.holds.set(key, { agentId, until: this.now() + CALL_HOLD_MAX_MS });
    this.apply();
    this.timer ??= setInterval(() => this.apply(), this.opts.everyMs ?? REWRITE_MS);
    this.timer.unref?.();
    return () => {
      if (this.holds.delete(key)) this.apply();
    };
  }

  close() {
    this.holds.clear();
    this.apply();
  }

  private apply() {
    for (const [key, h] of this.holds) if (h.until <= this.now()) this.holds.delete(key);
    const held = new Set([...this.holds.values()].map((h) => h.agentId));
    const uids = held.size > 0 ? this.opts.users().flatMap((u) => (held.has(u.id) ? [u.uid] : [])) : [];
    const total = this.opts.totalBytes ?? os.totalmem();
    const all = Math.min(2 * 2 ** 30, Math.floor(total / 8));
    // At the agents' own limit (`MemoryMax`) each one's counts whole: together at most a quarter of the RAM, or the
    // others would have next to nothing left to work in.
    const low = Math.min(all, Math.floor(total / 4 / Math.max(1, uids.length)));
    // A slice's protection from the rest of the computer is bounded by its parent's.
    this.write("memory.low", uids.length > 0 ? all : 0);
    for (const uid of new Set([...this.raised, ...uids])) {
      const on = uids.includes(uid);
      const slice = agentSlice(uid);
      this.write(path.join(slice, "cpu.weight"), on ? CALL_WEIGHT : USUAL_WEIGHT);
      this.write(path.join(slice, agentCategorySlice(uid, "browser"), "cpu.weight"), on ? CALL_WEIGHT : USUAL_WEIGHT);
      this.write(path.join(slice, "memory.low"), on ? low : 0);
      if (on) this.raised.add(uid);
      else this.raised.delete(uid);
    }
    if (held.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  private write(file: string, value: number) {
    let fd: number | null = null;
    try {
      fd = openSync(path.join(this.opts.root ?? AGENTS_CGROUP, file), constants.O_WRONLY | constants.O_TRUNC);
      writeSync(fd, String(value));
    } catch {
      // not there (yet)
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
}
