import type { EmailDomainRecord } from "../api/types";

/** Where a domain's DNS is managed, as a person knows it. */
export interface DnsHost {
  name: string;
  /** Its page of a domain's records, or the nearest one that opens for anyone signed in there. */
  url: (zone: string) => string;
  /**
   * Its dashboard takes many records at once: from a `file`, or as `text` pasted into it. `path`: the way there, in the
   * dashboard's own words.
   */
  imports?: { as: "file" | "text"; path: (zone: string) => string };
}

const at = (url: string) => () => url;

/**
 * By a part of its name servers' names. Shared ones (`googledomains.com`, `nsone.net`) are left out: they serve more
 * than one host, and a wrong name sends the person to the wrong place.
 */
const HOSTS: [string, DnsHost][] = [
  [
    ".ns.cloudflare.com",
    {
      name: "Cloudflare",
      url: at("https://dash.cloudflare.com/?to=/:account/:zone/dns/records"),
      imports: { as: "file", path: at("DNS › Records › Import and Export") },
    },
  ],
  [
    ".awsdns-",
    {
      name: "Amazon Route 53",
      url: at("https://console.aws.amazon.com/route53/v2/hostedzones"),
      imports: { as: "text", path: (zone) => `Hosted zones › ${zone} › Import zone file` },
    },
  ],
  [
    ".domaincontrol.com",
    {
      name: "GoDaddy",
      url: (zone) => `https://dcc.godaddy.com/control/dnsmanagement?domainName=${encodeURIComponent(zone)}`,
      imports: { as: "file", path: at("DNS › Actions › Import Zone File") },
    },
  ],
  [
    ".dns-parking.com",
    {
      name: "Hostinger",
      // No import: one of its two choices there deletes every record the domain has.
      url: at("https://hpanel.hostinger.com/domains"),
    },
  ],
  [
    ".registrar-servers.com",
    {
      name: "Namecheap",
      url: (zone) => `https://ap.www.namecheap.com/domains/domaincontrolpanel/${encodeURIComponent(zone)}/advancedns`,
    },
  ],
  [".vercel-dns.com", { name: "Vercel", url: at("https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fdomains") }],
  [
    ".digitalocean.com",
    {
      name: "DigitalOcean",
      url: (zone) => `https://cloud.digitalocean.com/networking/domains/${encodeURIComponent(zone)}`,
    },
  ],
  [
    ".squarespacedns.com",
    {
      name: "Squarespace",
      url: (zone) => `https://account.squarespace.com/domains/managed/${encodeURIComponent(zone)}/dns/dns-settings`,
    },
  ],
  [".ns.porkbun.com", { name: "Porkbun", url: at("https://porkbun.com/account/domainsSpeedy") }],
  [".gandi.net", { name: "Gandi", url: at("https://admin.gandi.net/domain") }],
  [".ui-dns.", { name: "IONOS", url: at("https://my.ionos.com/domains") }],
  [".name.com", { name: "Name.com", url: at("https://www.name.com/account/domain") }],
  [".azure-dns.", { name: "Azure DNS", url: at("https://portal.azure.com") }],
];

/** Who manages a zone, by its name servers; null when they don't say, or don't all say the same. */
export function dnsHost(nameServers: string[] | null | undefined): DnsHost | null {
  const found = new Set(
    (nameServers ?? []).map((ns) => {
      const name = `.${ns.toLowerCase().replace(/\.$/, "")}`;
      return HOSTS.find(([part]) =>
        part.endsWith(".") || part.endsWith("-") ? name.includes(part) : name.endsWith(part),
      )?.[1];
    }),
  );
  const [only] = found;
  return found.size === 1 && only ? only : null;
}

/** A TXT record holds strings of up to 255 characters each, read as one. */
const TXT_MAX = 255;
const quoted = (value: string) =>
  (value.match(new RegExp(`[\\s\\S]{1,${TXT_MAX}}`, "g")) ?? [""])
    .map((part) => `"${part.replace(/["\\]/g, "\\$&")}"`)
    .join(" ");

/** Records as a zone file (RFC 1035), whole names with their final dot, so an importer never adds the zone twice. */
export const zoneFile = (records: Pick<EmailDomainRecord, "type" | "name" | "value" | "priority">[]) =>
  records
    .map(({ type, name, value, priority }) =>
      [
        `${name}.`,
        "3600",
        "IN",
        type,
        type === "TXT" ? quoted(value) : `${priority ?? 10} ${value.replace(/\.$/, "")}.`,
      ].join("\t"),
    )
    .join("\n")
    .concat("\n");
