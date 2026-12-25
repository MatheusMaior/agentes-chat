import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { Message, Routine } from "../src/index";
import { daysBetween, nextLabel, upcomingAt } from "../src/lib/format";
import {
  canChangeHookTrust,
  connectionReader,
  hookAccessKey,
  hookCurl,
  isRefusedHookCall,
  isRoutineCall,
  mailboxReader,
  platformZoneName,
  routineAddsOf,
  routineHookUrl,
  routineReplyOf,
  routineTriggerOptions,
  routineZoneNote,
  timezoneName,
  triggerChoices,
  zoneDisplayName,
  zoneOf,
} from "../src/lib/routines";
import { buildTimeline } from "../src/lib/timeline";

const walter = { type: "person" as const, id: "walter" };
const msg = (id: string, minute: number, meta?: Record<string, unknown>): Message => ({
  id,
  channelId: "c",
  threadId: null,
  author: walter,
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: new Date(Date.UTC(2026, 9, 14, 10, minute)).toISOString(),
  ...(meta ? { meta } : {}),
});

test("both routine forms explain each available trigger and only offer its connected mail sources", () => {
  const t = ((key: string) => key) as TFunction;
  const options = (mail: boolean, connector: boolean) => routineTriggerOptions(t, mail, connector).map((o) => o.value);
  expect(options(false, false)).toEqual(["schedule", "event", "webhook"]);
  expect(options(true, false)).toEqual(["schedule", "event", "email", "webhook"]);
  expect(options(false, true)).toEqual(["schedule", "event", "connector", "webhook"]);
  expect(options(true, true)).toEqual(["schedule", "event", "email", "connector", "webhook"]);
  for (const option of routineTriggerOptions(t, true, true)) {
    expect(option.description).toBe(`routines.form.example.${option.value}`);
  }
});

describe("routine messages", () => {
  test("what a routine added to its post of the day, trusted only while each place still starts a report", () => {
    const body = "Bom dia: 3 pedidos.\n\nMeio-dia: 5 pedidos.\n\nTarde: 9 pedidos.";
    const [noon, afternoon] = [body.indexOf("Meio-dia"), body.indexOf("Tarde")];
    const adds = [
      { at: "2026-10-14T12:00:00.000Z", from: noon },
      { at: "2026-10-14T17:00:00.000Z", from: afternoon },
    ];
    expect(routineAddsOf({ routineAdds: adds }, body)).toEqual(adds);
    // Said once, or by a server that doesn't say.
    expect(routineAddsOf({}, body)).toEqual([]);
    expect(routineAddsOf(undefined, body)).toEqual([]);
    // Its words changed since: a place that no longer follows a blank line, out of order, past the end.
    expect(routineAddsOf({ routineAdds: [{ ...adds[0], from: noon + 1 }] }, body)).toEqual([]);
    expect(routineAddsOf({ routineAdds: [adds[1], adds[0]] }, body)).toEqual([]);
    expect(routineAddsOf({ routineAdds: [{ ...adds[0], from: body.length }] }, body)).toEqual([]);
    // Not the shape the server writes.
    expect(routineAddsOf({ routineAdds: [null] }, body)).toEqual([]);
    expect(routineAddsOf({ routineAdds: [{ from: noon }] }, body)).toEqual([]);
    expect(routineAddsOf({ routineAdds: "x" }, body)).toEqual([]);
  });

  test("the agent's message tagged with the routine it answers; a call written as its creator never shows", () => {
    const routine = { routine: { id: "r1", name: "Relatório semanal", runId: "rr1", noticeId: "n1" } };
    const answer = { ...msg("answer", 3, routine), author: { type: "agent" as const, id: "atlas" } };
    expect(routineReplyOf(answer)).toEqual({ id: "r1", name: "Relatório semanal", runId: "rr1", noticeId: "n1" });
    // Only an agent's message answers a routine; a reminder is the agent's own message.
    expect(routineReplyOf(msg("typed", 1, routine))).toBeNull();
    expect(routineReplyOf({ ...answer, meta: { ...routine, reminder: true } })).toBeNull();
    expect(routineReplyOf({ ...answer, meta: { routineId: "r1" } })).toBeNull();
    expect(routineReplyOf({ ...answer, meta: { routine: { id: "r1", name: "x" } } })).toEqual({
      id: "r1",
      name: "x",
      runId: null,
      noticeId: null,
    });
    expect(isRoutineCall(msg("by-routine", 2, routine))).toBe(true);
    expect(isRoutineCall(answer)).toBe(false);
    const inThread = { ...msg("in-thread", 4, routine), threadId: "root" };
    const rows = buildTimeline([msg("typed", 1), msg("by-routine", 2, routine), answer, inThread], [], []);
    const shown = rows.flatMap((r) => (r.kind === "message" ? [r.message.id] : []));
    expect(shown).toEqual(["typed", "answer"]);
  });
});

describe("time zones", () => {
  test("a zone said in words: ours, else the platform's in the person's language, not its IANA id", () => {
    expect(timezoneName("America/Sao_Paulo", "pt-BR")).toBe("horário de Brasília");
    expect(timezoneName("America/Sao_Paulo", "en")).toBe("Brasília time");
    expect(timezoneName("Etc/UTC", "pt-BR")).toBe("UTC");
    expect(timezoneName("Asia/Kathmandu", "pt-BR")).toBe("Horário do Nepal");
    expect(timezoneName("Asia/Kathmandu", "en")).toBe("Nepal Time");
    // Languages without names of our own get the platform's; no language means English.
    expect(timezoneName("Asia/Tokyo", "fr")).toBe(platformZoneName("Asia/Tokyo", "fr") ?? "");
    expect(timezoneName("Asia/Tokyo", "fr")).not.toContain("Asia/");
    expect(timezoneName("America/Sao_Paulo")).toBe("Brasília time");
    expect(zoneDisplayName("America/Sao_Paulo")).toBe("Brasília time");
    // Only a zone the platform doesn't know keeps what it was given.
    expect(timezoneName("Not/A_Zone", "en")).toBe("Not/A_Zone");
  });

  test("a routine's words name its zone when it isn't the device's, where its next runs are drawn", () => {
    // The profile and the routine in São Paulo, the device in UTC: "at 09:00" beside "Next: 12:00 PM" says whose 09:00.
    expect(routineZoneNote("America/Sao_Paulo", "en", "UTC")).toBe(" (Brasília\u00a0time)");
    expect(routineZoneNote("America/Sao_Paulo", "pt-BR", "America/Sao_Paulo")).toBe("");
    // An event has no zone.
    expect(routineZoneNote("", "en", "UTC")).toBe("");
  });

  test("an English reader never gets the Portuguese name", () => {
    expect(timezoneName("Asia/Singapore", "pt-BR")).toBe("Singapura");
    expect(timezoneName("Asia/Singapore", "en")).toBe("Singapore");
    expect(zoneDisplayName("Asia/Singapore", "en")).toBe("Singapore");
    expect(zoneDisplayName("Europe/Lisbon", "pt-BR")).toBe("Lisboa");
  });

  test("the platform's name is never a city's bare offset, which an engine without zone names gives", () => {
    expect(platformZoneName("Asia/Kathmandu", "en")).toBe("Nepal Time");
    const proto = Intl.DateTimeFormat.prototype;
    const real = Object.getOwnPropertyDescriptor(proto, "format");
    Object.defineProperty(proto, "format", {
      configurable: true,
      get(this: Intl.DateTimeFormat) {
        const named = this.resolvedOptions().timeZoneName;
        return () => (named ? "10/12/2026, GMT-03:00" : "10/12/2026");
      },
    });
    try {
      expect(platformZoneName("America/Sao_Paulo", "pt-BR")).toBeUndefined();
      // A zone that is only an offset keeps it: its id's sign reads the other way round.
      expect(platformZoneName("Etc/GMT+3", "pt-BR")).toBe("GMT-03:00");
    } finally {
      if (real) Object.defineProperty(proto, "format", real);
    }
  });

  test("a zone's name of several words stays whole where the engine cuts its parts at each space", () => {
    const whole = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", timeZoneName: "longGeneric" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName")?.value;
    expect(whole).toContain(" ");
    const real = Intl.DateTimeFormat.prototype.formatToParts;
    // As Hermes does on iOS: each word a part of its own, the words after the first typed by the pattern's next letters.
    Intl.DateTimeFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, at?: Date | number) {
      return real.call(this, at).flatMap((p) => {
        if (p.type !== "timeZoneName") return [p];
        return p.value
          .split(" ")
          .flatMap((word, i) => [
            ...(i ? [{ type: "literal" as const, value: " " }] : []),
            { type: i ? ("day" as const) : p.type, value: word },
          ]);
      });
    };
    try {
      expect(platformZoneName("America/Sao_Paulo", "pt-BR")).toBe(whole);
    } finally {
      Intl.DateTimeFormat.prototype.formatToParts = real;
    }
  });

  test("a routine's next runs read in the routine's zone, whatever the device's, so they match its schedule", () => {
    const routine = (type: "schedule" | "once" | "event", timezone?: string) =>
      ({ trigger: type === "event" ? { type, event: "issue_opened" } : { type, timezone } }) as unknown as Routine;
    expect(zoneOf(routine("schedule", "America/Sao_Paulo"))).toBe("America/Sao_Paulo");
    expect(zoneOf(routine("once"))).toBe("UTC");
    expect(zoneOf(routine("event"))).toBe("");
    const monday9 = "2026-10-19T12:00:00.000Z";
    expect(nextLabel("en-US", monday9, "America/Sao_Paulo")).toMatch(/^Mon, Oct 19\b.*\b9:00\sAM$/);
    expect(nextLabel("en-US", monday9, "Asia/Tokyo")).toMatch(/^Mon, Oct 19\b.*\b9:00\sPM$/);
  });

  test("today and tomorrow are the routine zone's days, not the device's", () => {
    const t = ((key: string, o: { time: string }) => `${key} ${o.time}`) as unknown as TFunction;
    const run = "2026-10-19T12:00:00.000Z";
    // Sunday 23:00 in São Paulo, already Monday 11:00 in Tokyo.
    const now = new Date("2026-10-19T02:00:00.000Z");
    expect(upcomingAt(t, "en-US", run, now, "America/Sao_Paulo")).toMatch(/^format\.tomorrowAt 9:00\sAM$/);
    expect(upcomingAt(t, "en-US", run, now, "Asia/Tokyo")).toMatch(/^format\.todayAt 9:00\sPM$/);
    expect(upcomingAt(t, "en-US", "2026-10-30T12:00:00.000Z", now, "Asia/Tokyo")).toBe("Oct 30");
    expect(daysBetween(run, now, "America/Sao_Paulo")).toBe(-1);
  });
});

describe("a webhook routine's address", () => {
  const url = "https://app.agentes.test/api/hooks/abc";
  test("only a webhook routine's, as the server gave it (null for who doesn't manage it)", () => {
    expect(
      routineHookUrl({
        trigger: { type: "webhook", url, signed: false, methods: ["POST"], groupBy: null, trusted: false },
      }),
    ).toBe(url);
    expect(
      routineHookUrl({
        trigger: { type: "webhook", url: null, signed: true, methods: ["POST"], groupBy: null, trusted: false },
      }),
    ).toBeNull();
    expect(routineHookUrl({ trigger: { type: "event", event: "issue.created" } })).toBeNull();
  });
  test("its page says a trusted address's runs reach the creator's things, any other's nobody's", () => {
    const hook = { type: "webhook" as const, url, signed: false, methods: ["POST" as const], groupBy: null };
    expect(hookAccessKey({ trigger: { ...hook, trusted: true } })).toBe("routines.webhook.trusted");
    expect(hookAccessKey({ trigger: { ...hook, trusted: false } })).toBe("routines.webhook.nobody");
  });
  test("only its creator turns trust on; whoever manages it turns it off", () => {
    const hook = { type: "webhook" as const, url, signed: false, methods: ["POST" as const], groupBy: null };
    const off = { trigger: { ...hook, trusted: false }, createdByUserId: "u-creator" };
    expect(canChangeHookTrust(off, "u-creator")).toBe(true);
    expect(canChangeHookTrust(off, "u-admin")).toBe(false);
    expect(canChangeHookTrust({ ...off, createdByUserId: null }, null)).toBe(false);
    expect(canChangeHookTrust({ ...off, trigger: { ...hook, trusted: true } }, "u-admin")).toBe(true);
  });

  test("the example call: plain, or signed the way a sending service signs its body", () => {
    expect(hookCurl(url, null)).toBe(
      `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"text":"hello"}'`,
    );
    const signed = hookCurl(url, "s3cret").split("\n");
    expect(signed.slice(0, 3)).toEqual([
      "SECRET='s3cret'",
      `BODY='{"text":"hello"}'`,
      `SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')`,
    ]);
    expect(signed).toContain(`  -H "X-Agentes-Signature: sha256=$SIG" \\`);
    expect(signed.at(-1)).toBe('  -d "$BODY"');
  });

  test("the example call uses a method the address answers: POST when it can, else another; GET sends a query", () => {
    expect(hookCurl(url, null, ["GET", "PUT"]).split("\n")[0]).toBe(`curl -X PUT '${url}' \\`);
    expect(hookCurl(url, null, ["GET"])).toBe(`curl '${url}?text=hello'`);
    expect(hookCurl(url, "s3cret", ["GET"]).split("\n")).toEqual([
      "SECRET='s3cret'",
      `SIG=$(printf '%s' 'text=hello' | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')`,
      `curl '${url}?text=hello' \\`,
      `  -H "X-Agentes-Signature: sha256=$SIG"`,
    ]);
  });

  test("a call the address refused never reached the routine; a repeat did, with the first one's run", () => {
    expect((["bad_signature", "too_large", "rate_limited"] as const).every(isRefusedHookCall)).toBe(true);
    expect(isRefusedHookCall("accepted")).toBe(false);
    expect(isRefusedHookCall("duplicate")).toBe(false);
  });
});

describe("what a routine's email trigger offers for its agent", () => {
  const a = { id: "a", address: "vendas@loja.com" };
  const b = { id: "b", address: "ana@loja.com" };
  const reads =
    (...ids: string[]) =>
    (id: string) =>
      ids.includes(id);

  test("only the mailboxes the agent reads; every one until that is known", () => {
    expect(triggerChoices([a, b], reads("b"), "")).toEqual({ options: [b], cantRead: false });
    expect(triggerChoices([a, b], undefined, "")).toEqual({ options: [a, b], cantRead: false });
  });

  test("the one already picked stays, said as one the agent can't read; none read is said too", () => {
    expect(triggerChoices([a, b], reads("b"), "a")).toEqual({ options: [a, b], cantRead: true });
    expect(triggerChoices([a, b], reads(), "")).toEqual({ options: [], cantRead: true });
    expect(triggerChoices([a, b], reads("a", "b"), "a")).toEqual({ options: [a, b], cantRead: false });
  });

  test("a mailbox read from its level, a connection from its read grant", () => {
    const mail = mailboxReader([
      { accountId: "a", level: "none", canDelete: false, policy: {} as never },
      { accountId: "b", level: "read", canDelete: false, policy: {} as never },
    ]);
    expect([mail("a"), mail("b"), mail("c")]).toEqual([false, true, false]);
    const grants = connectionReader([{ connectionId: "c1", scope: "custom:c1:read" }]);
    expect([grants("c1"), grants("c2")]).toEqual([true, false]);
  });
});
