/**
 * The eight 16-bit groups of a valid IPv6 literal, in any notation: compressed (`::`), full, or with an embedded
 * dotted IPv4 tail. Classifying the groups (not a prefix string) is what keeps range checks from being fooled by an
 * alternate spelling of the same address, such as a hex IPv4-mapped form.
 */
export type Ipv6Groups = [number, number, number, number, number, number, number, number];

export function ipv6Groups(ip: string): Ipv6Groups | null {
  let s = ip;
  const dotted = /:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (dotted) {
    const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = dotted.slice(1, 5).map(Number);
    if ([b0, b1, b2, b3].some((n) => n > 255)) return null;
    s = `${s.slice(0, dotted.index + 1)}${((b0 << 8) | b1).toString(16)}:${((b2 << 8) | b3).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((x) => Number.parseInt(x, 16)));
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const groups = halves.length === 2 ? [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  if (groups.length !== 8 || groups.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return groups as Ipv6Groups;
}

const dottedQuad = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/**
 * The IPv4 address an IPv6 address carries where the packet ends up there: IPv4-mapped (`::ffff:0:0/96`),
 * IPv4-compatible (`::/96`, also `::1` and `::`), IPv4-translated (`::ffff:0:0:0/96`, RFC 2765), NAT64's well-known prefix (`64:ff9b::/96`, RFC 6052) and 6to4
 * (`2002::/16`, RFC 3056). Such an address is judged as that IPv4 address.
 */
export function embeddedIpv4(g: Ipv6Groups): string | null {
  const zero = (from: number, to: number) => g.slice(from, to).every((n) => n === 0);
  if (zero(0, 5) && (g[5] === 0 || g[5] === 0xffff)) return dottedQuad(g[6], g[7]);
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return dottedQuad(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return dottedQuad(g[6], g[7]);
  if (g[0] === 0x2002) return dottedQuad(g[1], g[2]);
  return null;
}

/**
 * Translation prefixes whose IPv4 address can't be read from the address alone: the rest of `64:ff9b::/32` (the
 * local-use `64:ff9b:1::/48` of RFC 8215 places it by a prefix length only its network knows) and Teredo
 * (`2001::/32`, the address obfuscated). Never judged as public.
 */
export const opaqueTranslation = (g: Ipv6Groups) =>
  (g[0] === 0x64 && g[1] === 0xff9b) || (g[0] === 0x2001 && g[1] === 0);
