import { parse } from "tldts";

/**
 * The site a host belongs to, as its icon is asked for (ADR 0278 §9): its registrable domain by the public suffix list,
 * private suffixes included (`docs.github.com` → `github.com`, `a.someone.github.io` → `someone.github.io`). Null for
 * what is no public site: an IP address, a single name, a name under no known suffix (`printer.local`, `db.internal`)
 * or in a network's own zone (`.arpa`, `.onion`), a suffix alone, or a host with a port. The apps load it lazily: the
 * list is about 45 KB.
 */
export function siteDomain(host: string): string | null {
  const name = host.toLowerCase();
  if (name.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name) || /\.(arpa|onion)$/.test(name)) return null;
  const { domain, isIcann, isPrivate } = parse(name, { allowPrivateDomains: true });
  return isIcann || isPrivate ? domain : null;
}

/** Whether a host is `domain` or a name under it, both in lower case. */
export const isUnderDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** Where this server answers a site's icon (`siteDomain`'s), for everyone alike. */
export const siteIconPath = (domain: string) => `/api/site-icons/${domain}.webp`;
