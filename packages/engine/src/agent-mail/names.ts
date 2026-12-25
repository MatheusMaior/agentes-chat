import { randomInt } from "node:crypto";
import { type Executor, eq, schema } from "@agenteschat/db";
import { mailLocalPart, slugify } from "@agenteschat/tokens/names";
import { sha256 } from "../crypto";
import { cutText } from "../format";

const { mailNames, organizationSettings, organizations } = schema;

/**
 * Names that would pass for the service itself, or that have a DNS record of their own, which the domain's wildcard MX
 * then doesn't cover. MillionSend takes no inbox on the label of its return path (`send`) or of its tracking links.
 */
const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "administrator",
  "postmaster",
  "hostmaster",
  "webmaster",
  "abuse",
  "security",
  "support",
  "billing",
  "noreply",
  "no-reply",
  "mailer-daemon",
  "root",
  "help",
  "info",
  "legal",
  "privacy",
  "official",
  "team",
  "staff",
  "agentes",
  "millionsend",
  "www",
  "send",
  "links",
  "link",
  "track",
  "tracking",
  "click",
  "clicks",
  "mail",
  "mx",
  "smtp",
  "imap",
  "ns1",
  "ns2",
  "autodiscover",
  "autoconfig",
]);

const SLUG_MAX = 24;
/** What MillionSend takes as a From name. */
const FROM_NAME_MAX = 78;

const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const sixRandom = () => Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join("");

/** Keeps `key` for good; false: it was there already. */
export async function rememberName(tx: Executor, key: string): Promise<boolean> {
  const [kept] = await tx
    .insert(mailNames)
    .values({ nameHash: sha256(key) })
    .onConflictDoNothing()
    .returning({ hash: mailNames.nameHash });
  return Boolean(kept);
}

/** The names tried for one wanted, by number: `base`, `base-2` to `base-9`, then `base-` and six random characters. */
export const nthName = (base: string, n: number) => (n === 1 ? base : `${base}-${n <= 9 ? n : sixRandom()}`);

/**
 * Takes the first free name (`nthName`), for good. `keyOf`: what its hash is of. A name asked for by two transactions
 * at once goes to the first that commits.
 */
async function reserve(tx: Executor, base: string, keyOf: (name: string) => string, reserved = false): Promise<string> {
  for (let n = reserved ? 2 : 1; ; n++) {
    const name = nthName(base, n);
    if (await rememberName(tx, keyOf(name))) return name;
  }
}

/**
 * The workspace's part of its agents' addresses, a DNS label chosen from its name once, with its first address. Its
 * settings row is held until the transaction ends, so two first agents take one name.
 */
export async function workspaceMailSlug(tx: Executor, orgId: string): Promise<string> {
  const settings = eq(organizationSettings.orgId, orgId);
  const chosen = tx.select({ slug: organizationSettings.mailSlug }).from(organizationSettings).where(settings);
  const [had] = await chosen;
  if (had?.slug) return had.slug;
  await tx.insert(organizationSettings).values({ orgId }).onConflictDoNothing();
  const [row] = await tx
    .select({ slug: organizationSettings.mailSlug, name: organizations.name })
    .from(organizationSettings)
    .innerJoin(organizations, eq(organizations.id, organizationSettings.orgId))
    .where(settings)
    .for("update", { of: organizationSettings });
  if (!row) throw new Error("workspace not found");
  if (row.slug) return row.slug;
  const base = slugify(row.name).slice(0, SLUG_MAX).replace(/-$/, "");
  // A name in another script or of emoji leaves nothing to write.
  const readable = base.length >= 2;
  const slug = await reserve(
    tx,
    readable ? base : `team-${sixRandom()}`,
    (name) => `slug:${name}`,
    RESERVED_SLUGS.has(base),
  );
  await tx.update(organizationSettings).set({ mailSlug: slug, updatedAt: new Date() }).where(settings);
  return slug;
}

/** A new address for an agent called `handle` on `domain` (the workspace's own part included), never given before. */
export async function reserveAddress(tx: Executor, handle: string, domain: string): Promise<string> {
  const local = await reserve(tx, mailLocalPart(handle), (name) => `${name}@${domain}`);
  return `${local}@${domain}`;
}

/** A name as an email header may carry it, without what would make it read as an address or a link. */
const plainName = (name: string) =>
  name
    .replace(/[\p{C}"“”@:<>]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * What recipients see as the sender, the one wanted first: MillionSend refuses a name that reads like an address, a
 * link or a phone number, and an agent never goes without an address because of what its workspace is called.
 */
export function fromNames(agent: string, workspace: string): string[] {
  const [who, where] = [plainName(agent), plainName(workspace)];
  const role = who ? `${cutText(who, FROM_NAME_MAX - ", AI agent".length)}, AI agent` : "AI agent";
  const full = where ? cutText(`${role} at ${where}`, FROM_NAME_MAX).trim() : role;
  return [...new Set([full, role, "AI agent"])];
}
