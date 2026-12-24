import { execFile } from "node:child_process";
import { BlockList, isIP, type Socket } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { embeddedIpv4, ipv6Groups, opaqueTranslation } from "@agenteschat/adapters/ip-address";
import type { MachineEgress } from "@agenteschat/adapters/machine-protocol";
import { type AgentUser, systemLauncher } from "./agent-users";

export function publicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (!family || ip.includes("%")) return false;
  if (family === 6) {
    const g = ipv6Groups(ip.toLowerCase());
    if (!g) return false;
    const v4 = embeddedIpv4(g);
    if (v4) return publicAddress(v4);
    return !opaqueTranslation(g) && (g[0] & 0xe000) === 0x2000;
  }
  const [a = 0, b = 0, c = 0] = ip.split(".").map(Number);
  return (
    a !== 0 &&
    a !== 10 &&
    a !== 127 &&
    a < 224 &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && b === 168) &&
    !(a === 192 && b === 88 && c === 99) &&
    !(a === 198 && (b === 18 || b === 19)) &&
    !(a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Whether `ip` is on one of this computer's own networks (an interface's subnet). `publicAddress` lets a global IPv6
 * address through, yet devices at home have those too (the router is often the prefix's `::1`), as can a LAN with
 * public IPv4 addresses: a connection lent to others never reaches those.
 */
export function onOwnNetwork(
  ip: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  const family = isIP(ip);
  if (!family) return false;
  const own = new BlockList();
  for (const a of Object.values(interfaces).flat()) {
    const [net, prefix] = a?.cidr?.split("/") ?? [];
    if (!net || !prefix) continue;
    try {
      own.addSubnet(net, Number(prefix), net.includes(":") ? "ipv6" : "ipv4");
    } catch {
      // An address the list can't hold is no network to keep out.
    }
  }
  return own.check(ip, family === 6 ? "ipv6" : "ipv4");
}

/** How long an address may stay silent before the next one is tried beside it (RFC 8305). */
const NEXT_ADDRESS_MS = 250;

/**
 * A connection to the first of a name's `addresses` that answers, as browsers do: a computer with no IPv6 route still
 * resolves IPv6 addresses, often first. The other family's first address goes second, and `timeoutMs` covers them all.
 * The caller has checked every address.
 */
export function dialAny(
  addresses: string[],
  port: number,
  connect: (host: string, port: number) => Socket,
  timeoutMs: number,
): Promise<Socket> {
  const [first = "", ...rest] = addresses;
  const other = rest.find((ip) => isIP(ip) !== isIP(first));
  const queue = other ? [first, other, ...rest.filter((ip) => ip !== other)] : [...addresses];
  return new Promise((resolve, reject) => {
    const trying = new Set<Socket>();
    let next: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(next);
      clearTimeout(deadline);
      for (const tcp of trying) tcp.destroy();
      trying.clear();
    };
    const deadline = setTimeout(() => {
      stop();
      reject(new Error("The site didn't answer in time"));
    }, timeoutMs);
    const tryNext = () => {
      clearTimeout(next);
      const address = queue.shift();
      if (!address) {
        if (trying.size > 0) return;
        stop();
        return reject(new Error("The site refused the connection"));
      }
      const tcp = connect(address, port);
      trying.add(tcp);
      tcp.once("connect", () => {
        if (!trying.delete(tcp)) return;
        stop();
        resolve(tcp);
      });
      tcp.once("error", () => {
        if (trying.delete(tcp)) tryNext();
      });
      if (queue.length > 0) next = setTimeout(tryNext, NEXT_ADDRESS_MS);
    };
    tryNext();
  });
}

export function parseEgress(value: unknown): MachineEgress | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.ip !== "string" || !publicAddress(v.ip)) return null;
  const country =
    typeof v.country === "string" && /^[A-Z]{2}$/.test(v.country) && v.country !== "XX" ? v.country : undefined;
  return { ip: v.ip, ...(country ? { country } : {}) };
}

/** The observation survives an occasional failed lookup, but never an extended outage. */
export class EgressObservation {
  private failed = 0;
  /** Lookups in a row that answered what was already known. */
  private same = 0;
  private value: MachineEgress | null = null;
  get current() {
    return this.value;
  }
  /** Known, and two lookups in a row since then (or since `doubt`) said the same. */
  get steady() {
    return this.same >= 2;
  }
  /** The route may have changed: the address stays until the next lookups say. */
  doubt() {
    this.same = 0;
  }
  record(answer: unknown) {
    const parsed = parseEgress(answer);
    this.failed = parsed ? 0 : this.failed + 1;
    const next = parsed ?? (this.failed >= 3 ? { ip: null } : this.value);
    const changed = JSON.stringify(next) !== JSON.stringify(this.value);
    this.same = parsed && !changed ? this.same + 1 : 0;
    if (changed) this.value = next;
    return this.value;
  }
  reset() {
    this.failed = this.same = 0;
    this.value = null;
  }
  clear() {
    this.failed = 3;
    this.same = 0;
    this.value = { ip: null };
  }
}

/** No machine credentials enter the agent process. Its route is the same route its programs use. */
export async function probeEgress(
  server: string,
  user?: AgentUser,
  get: typeof fetch = fetch,
  run: typeof execFile = execFile,
  systemd?: boolean,
): Promise<unknown> {
  const url = new URL(`${server.replace(/\/+$/, "")}/api/machines/ip`);
  if (!user) {
    const response = await get(url, { signal: AbortSignal.timeout(10_000), redirect: "error", cache: "no-store" });
    if (!response.ok) throw new Error("Address lookup failed");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty address lookup");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > 4096) {
          await reader.cancel();
          throw new Error("Address lookup too large");
        }
        chunks.push(next.value);
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  const launch = systemLauncher(user, systemd);
  const [file, ...args] = [
    ...launch.prefix,
    "/usr/bin/curl",
    "-q",
    "--noproxy",
    "*",
    "--silent",
    "--show-error",
    "--fail",
    "--max-time",
    "10",
    "--max-filesize",
    "4096",
    url.href,
  ];
  return new Promise((resolve, reject) => {
    run(
      file as string,
      args,
      { env: { ...launch.env, AGENTES_NETWORK_OBSERVATION: "1" }, cwd: launch.home, timeout: 12_000, maxBuffer: 4096 },
      (error, stdout) => {
        if (error) return reject(new Error("Address lookup failed"));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("Invalid address lookup"));
        }
      },
    );
  });
}
