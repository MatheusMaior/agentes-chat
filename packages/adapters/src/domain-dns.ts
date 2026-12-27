import { Resolver } from "node:dns/promises";
import { withTimeout } from "./imap";
import { siteDomain } from "./site-domain";

/**
 * What the public DNS says of a name. An empty answer means there is no such record; a lookup that got no answer
 * throws, so nothing is ever taken for missing because a resolver was down. `mx` and `txt` ask the domain's own name
 * servers first: any other resolver goes on answering "no such record" from memory for as long as the zone asks, often
 * half an hour, to a person who has added the record since. What those don't have is missing only once the machine's
 * resolver says so too: a server that hands the name on to others' servers reads as having nothing.
 */
export interface DomainDns {
  mx(name: string): Promise<{ host: string; priority: number }[]>;
  /** Each record whole, however many strings it is cut into. */
  txt(name: string): Promise<string[]>;
  /** Empty for a name that is no zone of its own. */
  ns(name: string): Promise<string[]>;
}

/** Answers that say there is nothing there, rather than that nobody answered. */
const NOTHING = new Set(["ENODATA", "ENOTFOUND"]);

/** What is asked of a resolver, the machine's or one name server's. */
export type DnsResolver = Pick<
  Resolver,
  "setServers" | "resolve4" | "resolve6" | "resolveCname" | "resolveMx" | "resolveNs" | "resolveSoa" | "resolveTxt"
>;

type Lookup<T> = (from: DnsResolver, name: string) => Promise<T[]>;

/** Together they bound one lookup: the name servers', then the machine's resolver. */
const ZONE_MS = 4000;
const MACHINE_MS = 3800;
const SERVER_TIMEOUT_MS = 1000;
/** For a name server's address, so that one nobody can find leaves time to ask the others. */
const ADDRESS_MS = 1000;
/** Whoever has the domain picks its name servers, its aliases and how deep they are: each is more lookups. */
const MAX_SERVERS = 4;
const MAX_ALIASES = 3;
const MAX_LABELS_UNDER_SITE = 8;

async function orNone<T>(lookup: Promise<T[]>): Promise<T[]> {
  try {
    return await lookup;
  } catch (error) {
    if (NOTHING.has(String((error as { code?: unknown }).code))) return [];
    throw error;
  }
}

/** `isBlockedAddress`: the addresses no query is sent to, since a domain may name any address as its name server's. */
export function createDomainDns(
  isBlockedAddress: (address: string) => boolean,
  newResolver: (timeout: number) => DnsResolver = (timeout) => new Resolver({ timeout, tries: 1 }),
): DomainDns {
  const machine = newResolver(3000);

  /** The zone a name is in, the closest name up that has name servers, and the addresses of those. */
  const zoneOf = async (name: string, over: AbortSignal): Promise<{ zone: string; servers: string[] }> => {
    const site = siteDomain(name.replaceAll("_", ""));
    const labels = name.split(".");
    const under = site ? labels.length - site.split(".").length : Number.POSITIVE_INFINITY;
    if (under > MAX_LABELS_UNDER_SITE) throw new Error("No zone to look for");
    for (let n = 0; n <= under; n++) {
      over.throwIfAborted();
      const zone = labels.slice(n).join(".");
      const hosts = (await orNone(machine.resolveNs(zone))).slice(0, MAX_SERVERS);
      over.throwIfAborted();
      if (!hosts.length) continue;
      // An alias is no zone: those are the name servers of what it points to.
      if (n < under && (await orNone(machine.resolveCname(zone))).length) continue;
      const found = await Promise.allSettled([
        ...hosts.map((host) => withTimeout(machine.resolve4(host), ADDRESS_MS)),
        ...hosts.map((host) => withTimeout(machine.resolve6(host), ADDRESS_MS)),
      ]);
      const addresses = found.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
      const open = addresses.filter((address) => !isBlockedAddress(address));
      return { zone, servers: [...new Set(open)].slice(0, MAX_SERVERS) };
    }
    throw new Error("No name servers");
  };

  const askZone = async <T>(
    name: string,
    lookup: Lookup<T>,
    over: AbortSignal,
    aliases = MAX_ALIASES,
  ): Promise<T[]> => {
    const { zone, servers } = await zoneOf(name, over);
    let failed: unknown = new Error("No name server with a public address");
    // One resolver each: a resolver with several servers stops at the first that refuses.
    for (const address of servers) {
      over.throwIfAborted();
      let alias: string | undefined;
      try {
        const server = newResolver(SERVER_TIMEOUT_MS);
        server.setServers([address]);
        const found = await orNone(lookup(server, name));
        if (found.length) return found;
        // A name server answers for its own zones only, so an alias to another zone reads as no record.
        [alias] = await orNone(server.resolveCname(name));
        if (!alias) {
          // One that doesn't have the zone may answer with nothing too: this throws there.
          await server.resolveSoa(zone);
          return [];
        }
      } catch (error) {
        failed = error;
        continue;
      }
      if (!aliases) throw new Error("Too many aliases");
      return askZone(alias, lookup, over, aliases - 1);
    }
    throw failed;
  };

  const ask = async <T>(name: string, lookup: Lookup<T>): Promise<T[]> => {
    const over = new AbortController();
    try {
      const found = await withTimeout(askZone(name, lookup, over.signal), ZONE_MS);
      if (found.length) return found;
    } catch {
      // The machine's resolver is asked in their place.
    } finally {
      over.abort();
    }
    return withTimeout(orNone(lookup(machine, name)), MACHINE_MS);
  };

  return {
    mx: async (name) =>
      (await ask(name, (from, at) => from.resolveMx(at))).map((r) => ({
        host: r.exchange.toLowerCase(),
        priority: r.priority,
      })),
    txt: async (name) => (await ask(name, (from, at) => from.resolveTxt(at))).map((parts) => parts.join("")),
    ns: async (name) => (await orNone(machine.resolveNs(name))).map((host) => host.toLowerCase().replace(/\.$/, "")),
  };
}
