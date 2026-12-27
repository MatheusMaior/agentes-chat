/**
 * Test fake: the agents' own email (ADR 0333), same shapes as the server's `…/agents/{id}/email*` and `…/email`
 * routes. A workspace has it once `on()` gave it the domain; until then every read is the server's 404.
 */
import type {
  AgentEmailConversation,
  AgentEmailFilter,
  AgentEmailHealth,
  AgentEmailPage,
  AgentEmailQuestion,
  AgentEmailSettings,
  AgentEmailThread,
  ApiClient,
  OrgAgentMail,
  WorkspaceEmail,
} from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { mailLocalPart } from "@agenteschat/ui/names";
import { clone } from "./context";
import { createFakeEmailDomain, type FakeEmailDomain } from "./email-domain";

export const EMAIL_DOMAIN = "agents.example.com";

export interface FakeAgentEmail {
  client: NonNullable<ApiClient["agentEmail"]>;
  /** What `GET /me` says of it (`OrgSummary.agentMail`); undefined while off. */
  org: OrgAgentMail | undefined;
  /** The workspace's own domain (`emailDomain`), for one that may have it (`org.ownDomain`). */
  domain: FakeEmailDomain;
  /** How the workspace's emails fare, on every read; null: a server that doesn't say. */
  health: AgentEmailHealth | null;
  /** Turns the feature on, with an address for each agent there is. `ownDomain`: the workspace may have its own. */
  on(suffix?: string, ownDomain?: boolean): void;
  settings: Map<string, AgentEmailSettings>;
  threads: Map<string, AgentEmailThread[]>;
  /** One with no state of its own has its line's in `threads`, as the server says both. */
  conversations: Map<string, Omit<AgentEmailConversation, "state" | "reason"> & Partial<AgentEmailConversation>>;
  /** The text of an email in Spam, by its id. One with none is gone from the mail service. */
  heldTexts: Map<string, string>;
  /** The request behind whatever waits for the reader. */
  approvalId: string;
  /** What waits is this question of the agent's instead. */
  question: AgentEmailQuestion | null;
  /** What "Not spam" and a file fail with, until it is null again. */
  refuse: ApiError | null;
  notice: AgentEmailPage["notice"];
  /** The address a new agent gets, as the server gives it. */
  add(agent: { id: string; handle: string }, enabled?: boolean): void;
}

/** Every notice there is of bounces and complaints, with numbers the server's own lines give. */
export const EMAIL_HEALTH = {
  ok: { status: "ok", metric: null, rate: 0, limit: 0, sent: 0, resumesAt: null },
  bounceWarning: { status: "warning", metric: "bounce", rate: 0.043, limit: 0.04, sent: 300, resumesAt: null },
  complaintWarning: {
    status: "warning",
    metric: "complaint",
    rate: 0.0006,
    limit: 0.0005,
    sent: 5_000,
    resumesAt: null,
  },
  bouncePaused: {
    status: "paused",
    metric: "bounce",
    rate: 0.062,
    limit: 0.05,
    sent: 210,
    resumesAt: "2026-01-10T00:00:00.000Z",
  },
  complaintPaused: {
    status: "paused",
    metric: "complaint",
    rate: 0.002,
    limit: 0.001,
    sent: 1_500,
    resumesAt: "2026-01-10T00:00:00.000Z",
  },
} satisfies Record<string, AgentEmailHealth>;

/** The server's own check: an address, or `@domain` (its `@` may be left out). */
const RULE = /^(?:[^\s@]+)?@?[^\s@]+\.[^\s@.]+$/;

export function createFakeAgentEmail(
  log: (method: string, ...args: unknown[]) => void,
  agents: () => { id: string; handle: string; canEdit?: boolean }[],
): FakeAgentEmail {
  const off = () => new ApiError(404, "agent_mail.off", "Agents have no email on this server");
  const org = () => {
    if (!fake.org) throw off();
    return fake.org;
  };
  const settingsOf = (agentId: string) => {
    org();
    const agent = agents().find((a) => a.id === agentId);
    const found = fake.settings.get(agentId);
    if (!agent || !found) throw new ApiError(404, "not_found", "Agent not found");
    if (agent.canEdit === false)
      throw new ApiError(403, "agent_mail.not_allowed", "Only who edits the agent reads and sets its email");
    return found;
  };
  /** The folders a conversation is in, by its emails; one the test gave none for, by its line. */
  const isIn = (row: AgentEmailThread, folder: AgentEmailFilter) => {
    const items = fake.conversations.get(row.id)?.items;
    if (folder === "all") return true;
    if (folder === "waiting") return row.state === "waiting";
    if (folder === "held") return items ? items.some((i) => i.state === "held") : row.state === "held";
    if (folder === "sent") return items ? items.some((i) => i.direction === "out") : row.lastIsOurs;
    return items ? items.some((i) => i.direction === "in" && i.state !== "held") : row.state !== "held";
  };
  /** A line as a folder says it: of its newest email there. */
  const lineIn = (row: AgentEmailThread, folder: AgentEmailFilter): AgentEmailThread => {
    const mine = fake.conversations
      .get(row.id)
      ?.items.findLast((i) => (folder === "sent" ? i.direction === "out" : folder === "held" && i.state === "held"));
    if (!mine) return row;
    // In Sent, what didn't arrive comes before what waits or is held.
    const failed = folder === "sent" && (mine.state === "failed" || mine.state === "bounced");
    return {
      ...row,
      at: mine.at,
      snippet: mine.text ?? "",
      lastIsOurs: mine.direction === "out",
      ...(failed ? { state: "failed", reason: mine.reason ?? mine.state } : {}),
    };
  };
  const lineOf = (agentId: string, threadId: string) => {
    settingsOf(agentId);
    const talk = fake.conversations.get(threadId);
    const row = fake.threads.get(agentId)?.find((r) => r.id === threadId);
    if (!talk && !row) throw new ApiError(404, "agent_mail.thread_not_found", "Email conversation not found");
    return { talk, row };
  };
  const heldOf = (agentId: string, threadId: string, itemId: string) => {
    const { talk, row } = lineOf(agentId, threadId);
    const item = talk?.items.find((i) => i.id === itemId);
    const text = item?.text ?? fake.heldTexts.get(itemId);
    if (!item || text === undefined) throw new ApiError(410, "agent_mail.held_gone", "The email is no longer kept");
    return { row, item, text };
  };
  const health = () => (fake.health ? { health: fake.health } : {});
  const workspace = (): WorkspaceEmail => {
    const { ownDomain: _, ...mail } = org();
    return {
      ...mail,
      agents: agents().flatMap((a) => {
        const s = fake.settings.get(a.id);
        return s ? [{ agentId: a.id, address: s.address, enabled: s.enabled, state: s.state }] : [];
      }),
      ...health(),
    };
  };
  /** The part of its addresses the server gave, back when they are on the workspace's own domain. */
  let home: string | null = null;
  const domain = createFakeEmailDomain(
    log,
    () => org().ownDomain,
    (own) => {
      // New agents go on it at once; the ones there are, once their inbox is made, and stay while it is broken.
      org().suffix = own?.inUse && own.state === "ready" ? `@${own.domain}` : home;
      const at = own?.inUse ? `@${own.domain}` : home;
      if (at && !own?.moving)
        for (const s of fake.settings.values()) if (s.address) s.address = s.address.replace(/@.*/, at);
    },
  );
  const turn = (s: AgentEmailSettings, enabled: boolean) =>
    Object.assign(s, { enabled, state: enabled ? "on" : "off" });

  const fake: FakeAgentEmail = {
    org: undefined,
    settings: new Map(),
    threads: new Map(),
    conversations: new Map(),
    heldTexts: new Map(),
    approvalId: "mail-approval",
    question: null,
    refuse: null,
    notice: null,
    health: null,
    domain,
    on(suffix = `@acme.${EMAIL_DOMAIN}`, ownDomain = false) {
      home = suffix;
      fake.org = { domain: EMAIL_DOMAIN, suffix, newAgents: true, ownDomain };
      for (const agent of agents()) fake.add(agent);
    },
    add(agent, enabled = fake.org?.newAgents ?? true) {
      if (!fake.org) return;
      fake.settings.set(agent.id, {
        address: `${mailLocalPart(agent.handle)}${fake.org.suffix ?? `@${EMAIL_DOMAIN}`}`,
        enabled,
        state: enabled ? "on" : "off",
        writers: "anyone",
        writerRules: [],
      });
    },
    client: {
      list: async (orgId, agentId, query = {}) => {
        log("agentEmail.list", orgId, agentId, query);
        settingsOf(agentId);
        const all = fake.threads.get(agentId) ?? [];
        const q = query.q?.toLowerCase();
        const folder = query.filter ?? "all";
        const of = (f: AgentEmailFilter) => all.filter((t) => isIn(t, f));
        const asks = of("waiting").filter((t) => t.mine);
        const asked = { count: asks.length, subject: asks.at(-1)?.subject ?? "" };
        return clone({
          threads: of(folder)
            .filter((t) => !q || `${t.name} ${t.address} ${t.subject} ${t.snippet}`.toLowerCase().includes(q))
            .map((t) => lineIn(t, folder))
            .sort((a, b) => b.at.localeCompare(a.at)),
          counts: {
            waiting: of("waiting").length,
            held: of("held").length,
            unread: of("inbox").filter((t) => t.unread).length,
            all: all.length,
          },
          asks: asks[0] && !fake.question ? { ...asked, approvalId: fake.approvalId } : null,
          waits: asks[0]
            ? {
                ...asked,
                questions: Boolean(fake.question),
                ...(fake.question ? { question: fake.question } : { approvalId: fake.approvalId }),
              }
            : null,
          asOf: new Date().toISOString(),
          nextCursor: null,
          notice: fake.notice,
          ...health(),
        });
      },
      thread: async (orgId, agentId, threadId) => {
        log("agentEmail.thread", orgId, agentId, threadId);
        const { talk, row } = lineOf(agentId, threadId);
        if (!talk) throw new ApiError(404, "agent_mail.thread_not_found", "Email conversation not found");
        const { state = null, reason = null, mine, unread = false } = row ?? {};
        const now = { state, reason, mine, unread, ...talk };
        return clone({
          ...now,
          ...(!now.mine ? {} : fake.question ? { question: fake.question } : { approvalId: fake.approvalId }),
          asOf: new Date().toISOString(),
        });
      },
      markRead: async (orgId, agentId, threadId, read, asOf) => {
        log("agentEmail.markRead", orgId, agentId, threadId, read, asOf);
        const { talk, row } = lineOf(agentId, threadId);
        if (row) row.unread = !read;
        if (read) for (const item of talk?.items ?? []) item.unread = false;
      },
      markAllRead: async (orgId, agentId, asOf) => {
        log("agentEmail.markAllRead", orgId, agentId, asOf);
        settingsOf(agentId);
        for (const row of fake.threads.get(agentId) ?? []) if (isIn(row, "inbox")) row.unread = false;
      },
      setSpam: async (orgId, agentId, threadId, spam) => {
        log("agentEmail.setSpam", orgId, agentId, threadId, spam);
        const { talk, row } = lineOf(agentId, threadId);
        for (const item of talk?.items ?? []) {
          if (spam && item.direction === "in" && item.state !== "held") {
            fake.heldTexts.set(item.id, item.text ?? "");
            Object.assign(item, { state: "held", reason: "person", text: null, releasable: true });
          } else if (!spam && item.state === "held" && item.reason === "person")
            Object.assign(item, {
              state: "received",
              reason: null,
              text: fake.heldTexts.get(item.id) ?? "",
              releasable: undefined,
            });
        }
        if (row) Object.assign(row, spam ? { state: "held", reason: "person" } : { state: null, reason: null });
        return fake.client.thread(orgId, agentId, threadId);
      },
      heldText: async (orgId, agentId, threadId, itemId) => {
        log("agentEmail.heldText", orgId, agentId, threadId, itemId);
        return { text: heldOf(agentId, threadId, itemId).text };
      },
      file: async (orgId, agentId, threadId, itemId, n) => {
        log("agentEmail.file", orgId, agentId, threadId, itemId, n);
        lineOf(agentId, threadId);
        if (fake.refuse) throw fake.refuse;
        return new TextEncoder().encode(`file ${n}`);
      },
      release: async (orgId, agentId, threadId, itemId) => {
        log("agentEmail.release", orgId, agentId, threadId, itemId);
        const { row, item, text } = heldOf(agentId, threadId, itemId);
        if (fake.refuse) throw fake.refuse;
        if (item.state === "held")
          Object.assign(item, { state: "received", reason: null, text, releasable: undefined });
        if (row?.state === "held") Object.assign(row, { state: null, reason: null, snippet: text });
        return fake.client.thread(orgId, agentId, threadId);
      },
      settings: async (orgId, agentId) => {
        log("agentEmail.settings", orgId, agentId);
        return clone({ ...settingsOf(agentId), ...health(), notice: fake.notice });
      },
      update: async (orgId, agentId, input) => {
        log("agentEmail.update", orgId, agentId, input);
        const s = settingsOf(agentId);
        const wrong = input.writerRules?.find((entry) => !RULE.test(entry.trim()));
        if (wrong !== undefined)
          throw new ApiError(422, "agent_mail.rule", `Not an address or @domain: ${wrong}`, { entry: wrong });
        if (input.enabled !== undefined) turn(s, input.enabled);
        if (input.writers) s.writers = input.writers;
        if (input.writerRules) s.writerRules = input.writerRules.map((entry) => entry.trim().toLowerCase());
        return clone({ ...s, ...health(), notice: fake.notice });
      },
      workspace: async (orgId) => {
        log("agentEmail.workspace", orgId);
        return clone(workspace());
      },
      updateWorkspace: async (orgId, input) => {
        log("agentEmail.updateWorkspace", orgId, input);
        const now = org();
        if (input.newAgents !== undefined) now.newAgents = input.newAgents;
        if (input.enabled !== undefined)
          for (const [agentId, s] of fake.settings)
            if (input.agentIds === "all" || input.agentIds?.includes(agentId)) turn(s, input.enabled);
        return clone(workspace());
      },
    },
  };
  return fake;
}
