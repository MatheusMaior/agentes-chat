/**
 * Test fake: the workspace's own domain for its agents' email (ADR 0333), same shapes as the server's
 * `…/email/domain` routes. `show` puts it in any state a screen draws; the calls move it on as the server's do.
 */
import type { ApiClient, EmailDomain, EmailDomainRecord } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { clone } from "./context";

/**
 * What a screen tells apart. `making`: the provider hasn't given its records yet. `conflict`: another mail server gets
 * the domain's email, `conflictMissing` with ours still to add. `proof`: another workspace asked for the name too. `moving`: its agents are on their way to it.
 * `broken`: a record is gone; `brokenConflict`: another server came before it; `lost`: the provider lost the domain, and no record helps. `expired`: never finished;
 * `letGo`: broken for 30 days.
 */
export type EmailDomainShown =
  | "making"
  | "pending"
  | "proof"
  | "conflict"
  | "conflictMissing"
  | "ready"
  | "moving"
  | "used"
  | "broken"
  | "brokenConflict"
  | "lost"
  | "expired"
  | "letGo";

export interface FakeEmailDomain {
  client: NonNullable<ApiClient["emailDomain"]>;
  now: EmailDomain | null;
  /** Agents a move leaves on their way; 0: they are there at once. */
  moving: number;
  /** Its zone's name servers, as every read says them. */
  nameServers: string[] | null;
  /** What the next call that changes something fails with. */
  refuse: ApiError | null;
  show(state: EmailDomainShown, domain?: string): EmailDomain;
}

const CHECKED = "2026-01-05T12:00:00.000Z";
const EXPIRES = "2026-01-08T12:00:00.000Z";
export const EMAIL_MX = "inbound.mail.example.net";

/** Refusals with the server's own codes and params. */
export const emailDomainRefusals = {
  invalid: () => new ApiError(400, "agent_mail.domain_invalid", "That isn't a domain you can use here"),
  taken: () => new ApiError(409, "agent_mail.domain_taken", "That domain is already in use"),
  hasEmail: (domain: string) =>
    new ApiError(409, "agent_mail.domain_has_email", `Email for ${domain} already goes somewhere else`, {
      suggestion: `agents.${domain}`,
    }),
  exists: (domain: string) =>
    new ApiError(409, "agent_mail.domain_exists", "Remove the domain you have first", { domain }),
  notReady: () => new ApiError(409, "agent_mail.domain_not_ready", "The domain's records are not all there yet"),
  limit: () => new ApiError(429, "agent_mail.domain_limit", "Too many domains today, try again tomorrow"),
};

/** The last two labels, as the names used in tests have it. */
const zoneOf = (domain: string) => domain.split(".").slice(-2).join(".");

export function emailDomainRecords(domain: string, found: (purpose: EmailDomainRecord["purpose"]) => boolean) {
  const zone = zoneOf(domain);
  const record = (
    purpose: EmailDomainRecord["purpose"],
    type: EmailDomainRecord["type"],
    name: string,
    value: string,
    priority: number | null = null,
  ): EmailDomainRecord => ({
    type,
    name,
    host: name === zone ? "@" : name.slice(0, -zone.length - 1),
    value,
    priority,
    purpose,
    optional: purpose === "policy",
    found: found(purpose),
  });
  return [
    record("sign", "TXT", `ms1._domainkey.${domain}`, `v=DKIM1; k=rsa; p=${"MIIBIjANBgkq".repeat(18)}`),
    record("return", "MX", `send.${domain}`, "feedback.mail.example.net", 10),
    record("return", "TXT", `send.${domain}`, "v=spf1 include:mail.example.net ~all"),
    record("policy", "TXT", `_dmarc.${domain}`, "v=DMARC1; p=none;"),
    record("receive", "MX", domain, EMAIL_MX, 10),
  ];
}

export function fakeEmailDomain(shown: EmailDomainShown, domain = "example.org", moving = 3): EmailDomain {
  const pending = ["making", "pending", "proof", "conflict", "conflictMissing"].includes(shown);
  const beaten = (found: (purpose: EmailDomainRecord["purpose"]) => boolean) =>
    emailDomainRecords(domain, found).map((r) =>
      r.purpose === "receive" ? { ...r, conflict: "mx.other.example.net" } : r,
    );
  const records = {
    making: () => null,
    lost: () => null,
    expired: () => null,
    letGo: () => null,
    pending: () => emailDomainRecords(domain, (p) => p === "sign"),
    proof: () => [
      ...emailDomainRecords(domain, () => true),
      ...emailDomainRecords(domain, () => false)
        .slice(0, 1)
        .map((r) => ({
          ...r,
          name: `_agentes.${domain}`,
          host: r.host.replace("ms1._domainkey", "_agentes"),
          value: `agentes-verify=${"0a1b2c3d".repeat(5)}`,
          purpose: "proof" as const,
        })),
    ],
    conflict: () => beaten(() => true),
    conflictMissing: () => beaten((p) => p === "sign"),
    brokenConflict: () => beaten(() => true),
    ready: () => emailDomainRecords(domain, () => true),
    moving: () => emailDomainRecords(domain, () => true),
    used: () => emailDomainRecords(domain, () => true),
    broken: () => emailDomainRecords(domain, (p) => p !== "receive"),
  }[shown]();
  return {
    domain,
    state: pending
      ? "pending"
      : shown === "lost" || shown === "brokenConflict"
        ? "broken"
        : shown === "moving" || shown === "used"
          ? "ready"
          : shown === "letGo"
            ? "expired"
            : (shown as EmailDomain["state"]),
    inUse: ["moving", "used", "broken", "brokenConflict", "lost"].includes(shown),
    moving: shown === "moving" ? moving : 0,
    zone: zoneOf(domain),
    records,
    checkedAt: shown === "making" ? null : CHECKED,
    expiresAt: pending ? EXPIRES : null,
    wasReady: !pending && shown !== "expired",
  };
}

export function createFakeEmailDomain(
  log: (method: string, ...args: unknown[]) => void,
  /** Throws the server's 404 where agents have no email; whether the workspace may have a domain of its own. */
  allowed: () => boolean,
  /** The agents' addresses follow it. */
  changed: (now: EmailDomain | null) => void,
): FakeEmailDomain {
  const refused = () => {
    allowed();
    const error = fake.refuse;
    fake.refuse = null;
    if (error) throw error;
  };
  const its = () => {
    if (!fake.now) throw new ApiError(404, "agent_mail.no_domain", "This workspace has no domain of its own");
    return fake.now;
  };
  const now = () => clone(fake.now && { ...fake.now, nameServers: fake.nameServers });
  const fake: FakeEmailDomain = {
    now: null,
    moving: 0,
    nameServers: null,
    refuse: null,
    show(state, domain) {
      fake.now = fakeEmailDomain(state, domain ?? fake.now?.domain, fake.moving || undefined);
      changed(fake.now);
      return fake.now;
    },
    client: {
      get: async (orgId) => {
        log("emailDomain.get", orgId);
        allowed();
        return now();
      },
      add: async (orgId, typed) => {
        log("emailDomain.add", orgId, typed);
        refused();
        if (!allowed()) throw new ApiError(404, "agent_mail.off", "Agents have no email of their own here");
        const domain = typed.trim().toLowerCase();
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw emailDomainRefusals.invalid();
        if (fake.now && fake.now.domain !== domain) throw emailDomainRefusals.exists(fake.now.domain);
        if (!fake.now || fake.now.state === "expired")
          fake.now = { ...fakeEmailDomain("pending", domain), records: emailDomainRecords(domain, () => false) };
        return now();
      },
      check: async (orgId) => {
        log("emailDomain.check", orgId);
        refused();
        its();
        return now();
      },
      use: async (orgId, inUse) => {
        log("emailDomain.use", orgId, inUse);
        refused();
        const own = its();
        if (inUse && !own.inUse && own.state !== "ready") throw emailDomainRefusals.notReady();
        if (own.inUse !== inUse) {
          Object.assign(own, { inUse, moving: fake.moving });
          changed(own);
        }
        return now();
      },
      remove: async (orgId) => {
        log("emailDomain.remove", orgId);
        refused();
        fake.now = null;
        changed(null);
        return null;
      },
    },
  };
  return fake;
}
