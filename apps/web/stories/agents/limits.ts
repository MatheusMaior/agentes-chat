import type { AiComputer, ApiClient, MachineAccount, PlanUsage } from "@agenteschat/client";
import { fakeMachinesOf, NOW } from "../../test/fake-api";

/** Made-up plan accounts at their limits, for the "Who thinks" stories. */

/** A plan's reading: its five-hour window `usedPercent` full, two hours before it resets. */
export const used = (usedPercent: number): PlanUsage => ({
  windows: [{ kind: "five_hour", usedPercent, resetsAt: new Date(NOW.getTime() + 2 * 3600_000).toISOString() }],
  source: "probe",
  at: NOW.toISOString(),
});

/** Walter's account on the MacBook, for all of his agents there: Claude's, or ChatGPT's with `kind` "codex". */
export const planAccount = (
  id: string,
  label: string,
  usedPercent: number,
  kind: "claude_code" | "codex" = "claude_code",
): MachineAccount => ({
  id,
  kind,
  label,
  named: true,
  email: `${id}@example.com`,
  plan: kind === "codex" ? "plus" : "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter Nogueira",
  mine: true,
  usedBy: [],
  usage: used(usedPercent),
  provider: null,
  keyHint: null,
  shared: true,
  serves: "everyone",
  useOrder: null,
  movable: true,
});

/** Walter's MacBook connected, with these accounts on it; `own`: its own sign-ins, as its runner reports them. */
export function macWith(api: ApiClient, accounts: MachineAccount[], own?: AiComputer["own"]) {
  const mac = fakeMachinesOf.get(api)?.pair({
    id: "machine_1",
    name: "MacBook",
    os: "darwin",
    access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
    browser: { available: true, version: "1", chrome: null, reason: null },
  });
  fakeMachinesOf.get(api)?.setAiAccounts({
    accounts: accounts.map((a) => ({ ...a, machineId: "machine_1", computer: "MacBook" })),
    computers: [
      {
        machineId: "machine_1",
        name: "MacBook",
        online: true,
        mine: true,
        canAdd: true,
        keys: true,
        brains: { claude_code: true, codex: true },
        ...(own ? { own } : {}),
      },
    ],
  });
  return mac;
}
