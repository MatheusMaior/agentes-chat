import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type CaptchaSolver, channelTopic, createMemoryPubSub } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { createAgentRuns, insertMessage } from "../src";
import { type CaptchaAttemptRow, cancelCaptchaAttempt } from "../src/browser/captcha";
import {
  type CaptchaJobDeps,
  captchaPhaseOf,
  captchaResultText,
  noteCaptchaSent,
  runCaptchaJob,
  runCaptchaJobOrGiveUp,
} from "../src/browser/captcha-jobs";
import { setManagedCaptchaBlocklist } from "../src/browser/captcha-policy";
import { createFakeJudge } from "../src/judge";
import { addUser } from "./fixtures";

let db: Database;
let close: () => Promise<void>;
let orgId: string;
let agentId: string;
let attemptId: string;
let runId: string;
let personRun: (body: string) => Promise<string>;

/** The widget's form: a newsletter sign-up whose one control subscribes. */
const FORM = {
  fingerprint: "a".repeat(64),
  method: "post",
  action: "https://example.com/subscribe",
  fields: [{ type: "email", label: "Email" }],
  submits: [{ label: "Subscribe to the newsletter", enabled: true }],
  cardFields: false,
};
const SUBMIT_ONCE = "Fill in the newsletter form, solve the CAPTCHA and submit it once.";
/** The decision recorded before the provider was asked: send once through the one control. */
const DECIDED = {
  outcome: "submit_once" as const,
  control: 0,
  formFingerprint: FORM.fingerprint,
  at: "2026-01-01T00:00:00Z",
};
/** Jev's stand-in: sends through the first control unless the person said not to send it yet. */
const jev = (answer?: string) =>
  createFakeJudge((kind, _id, state) =>
    kind !== "captcha_submit"
      ? undefined
      : (answer ??
        (/don't send|review/.test(String((state.instruction as { typed: string }).typed)) ? "held" : "submit_0")),
  );
const CARD_FORM = { ...FORM, fields: [...FORM.fields, { type: "text", label: "Card number" }], cardFields: true };
const TWO_WAYS = {
  ...FORM,
  submits: [
    { label: "Save draft", enabled: true },
    { label: "Publish", enabled: true },
  ],
};

beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  setManagedCaptchaBlocklist([]);
  const [org] = await db.insert(schema.organizations).values({ name: "Example" }).returning();
  if (!org) throw new Error("no workspace");
  const [agent] = await db
    .insert(schema.agents)
    .values({ orgId: org.id, name: "Browser", handle: "browser", model: "test-model" })
    .returning();
  if (!agent) throw new Error("no agent");
  orgId = org.id;
  agentId = agent.id;
  const [machine] = await db.insert(schema.machines).values({ orgId, name: "Test computer" }).returning();
  if (!machine) throw new Error("no machine");
  const person = await addUser(db, "ana");
  const [channel] = await db.insert(schema.channels).values({ orgId, name: "general" }).returning();
  if (!channel) throw new Error("no channel");
  personRun = async (body) => {
    const message = await insertMessage(db, {
      orgId,
      channelId: channel.id,
      author: { type: "person", userId: person.id },
      body,
      meta: {},
    });
    const [row] = await db.select().from(schema.messages).where(eq(schema.messages.id, message.id));
    const [run] = await db.transaction((tx) => createAgentRuns(tx, row as never, [agentId], "mention"));
    if (!run) throw new Error("no run");
    return run.id;
  };
  runId = await personRun(SUBMIT_ONCE);
  const [attempt] = await db
    .insert(schema.captchaAttempts)
    .values({
      orgId,
      agentId,
      origin: "https://example.com",
      pageUrl: "https://example.com/challenge",
      kind: "hcaptcha_standard",
      sitekey: "public-sitekey",
      challengeFingerprint: "fingerprint",
      widgetId: "widget",
      widgetExpiresAt: new Date(Date.now() + 90_000),
      policyVersion: 1,
      machineId: machine.id,
      provider: "ninetile",
      providerAttemptId: "provider-job",
      state: "submit_unknown",
      reconciliationRequired: true,
      reservedNanoUsd: 1_000_000,
      maximumChargeNanoUsd: 1_000_000,
      deadlineAt: new Date(Date.now() + 90_000),
      completedAt: new Date(),
      runId,
      descriptor: { request: { disclosures: ["page_url", "sitekey", "user_agent"] }, form: FORM, decision: DECIDED },
    })
    .returning();
  if (!attempt) throw new Error("no attempt");
  attemptId = attempt.id;
  await db.insert(schema.captchaBudgetMonths).values({
    orgId,
    periodStart: new Date()
      .toISOString()
      .slice(0, 10)
      .replace(/-\d{2}$/, "-01"),
    reservedNanoUsd: 1_000_000,
  });
});
afterEach(async () => {
  setManagedCaptchaBlocklist([]);
  await close();
});

type Browser = {
  apply: Record<string, unknown>;
  detect: Record<string, unknown>;
  calls: string[];
  applied: Record<string, unknown>[];
};
const browser = (apply: Record<string, unknown>, detect: Record<string, unknown> = { status: "none" }): Browser => ({
  apply,
  detect,
  calls: [],
  applied: [],
});

function deps(
  solver: CaptchaSolver,
  reports: string[] = [],
  page: Browser = browser({ status: "applied", submission: "navigated" }, { status: "cleared" }),
  judge: CaptchaJobDeps["judge"] | null = jev(),
): CaptchaJobDeps {
  return {
    db,
    solvers: { ninetile: solver },
    providerOrder: () => ["ninetile"],
    ...(judge ? { judge } : {}),
    hub: {
      call: async (_machineId: string, request: { op: string }) => {
        page.calls.push(request.op);
        if (request.op === "browser.captcha.apply") {
          page.applied.push(request as Record<string, unknown>);
          return page.apply;
        }
        if (request.op === "browser.captcha.detect") return page.detect;
        return { success: true, data: { url: "https://example.com/done" } };
      },
    } as never,
    freshRead: async () => {
      page.calls.push("fresh_read");
      return { url: "https://example.com/done" };
    },
    report: async (_provider, id, outcome) => {
      reports.push(`${id}:${outcome}`);
    },
  };
}

const solved: CaptchaSolver = {
  id: "ninetile",
  capabilities: () => ({ kinds: ["hcaptcha_standard"], disclosures: [], maxChargeNanoUsd: 1_000_000 }),
  submit: async () => {
    throw new Error("must not resubmit");
  },
  poll: async () => ({
    status: "solved",
    providerAttemptId: "provider-job",
    artifact: { token: "P1_ephemeral-test-token", userAgent: "Mozilla/5.0 (FakeProviderSolver; fixture)" },
    chargedNanoUsd: 700_000,
  }),
  cancel: async () => ({ status: "cancelled" }),
};

test("its end tells the run's conversation how it went, and nothing of the provider, token or charge", async () => {
  const pubsub = createMemoryPubSub();
  const [run] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  const heard: unknown[] = [];
  pubsub.subscribe(channelTopic(run?.channelId ?? ""), (e) => heard.push(e));
  await runCaptchaJob({ ...deps(solved), pubsub }, attemptId, orgId);
  expect(heard).toEqual([
    {
      type: "browser.captcha.updated",
      channelId: run?.channelId,
      threadId: null,
      captcha: { attemptId, runId, agentId, phase: "passed" },
    },
  ]);
  expect(JSON.stringify(heard)).not.toMatch(/ninetile|provider-job|P1_|700000|Nano/);
});

test("its form sent, the conversation hears it at once; only for that computer's attempt being applied", async () => {
  const pubsub = createMemoryPubSub();
  const [row] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, attemptId));
  const [run] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  const heard: unknown[] = [];
  pubsub.subscribe(channelTopic(run?.channelId ?? ""), (e) => heard.push(e));
  const machineId = row?.machineId ?? "";
  // Not being applied yet: nothing to say.
  await noteCaptchaSent({ db, pubsub }, { orgId, machineId, attemptId });
  expect(heard).toEqual([]);
  await db
    .update(schema.captchaAttempts)
    .set({ state: "applying", completedAt: null })
    .where(eq(schema.captchaAttempts.id, attemptId));
  // Another computer can't speak for it.
  const [other] = await db.insert(schema.machines).values({ orgId, name: "Other computer" }).returning();
  await noteCaptchaSent({ db, pubsub }, { orgId, machineId: other?.id ?? "", attemptId });
  expect(heard).toEqual([]);
  await noteCaptchaSent({ db, pubsub }, { orgId, machineId, attemptId });
  expect(heard).toEqual([
    {
      type: "browser.captcha.updated",
      channelId: run?.channelId,
      threadId: null,
      captcha: { attemptId, runId, agentId, phase: "solving", sent: true },
    },
  ]);
});

test("a fallback attempt tells the conversation it is solving, under its own id", async () => {
  const pubsub = createMemoryPubSub();
  const [run] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  const heard: unknown[] = [];
  pubsub.subscribe(channelTopic(run?.channelId ?? ""), (e) => heard.push(e));
  const failing: CaptchaSolver = {
    ...solved,
    poll: async () => ({ status: "failed", providerAttemptId: "provider-job", error: "timeout" }),
  };
  await runCaptchaJob(
    {
      ...deps(failing),
      pubsub,
      solvers: { ninetile: failing, backup: { ...solved, id: "backup" } },
      providerOrder: () => ["ninetile", "backup"],
    },
    attemptId,
    orgId,
  );
  const rows = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.orgId, orgId));
  const next = rows.find((r) => r.id !== attemptId);
  if (!next) throw new Error("no fallback");
  expect(heard).toMatchObject([{ captcha: { attemptId: next.id, runId, agentId, phase: "solving" } }]);
});

test("people see solving until an attempt ends, then passed, a person's turn, cancelled, or failed", async () => {
  const [row] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, attemptId));
  if (!row) throw new Error("no attempt");
  const open = { ...row, completedAt: null };
  expect(
    ["policy_checked", "reserved", "submitting", "submitted", "applying", "verifying"].map((state) =>
      captchaPhaseOf({ ...open, state } as CaptchaAttemptRow),
    ),
  ).toEqual(Array(6).fill("solving"));
  const done = { ...row, completedAt: new Date() };
  expect(captchaPhaseOf({ ...done, state: "accepted" })).toBe("passed");
  expect(captchaPhaseOf({ ...done, state: "manual_required" })).toBe("needs_person");
  // A person's Cancel, at each point it can land (`cancelCaptchaAttempt`).
  expect(captchaPhaseOf({ ...done, state: "cancelled", errorClass: "cancelled" })).toBe("cancelled");
  expect(captchaPhaseOf({ ...done, state: "stale", errorClass: "cancelled_before_fresh_verification" })).toBe(
    "cancelled",
  );
  expect(captchaPhaseOf({ ...done, state: "manual_required", errorClass: "decision_cancelled" })).toBe("cancelled");
  for (const state of ["rejected", "score_too_low", "stale", "failed", "expired", "budget_exceeded"] as const)
    expect(captchaPhaseOf({ ...done, state, errorClass: null })).toBe("failed");
});

test("a known unknown submission reconciles by provider id, without another paid submission", async () => {
  let submissions = 0;
  const solver: CaptchaSolver = {
    ...solved,
    submit: async () => {
      submissions++;
      throw new Error("must not resubmit");
    },
  };
  const reports: string[] = [];
  await expect(runCaptchaJob(deps(solver, reports), attemptId, orgId)).resolves.toBeUndefined();
  expect(submissions).toBe(0);
  const [row] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, attemptId));
  expect(row?.state).toBe("accepted");
  expect(row?.actualNanoUsd).toBe(700_000);
  const [month] = await db.select().from(schema.captchaBudgetMonths).where(eq(schema.captchaBudgetMonths.orgId, orgId));
  expect(month?.spentNanoUsd).toBe(700_000);
  expect(month?.reservedNanoUsd).toBe(0);
  expect(reports).toEqual(["provider-job:accepted"]);
});

async function currentAttempt() {
  const [row] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, attemptId));
  return row;
}
describe("application and verification of a solved artifact", () => {
  /** The same site's challenge, in the document the target answered with. */
  const again = {
    kind: "hcaptcha_standard",
    origin: "https://example.com",
    sitekey: "public-sitekey",
    widget: { id: "fresh", fingerprint: "fresh" },
  };
  const cases: {
    name: string;
    page: Browser;
    state: CaptchaAttemptRow["state"];
    errorClass: string | null;
    feedback: string;
    calls: string[];
  }[] = [
    {
      name: "a target that answers with a page without the challenge accepts it",
      page: browser({ status: "applied", submission: "navigated" }, { status: "none" }),
      state: "accepted",
      errorClass: null,
      feedback: "accepted",
      calls: ["browser.captcha.apply", "browser.captcha.detect", "fresh_read"],
    },
    {
      name: "a target that answers with the challenge again rejects it",
      page: browser({ status: "applied", submission: "navigated" }, { status: "detected", descriptor: again }),
      state: "rejected",
      errorClass: "challenge_remains",
      feedback: "rejected",
      calls: ["browser.captcha.apply", "browser.captcha.detect"],
    },
    {
      name: "a page changed in place that still shows the challenge is unclear: the old widget may just be reset",
      page: browser({ status: "applied", submission: "changed" }, { status: "detected", descriptor: again }),
      state: "manual_required",
      errorClass: "verification_unclear",
      feedback: "unknown",
      calls: ["browser.captcha.apply", "browser.captcha.detect"],
    },
    {
      name: "a new document with another site's challenge is unclear, not this target's rejection",
      page: browser(
        { status: "applied", submission: "navigated" },
        { status: "detected", descriptor: { ...again, origin: "https://login.example.net", sitekey: "other-sitekey" } },
      ),
      state: "manual_required",
      errorClass: "verification_unclear",
      feedback: "unknown",
      calls: ["browser.captcha.apply", "browser.captcha.detect"],
    },
    {
      name: "a target that hasn't answered within the wait stays with a person, never read again as rejected",
      page: browser({ status: "applied", submission: "unchanged" }, { status: "detected" }),
      state: "manual_required",
      errorClass: "verification_unclear",
      feedback: "unknown",
      calls: ["browser.captcha.apply"],
    },
    {
      name: "a runner that reports no submission is unclear, not accepted",
      page: browser({ status: "applied" }, { status: "none" }),
      state: "manual_required",
      errorClass: "verification_unclear",
      feedback: "unknown",
      calls: ["browser.captcha.apply"],
    },
    {
      name: "an answer the fresh read can't classify stays with a person",
      page: browser({ status: "applied", submission: "navigated" }, { status: "unsupported", kind: "unknown" }),
      state: "manual_required",
      errorClass: "verification_unclear",
      feedback: "unknown",
      calls: ["browser.captcha.apply", "browser.captcha.detect"],
    },
    {
      name: "a browser that won't take the provider's user agent is the runner's failure, not the target's rejection",
      page: browser({ status: "refused", reason: "user_agent" }),
      state: "manual_required",
      errorClass: "user_agent",
      feedback: "error",
      calls: ["browser.captcha.apply"],
    },
    {
      name: "a runner that refuses the chosen control leaves the artifact unused",
      page: browser({ status: "refused", reason: "form" }),
      state: "manual_required",
      errorClass: "form",
      feedback: "unused",
      calls: ["browser.captcha.apply"],
    },
    {
      name: "a page that changed before application leaves the artifact unused",
      page: browser({ status: "stale", reason: "document" }),
      state: "stale",
      errorClass: "document",
      feedback: "unused",
      calls: ["browser.captcha.apply"],
    },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      let submissions = 0;
      let polls = 0;
      const solver: CaptchaSolver = {
        ...solved,
        submit: async () => {
          submissions++;
          throw new Error("must not submit again");
        },
        poll: async (id) => {
          polls++;
          return solved.poll(id);
        },
      };
      const reports: string[] = [];
      await runCaptchaJob(deps(solver, reports, c.page), attemptId, orgId);
      const row = await currentAttempt();
      expect(row?.state).toBe(c.state);
      expect(row?.errorClass).toBe(c.errorClass);
      expect(reports).toEqual([`provider-job:${c.feedback}`]);
      expect(c.page.calls).toEqual(c.calls);
      expect(submissions).toBe(0);
      expect(polls).toBe(1);
      expect(row?.actualNanoUsd).toBe(700_000);
      const rows = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.orgId, orgId));
      expect(rows).toHaveLength(1);
      const text = JSON.stringify([row, captchaResultText(row as never)]);
      expect(text).not.toContain("P1_ephemeral-test-token");
      expect(text).not.toContain("FakeProviderSolver");

      // Running the finished attempt's job again neither applies, sends nor reports a second time.
      await runCaptchaJob(deps(solver, reports, c.page), attemptId, orgId);
      expect(c.page.calls).toEqual(c.calls);
      expect(reports).toHaveLength(1);
    });
  }

  test("each outcome tells the agent what happened without claiming the target rejected a browser failure", () => {
    const row = (patch: Record<string, unknown>) =>
      captchaResultText({
        origin: "https://example.com",
        providerAttemptId: "provider-job",
        descriptor: {},
        ...patch,
      } as never).content;
    expect(row({ state: "manual_required", errorClass: "user_agent", appliedAt: null })).toContain(
      "The form was not sent.",
    );
    expect(row({ state: "manual_required", errorClass: "form", appliedAt: null })).toContain("chosen control");
    expect(row({ state: "manual_required", errorClass: "verification_unclear", appliedAt: new Date() })).toContain(
      "It was not sent again",
    );
    expect(row({ state: "rejected", errorClass: "challenge_remains" })).toContain("did not accept");
  });
});

test("an operator block cancels an attempt not yet sent, before any provider is paid", async () => {
  await unsubmitted(new Date(Date.now() + 60_000));
  setManagedCaptchaBlocklist(["example.com"]);
  let submissions = 0;
  const solver: CaptchaSolver = {
    ...solved,
    submit: async () => {
      submissions++;
      return solved.poll("provider-job");
    },
  };
  await runCaptchaJob(deps(solver), attemptId, orgId);
  expect(submissions).toBe(0);
  expect((await attempt())?.state).toBe("cancelled");
});

/** The attempt as browser_solve leaves it: nothing decided, reserved or sent to a provider yet. */
async function unsubmitted(deadlineAt: Date, form: unknown = FORM) {
  await db
    .update(schema.captchaAttempts)
    .set({
      descriptor: { request: { disclosures: ["page_url", "sitekey", "user_agent"] }, ...(form ? { form } : {}) },
      state: "policy_checked",
      provider: null,
      providerAttemptId: null,
      reservedNanoUsd: 0,
      reconciliationRequired: false,
      completedAt: null,
      deadlineAt,
    })
    .where(eq(schema.captchaAttempts.id, attemptId));
}

async function attempt() {
  const [row] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, attemptId));
  return row;
}

test("an unsubmitted attempt past its deadline ends stale without reserving or submitting", async () => {
  await unsubmitted(new Date(Date.now() - 1_000));
  let submissions = 0;
  const solver: CaptchaSolver = {
    ...solved,
    submit: async () => {
      submissions++;
      throw new Error("must not submit after the deadline");
    },
  };
  await runCaptchaJob(deps(solver), attemptId, orgId);
  expect(submissions).toBe(0);
  const row = await attempt();
  expect(row?.state).toBe("stale");
  expect(row?.errorClass).toBe("expired_before_submission");
  expect(row?.provider).toBeNull();
  expect(row?.completedAt).not.toBeNull();
});

test("a job that fails for good ends its unsubmitted attempt and hands the failure to the waiting run", async () => {
  await unsubmitted(new Date(Date.now() + 60_000));
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId,
      channelId: crypto.randomUUID(),
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
      trigger: "mention",
      hop: 1,
      status: "waiting_input",
      transcript: { pending: { calls: [{ toolUseId: "call-1", name: "browser_solve", waitId: attemptId }] } },
    })
    .returning();
  if (!run) throw new Error("no run");
  await db.update(schema.captchaAttempts).set({ runId: run.id }).where(eq(schema.captchaAttempts.id, attemptId));
  // No solver for the configured provider: every try throws a retryable error.
  const broken: CaptchaJobDeps = { ...deps(solved), solvers: {} };

  await expect(runCaptchaJobOrGiveUp(broken, attemptId, orgId, { finalAttempt: false })).rejects.toThrow();
  expect((await attempt())?.state).toBe("policy_checked");

  await expect(runCaptchaJobOrGiveUp(broken, attemptId, orgId, { finalAttempt: true })).rejects.toThrow();
  const row = await attempt();
  expect(row?.state).toBe("failed");
  expect(row?.errorClass).toBe("advance_failed");
  expect(row?.completedAt).not.toBeNull();
  const [resumed] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  const call = (resumed?.transcript as { pending?: { calls: { result?: { isError: boolean } }[] } } | undefined)
    ?.pending?.calls[0];
  expect(call?.result?.isError).toBe(true);
  const jobs = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  expect(jobs.filter((j) => JSON.stringify(j.payload).includes(run.id))).toHaveLength(1);
});

describe("the decision to send the challenge's form comes before any provider is paid", () => {
  /** A provider that solves on submit, counting what it was asked. */
  const counting = (id = "ninetile") => {
    const seen = { submissions: 0, polls: 0 };
    const solver: CaptchaSolver = {
      ...solved,
      id,
      submit: async () => {
        seen.submissions++;
        return solved.poll("provider-job");
      },
      poll: async (job) => {
        seen.polls++;
        return solved.poll(job);
      },
    };
    return { solver, seen };
  };
  const secretsOut = async (row: CaptchaAttemptRow | undefined) => {
    const text = JSON.stringify([row, captchaResultText(row as never)]);
    for (const secret of ["P1_ephemeral-test-token", "FakeProviderSolver", SUBMIT_ONCE, "solve the CAPTCHA"]) {
      expect(text).not.toContain(secret);
    }
  };
  const reserved = async () => {
    const [month] = await db
      .select()
      .from(schema.captchaBudgetMonths)
      .where(eq(schema.captchaBudgetMonths.orgId, orgId));
    return { spent: month?.spentNanoUsd ?? 0, reserved: month?.reservedNanoUsd ?? 0 };
  };

  test("the person's 'solve and submit once': decided first, then paid once and sent once", async () => {
    await unsubmitted(new Date(Date.now() + 60_000));
    const events: string[] = [];
    const { solver, seen } = counting();
    const reports: string[] = [];
    const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
    const fake = jev();
    const judge: NonNullable<CaptchaJobDeps["judge"]> = {
      name: "jev",
      ask: async (input) => {
        events.push(`decide:${seen.submissions}`);
        return fake.ask(input);
      },
    };
    await runCaptchaJob(deps(solver, reports, page, judge), attemptId, orgId);
    expect(events).toEqual(["decide:0"]);
    // Jev reads the instruction and the form, never the artifact or the provider's fields.
    const asked = JSON.stringify(fake.calls);
    expect(asked).toContain("Subscribe to the newsletter");
    for (const secret of ["P1_ephemeral-test-token", "FakeProviderSolver", "provider-job", "public-sitekey"]) {
      expect(asked).not.toContain(secret);
    }
    const row = await currentAttempt();
    expect(row?.state).toBe("accepted");
    expect(page.applied).toHaveLength(1);
    expect(page.applied[0]?.submit).toEqual({ formFingerprint: FORM.fingerprint, control: 0 });
    expect(row?.descriptor.decision).toMatchObject({
      outcome: "submit_once",
      control: 0,
      formFingerprint: FORM.fingerprint,
    });
    expect(Object.keys(row?.descriptor.decision ?? {}).sort()).toEqual(["at", "control", "formFingerprint", "outcome"]);
    expect(reports).toEqual(["provider-job:accepted"]);
    expect(seen).toEqual({ submissions: 1, polls: 0 });
    await secretsOut(row);
    // The agent is told the send was the solving step's own, through which control, and what the site did.
    const note = captchaResultText(row as never).content;
    expect(note).toStartWith(
      "The form was sent once by the solving step through the form's submit button; the site answered by opening a new page and a fresh read confirms the page is still on https://example.com",
    );
    expect(note).toContain("don't send the form again");
    expect(note).not.toContain("Subscribe");
  });

  for (const [name, judge] of [
    ["with Jev", jev],
    ["with no Jev", () => null],
  ] as const) {
    test(`nobody said to wait: the form is sent once though the request never said 'submit' (${name})`, async () => {
      await unsubmitted(new Date(Date.now() + 60_000));
      const quiet = await personRun("Fill in my email on the newsletter page and solve the CAPTCHA.");
      await db.update(schema.captchaAttempts).set({ runId: quiet }).where(eq(schema.captchaAttempts.id, attemptId));
      const { solver, seen } = counting();
      const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
      await runCaptchaJob(deps(solver, [], page, judge()), attemptId, orgId);
      expect((await currentAttempt())?.state).toBe("accepted");
      expect(page.applied.map((a) => a.submit)).toEqual([{ formFingerprint: FORM.fingerprint, control: 0 }]);
      expect(seen.submissions).toBe(1);
    });
  }

  test("an outcome after the send says it was sent once; one before it says it was not", () => {
    const note = (patch: Record<string, unknown>) =>
      captchaResultText({
        origin: "https://example.com",
        descriptor: { form: { ...FORM, submits: [...FORM.submits, FORM.submits[0]] }, decision: { control: 1 } },
        ...patch,
      } as never).content;
    expect(note({ state: "stale", errorClass: "fresh_read_origin", appliedAt: new Date() })).toStartWith(
      "The form was sent once by the solving step through submit button 2 of 2 in the form. It was not sent again",
    );
    expect(note({ state: "stale", errorClass: "document", appliedAt: null })).toStartWith("The form was not sent.");
    expect(note({ state: "stale", errorClass: "artifact_lost_on_recovery", appliedAt: null })).toStartWith(
      "The form may have been sent once",
    );
  });

  const never: NonNullable<CaptchaJobDeps["judge"]> = { name: "slow", ask: () => new Promise(() => {}) };
  const manualCases: {
    name: string;
    ask?: string;
    form?: unknown;
    judge: () => CaptchaJobDeps["judge"] | null;
    reason: string;
  }[] = [
    {
      name: "the person said not to send it, they review it first",
      ask: "Fill in the newsletter form and solve the CAPTCHA, but don't send it: I'll review it first.",
      judge: jev,
      reason: "held",
    },
    { name: "a card form with Jev unavailable", form: CARD_FORM, judge: () => null, reason: "unavailable" },
    {
      name: "a card form with Jev's malformed answer",
      form: CARD_FORM,
      judge: () => jev("submit_9"),
      reason: "invalid",
    },
    { name: "a card form with Jev's timeout", form: CARD_FORM, judge: () => never, reason: "timeout" },
    { name: "two controls nobody singled out", form: TWO_WAYS, judge: () => jev("unclear"), reason: "ambiguous" },
  ];
  for (const c of manualCases) {
    test(`${c.name}: no provider is contacted, nothing reserved or paid, a person finishes`, async () => {
      await unsubmitted(new Date(Date.now() + 60_000), c.form ?? FORM);
      if (c.ask) {
        const other = await personRun(c.ask);
        await db.update(schema.captchaAttempts).set({ runId: other }).where(eq(schema.captchaAttempts.id, attemptId));
      }
      const before = await reserved();
      const { solver, seen } = counting();
      const backup = counting("backup");
      const reports: string[] = [];
      const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
      // A second provider is configured: a manual decision must still start no fallback.
      const job = (): CaptchaJobDeps => ({
        ...deps(solver, reports, page, c.judge()),
        solvers: { ninetile: solver, backup: backup.solver },
        providerOrder: () => ["ninetile", "backup"],
        decisionTimeoutMs: 20,
      });
      await runCaptchaJob(job(), attemptId, orgId);
      const row = await currentAttempt();
      expect(row).toMatchObject({
        state: "manual_required",
        errorClass: `decision_${c.reason}`,
        provider: null,
        providerAttemptId: null,
        reservedNanoUsd: 0,
        actualNanoUsd: 0,
      });
      expect(row?.descriptor.decision).toMatchObject({ outcome: "manual_required", reason: c.reason });
      expect(Object.keys(row?.descriptor.decision ?? {}).sort()).toEqual(["at", "outcome", "reason"]);
      expect(page.calls).toEqual([]);
      expect(reports).toEqual([]);
      expect(seen).toEqual({ submissions: 0, polls: 0 });
      expect(backup.seen).toEqual({ submissions: 0, polls: 0 });
      expect(await reserved()).toEqual(before);
      const note = captchaResultText(row as never).content;
      expect(note).toStartWith("The form was not sent. Nothing was solved or paid for");
      const rows = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.orgId, orgId));
      expect(rows).toHaveLength(1);
      await secretsOut(row);

      await runCaptchaJob(job(), attemptId, orgId);
      expect(page.calls).toEqual([]);
      expect(seen).toEqual({ submissions: 0, polls: 0 });
      expect(backup.seen).toEqual({ submissions: 0, polls: 0 });
    });
  }

  test("an attempt without a form summary is never sent to a provider", async () => {
    await unsubmitted(new Date(Date.now() + 60_000), null);
    const { solver, seen } = counting();
    const page = browser({ status: "applied", submission: "navigated" });
    const reports: string[] = [];
    await runCaptchaJob(deps(solver, reports, page), attemptId, orgId);
    expect((await currentAttempt())?.errorClass).toBe("decision_no_form");
    expect(seen).toEqual({ submissions: 0, polls: 0 });
    expect(page.calls).toEqual([]);
    expect(reports).toEqual([]);
  });

  test("a decision that outlives the attempt's deadline is stale, and no provider is paid", async () => {
    await unsubmitted(new Date(Date.now() + 60_000));
    let late = false;
    const slow: NonNullable<CaptchaJobDeps["judge"]> = {
      name: "slow",
      ask: async () => {
        late = true;
        return { decision: { choice: "submit_0", probabilities: { submit_0: 1 } } };
      },
    };
    const { solver, seen } = counting();
    const page = browser({ status: "applied", submission: "navigated" });
    const reports: string[] = [];
    const job = { ...deps(solver, reports, page, slow), now: () => new Date(Date.now() + (late ? 200_000 : 0)) };
    await runCaptchaJob(job, attemptId, orgId);
    const row = await currentAttempt();
    expect(row?.state).toBe("stale");
    expect(row?.errorClass).toBe("expired_during_decision");
    expect(seen).toEqual({ submissions: 0, polls: 0 });
    expect(page.calls).toEqual([]);
    expect(reports).toEqual([]);
  });

  test("a form that changed after the solve ends stale: 'unused' reported, no second paid attempt", async () => {
    const page = browser({ status: "stale", reason: "form" });
    const reports: string[] = [];
    const backup = counting("backup");
    let submissions = 0;
    const solver: CaptchaSolver = {
      ...solved,
      submit: async () => {
        submissions++;
        throw new Error("must not submit again");
      },
    };
    await runCaptchaJob(
      {
        ...deps(solver, reports, page),
        solvers: { ninetile: solver, backup: backup.solver },
        providerOrder: () => ["ninetile", "backup"],
      },
      attemptId,
      orgId,
    );
    const row = await currentAttempt();
    expect(row?.state).toBe("stale");
    expect(row?.errorClass).toBe("form");
    // The decision made before paying was sent with the artifact; the runner found the form changed.
    expect(page.applied).toHaveLength(1);
    expect(page.applied[0]?.submit).toEqual({ formFingerprint: FORM.fingerprint, control: 0 });
    expect(reports).toEqual(["provider-job:unused"]);
    expect(submissions).toBe(0);
    expect(backup.seen).toEqual({ submissions: 0, polls: 0 });
    const rows = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.orgId, orgId));
    expect(rows).toHaveLength(1);
  });

  test("a solved artifact with no decision recorded before it is never sent", async () => {
    await db
      .update(schema.captchaAttempts)
      .set({ descriptor: { request: { disclosures: ["page_url", "sitekey", "user_agent"] }, form: FORM } })
      .where(eq(schema.captchaAttempts.id, attemptId));
    const page = browser({ status: "applied", submission: "navigated" });
    const reports: string[] = [];
    await runCaptchaJob(deps(solved, reports, page, jev()), attemptId, orgId);
    expect((await currentAttempt())?.errorClass).toBe("decision_undecided");
    expect(page.calls).toEqual([]);
    expect(reports).toEqual(["provider-job:unused"]);
  });
});

describe("reCAPTCHA v3: one token, one send, an honest verdict", () => {
  const v3 = async () => {
    await db
      .update(schema.captchaAttempts)
      .set({
        kind: "recaptcha_v3",
        action: "login",
        minScore: 0.9,
        descriptor: {
          request: { disclosures: ["page_url", "sitekey", "user_agent", "action"] },
          form: FORM,
          decision: DECIDED,
        },
      })
      .where(eq(schema.captchaAttempts.id, attemptId));
  };
  const cases: {
    name: string;
    read: { score?: number; actionMatches?: boolean };
    state: string;
    errorClass: string;
    feedback: string;
    says: string[];
  }[] = [
    {
      name: "a score below the minimum",
      read: { score: 0.3, actionMatches: true },
      state: "score_too_low",
      errorClass: "score_too_low",
      feedback: "rejected",
      says: ["the site's score was 0.3, below this site's minimum of 0.9", '"score":0.3', '"action_matched":true'],
    },
    {
      name: "an action that didn't match",
      read: { score: 0.95, actionMatches: false },
      state: "score_too_low",
      errorClass: "score_too_low",
      feedback: "rejected",
      says: ["another action", '"action_matched":false'],
    },
  ];
  for (const c of cases) {
    test(`${c.name}: the agent is told plainly, the provider hears 'rejected', nothing is tried again`, async () => {
      await v3();
      const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
      const reports: string[] = [];
      let submissions = 0;
      const solver: CaptchaSolver = {
        ...solved,
        submit: async () => {
          submissions++;
          throw new Error("must not ask for a second token");
        },
      };
      const backup = { ...solver, id: "backup" };
      const job = (): CaptchaJobDeps => ({
        ...deps(solver, reports, page),
        solvers: { ninetile: solver, backup },
        providerOrder: () => ["ninetile", "backup"],
        freshRead: async () => {
          page.calls.push("fresh_read");
          return { url: "https://example.com/done", ...c.read };
        },
      });
      await runCaptchaJob(job(), attemptId, orgId);
      const row = await currentAttempt();
      expect(row?.state).toBe(c.state as never);
      expect(row?.errorClass).toBe(c.errorClass);
      expect(row?.descriptor.score).toEqual({
        value: c.read.score ?? null,
        minimum: 0.9,
        actionMatched: c.read.actionMatches ?? null,
      });
      expect(page.applied).toHaveLength(1);
      expect(reports).toEqual([`provider-job:${c.feedback}`]);
      const note = captchaResultText(row as never).content;
      for (const words of [
        "The form was sent once by the solving step",
        "The provider returned a token and the form was submitted once with it",
        "No further attempt was made",
        "Tell your person plainly",
        "complete this step themselves",
        '"minimum":0.9',
        '"token_applied":true',
        '"form_submitted":true',
        ...c.says,
      ]) {
        expect(note).toContain(words);
      }
      expect(note).not.toContain("P1_ephemeral-test-token");

      await runCaptchaJob(job(), attemptId, orgId);
      expect(page.applied).toHaveLength(1);
      expect(submissions).toBe(0);
      expect(reports).toHaveLength(1);
      const rows = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.orgId, orgId));
      expect(rows).toHaveLength(1);
    });
  }

  test("a page that gives no score is unknown, not low: the provider hears 'unknown', never 'rejected'", async () => {
    await v3();
    const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
    const reports: string[] = [];
    await runCaptchaJob(
      { ...deps(solved, reports, page), freshRead: async () => ({ url: "https://example.com/done" }) },
      attemptId,
      orgId,
    );
    const row = await currentAttempt();
    expect(row?.state).toBe("manual_required");
    expect(row?.errorClass).toBe("score_unread");
    expect(reports).toEqual(["provider-job:unknown"]);
    expect(row?.descriptor.score).toEqual({ value: null, minimum: 0.9, actionMatched: null });
    const text = captchaResultText(row as never).content;
    expect(text).toContain("The form was sent once with the provider's token");
    expect(text).toContain("whether the site's score met this site's policy is unknown");
    expect(text).toContain("Don't send the form again");
  });

  test("a score at the minimum with the action matched is accepted", async () => {
    await v3();
    const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
    const reports: string[] = [];
    await runCaptchaJob(
      {
        ...deps(solved, reports, page),
        freshRead: async () => ({ url: "https://example.com/done", score: 0.9, actionMatches: true }),
      },
      attemptId,
      orgId,
    );
    const row = await currentAttempt();
    expect(row?.state).toBe("accepted");
    expect(row?.descriptor.score).toEqual({ value: 0.9, minimum: 0.9, actionMatched: true });
    expect(reports).toEqual(["provider-job:accepted"]);
  });
});

describe("a cancellation wins, before and after the solve", () => {
  /** Jev that runs `meanwhile` before it answers `submit_0`, as a cancel landing during the decision would. */
  const deciding = (meanwhile: () => Promise<unknown>): NonNullable<CaptchaJobDeps["judge"]> => ({
    name: "deciding",
    ask: async () => {
      await meanwhile().catch(() => undefined);
      return { decision: { choice: "submit_0", probabilities: { submit_0: 1 } } };
    },
  });
  const cancelDeps = (solver: CaptchaSolver) => ({
    db,
    solvers: { ninetile: solver },
    providerOrder: () => ["ninetile"],
    decide: async () => ({ outcome: "manual_required" as const, reason: "cancelled" as const }),
    apply: async () => ({ status: "refused" as const }),
    verify: async () => ({ status: "rejected" as const }),
  });
  const counted = () => {
    const seen = { submissions: 0 };
    const solver: CaptchaSolver = {
      ...solved,
      submit: async () => {
        seen.submissions++;
        return solved.poll("provider-job");
      },
    };
    return { solver, seen };
  };

  test("a cancel while Jev decides: no provider is asked", async () => {
    await unsubmitted(new Date(Date.now() + 60_000));
    const { solver, seen } = counted();
    const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
    const judge = deciding(() => cancelCaptchaAttempt(cancelDeps(solver), orgId, attemptId));
    await runCaptchaJob(deps(solver, [], page, judge), attemptId, orgId);
    expect((await currentAttempt())?.state).toBe("cancelled");
    expect(seen.submissions).toBe(0);
    expect(page.calls).toEqual([]);
  });

  test("the workspace's switch turned off during the decision: no provider is asked", async () => {
    await unsubmitted(new Date(Date.now() + 60_000));
    const { solver, seen } = counted();
    const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
    const reports: string[] = [];
    const judge = deciding(() => db.insert(schema.captchaPolicies).values({ orgId, enabled: false }));
    await runCaptchaJob(deps(solver, reports, page, judge), attemptId, orgId);
    const row = await currentAttempt();
    expect(row?.errorClass).toBe("decision_cancelled");
    expect(row?.provider).toBeNull();
    expect(seen.submissions).toBe(0);
    expect(reports).toEqual([]);
  });

  test("a provider that can't cancel: a solved artifact is still never sent, the provider hears 'unused'", async () => {
    const solver: CaptchaSolver = { ...solved, cancel: async () => ({ status: "unsupported" }) };
    await db
      .update(schema.captchaAttempts)
      .set({ state: "submitted", completedAt: null, reconciliationRequired: false })
      .where(eq(schema.captchaAttempts.id, attemptId));
    await expect(cancelCaptchaAttempt(cancelDeps(solver), orgId, attemptId)).rejects.toThrow();
    const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
    const reports: string[] = [];
    await runCaptchaJob(deps(solver, reports, page), attemptId, orgId);
    const row = await currentAttempt();
    expect(row?.state).toBe("manual_required");
    expect(row?.errorClass).toBe("decision_cancelled");
    expect(page.applied).toHaveLength(0);
    expect(reports).toEqual(["provider-job:unused"]);
  });

  test("the workspace's switch turned off after the solve: never sent, the provider hears 'unused'", async () => {
    await db.insert(schema.captchaPolicies).values({ orgId, enabled: false });
    const page = browser({ status: "applied", submission: "navigated" }, { status: "none" });
    const reports: string[] = [];
    await runCaptchaJob(deps(solved, reports, page), attemptId, orgId);
    expect((await currentAttempt())?.errorClass).toBe("decision_cancelled");
    expect(page.applied).toHaveLength(0);
    expect(reports).toEqual(["provider-job:unused"]);
  });
});
