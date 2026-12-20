import { describe, expect, test } from "bun:test";
import {
  checkCondition,
  createFakeJudge,
  diffObservations,
  findInPage,
  type JudgeRequest,
  observeSnapshot,
  runPlan,
  type ScreenSurface,
} from "../src";

/**
 * Screen judgments send what matters on a long page, not all of it, and none at all when the words a step names are
 * already on the screen. A fake judge that reads the request the way a model would (it answers from the text it was
 * sent) shows the decisions stay the same.
 */

const ids = { orgId: "o", agentId: "a", runId: "r" };

/** A long order history: a header, 600 rows of past orders, then the checkout panel at the bottom. */
function ordersPage(extra: { status?: string; total?: string } = {}) {
  const rows = Array.from(
    { length: 600 },
    (_, i) =>
      `    - row "Order #${10_000 + i} · ${(i % 28) + 1} Mar · ${(i * 7.3 + 12).toFixed(2)} USD · Delivered"\n      - link "View order ${10_000 + i}" [ref=e${100 + i}]`,
  );
  return [
    "- banner",
    '  - link "Northwind Supply" [ref=e1]',
    '  - button "Account: sam@example.com" [ref=e2]',
    "- main",
    '  - heading "Your orders" [level=1, ref=e3]',
    '  - table "Past orders"',
    ...rows,
    '  - region "Checkout"',
    '    - heading "Checkout" [level=2, ref=e900]',
    `    - paragraph: Cart total ${extra.total ?? "84.20 USD"}`,
    '    - button "Place order" [ref=e901]',
    ...(extra.status ? [`    - status: ${extra.status}`] : []),
  ].join("\n");
}

const look = (text: string, url = "https://shop.example.com/orders") => observeSnapshot({ text, url });

/** What a check sent the judge as the page's text. */
const sentText = (r: JudgeRequest) => (r.state.screen as { text: string }).text;

/** A judge that answers a check from the text it was sent: true when it reads `evidence`. */
const readingJudge = (evidence: string) =>
  createFakeJudge((kind, _id, state) =>
    kind === "screen_check" ? (JSON.stringify(state.screen).includes(evidence) ? 0.95 : 0.05) : undefined,
  );

const size = (r: JudgeRequest) => JSON.stringify(r.state).length + JSON.stringify(r.questions).length;

describe("screen checks on a long page", () => {
  const before = look(ordersPage());
  const after = look(ordersPage({ status: "Order #10600 placed. A receipt is on its way." }));

  test("a change far down the page is what the judge reads, and the page is cut to about 16k characters", async () => {
    expect(after.lines.join("\n").length).toBeGreaterThan(60_000);
    const judge = readingJudge("Order #10600 placed");
    const r = await checkCondition({
      judge,
      ...ids,
      condition: "the order was placed",
      observation: after,
      changes: diffObservations(before, after),
      focus: "Place order",
    });
    expect(r.met).toBe(true);
    const text = sentText(judge.calls[0] as JudgeRequest);
    expect(text.length).toBeLessThanOrEqual(16_000);
    expect(text).toContain("- status: Order #10600 placed.");
    // The target the step acted on and the top of the page are there too.
    expect(text).toContain('- button "Place order" [ref=e901]');
    expect(text).toContain('- button "Account: sam@example.com" [ref=e2]');
    expect((judge.calls[0] as JudgeRequest).state.screen).toMatchObject({ left_out: expect.stringContaining("of") });
  });

  test("a page that didn't change: the lines with the condition's words, even far from the top", async () => {
    const judge = readingJudge("Cart total 84.20 USD");
    const r = await checkCondition({
      judge,
      ...ids,
      condition: "the cart total is 84.20",
      observation: before,
      changes: diffObservations(before, before),
    });
    expect(r.met).toBe(true);
    expect(sentText(judge.calls[0] as JudgeRequest)).toContain("- paragraph: Cart total 84.20 USD");
  });

  test("the same no as before: what the page doesn't show, the judge doesn't read", async () => {
    const judge = readingJudge("declined");
    const r = await checkCondition({
      judge,
      ...ids,
      condition: "an error says the card was declined",
      observation: after,
      changes: diffObservations(before, after),
    });
    expect(r.met).toBe(false);
  });

  test("a new page that is long: its top, its headings and the lines with the condition's words", async () => {
    const judge = readingJudge("Checkout");
    const page = look(ordersPage(), "https://shop.example.com/checkout");
    await checkCondition({
      judge,
      ...ids,
      condition: "the checkout panel shows the total",
      observation: page,
      changes: diffObservations(before, page),
    });
    const text = sentText(judge.calls[0] as JudgeRequest);
    expect(text).toContain('- heading "Your orders" [level=1, ref=e3]');
    expect(text).toContain('- heading "Checkout" [level=2, ref=e900]');
    expect(text).toContain("- paragraph: Cart total 84.20 USD");
    expect(text.length).toBeLessThanOrEqual(16_000);
  });

  test("a short page goes whole, exactly as before", async () => {
    const short = look(
      '- heading "Sign in" [level=1, ref=e1]\n- textbox "Email" [ref=e2]\n- button "Continue" [ref=e3]',
    );
    const judge = readingJudge("Sign in");
    await checkCondition({ judge, ...ids, condition: "the sign-in form is shown", observation: short });
    expect(sentText(judge.calls[0] as JudgeRequest)).toBe(short.lines.join("\n"));
    expect((judge.calls[0] as JudgeRequest).state.screen).not.toHaveProperty("left_out");
  });

  test("with a screenshot, the page's text is what it always was", async () => {
    const judge = readingJudge("placed");
    await checkCondition({
      judge,
      ...ids,
      condition: "the order was placed",
      observation: after,
      image: { data: "AAAA", width: 10, height: 10, viewport: { width: 10, height: 10 } },
    });
    const text = sentText(judge.calls[0] as JudgeRequest);
    expect(text.length).toBeGreaterThan(55_000);
    expect(after.lines.join("\n").startsWith(text)).toBe(true);
  });
});

describe("long pages in other scripts and with long lines", () => {
  test("a condition in a script without spaces finds its line far down the page", async () => {
    const rows = Array.from(
      { length: 600 },
      (_, i) =>
        `    - row "订单 #${10_000 + i} · 3月${(i % 28) + 1}日 · 已送达"\n      - link "查看订单 ${10_000 + i}" [ref=e${100 + i}]`,
    );
    const page = look(
      ['- heading "我的订单" [level=1, ref=e1]', ...rows, "    - paragraph: 您的退款已处理完毕"].join("\n"),
    );
    expect(page.lines.join("\n").length).toBeGreaterThan(16_000);
    const judge = readingJudge("退款已处理");
    const r = await checkCondition({ judge, ...ids, condition: "页面显示退款已处理", observation: page });
    expect(r.met).toBe(true);
    expect(sentText(judge.calls[0] as JudgeRequest).length).toBeLessThanOrEqual(16_000);
  });

  test("a very long line: the piece with the words goes, not only the line's start", async () => {
    const items = Array.from({ length: 900 }, (_, i) => `{"id":${i},"state":"open"}`);
    items.splice(700, 0, '{"id":"r1","state":"refund issued"}');
    const page = look(`- heading "Export" [level=1, ref=e1]\n- text: [${items.join(",")}]`);
    expect(page.lines[1]?.length).toBeGreaterThan(20_000);
    const judge = readingJudge("refund issued");
    const r = await checkCondition({ judge, ...ids, condition: "the export lists a refund", observation: page });
    expect(r.met).toBe(true);
    const text = sentText(judge.calls[0] as JudgeRequest);
    expect(text.length).toBeLessThanOrEqual(16_000);
    expect(text.startsWith('- heading "Export" [level=1, ref=e1]\n- text: [{"id":0')).toBe(true);
    // The line's middle and end are left out around the piece that has the refund, each marked.
    expect(text.slice(0, -1)).toContain("…");
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("words already on the screen need no judge", () => {
  const page = look(ordersPage({ status: "Order #10600 placed. A receipt is on its way." }));

  test("a condition that names words: true when every one shows, whole words in a line", async () => {
    for (const condition of [
      '"Order #10600 placed"',
      'shows "receipt is on its way"',
      'The page shows "Cart total" and "Place order".',
      "“Your orders” is visible",
    ]) {
      const judge = createFakeJudge(() => 0);
      expect(await checkCondition({ judge, ...ids, condition, observation: page })).toEqual({ met: true, p: 1 });
      expect(judge.calls).toHaveLength(0);
    }
  });

  test("anything else still goes to the judge", async () => {
    for (const condition of [
      '"Order #10601 placed"',
      'shows "Your order"',
      'shows "Cart total" and "Refund issued"',
      'the order total isn\'t "84.20 USD"',
      'no "Place order" button',
      "the order was placed",
    ]) {
      const judge = createFakeJudge((kind) => (kind === "screen_check" ? 0.05 : undefined));
      expect((await checkCondition({ judge, ...ids, condition, observation: page })).met).toBe(false);
      expect(judge.calls).toHaveLength(1);
    }
  });

  test("words the page says aren't so, or writes otherwise, still go to the judge", async () => {
    const mug = look(
      '- heading "Blue mug" [level=1, ref=e1]\n- status: Not in stock\n- alert: Changes couldn\'t be saved\n- text: Price 5.00 EUR',
    );
    for (const condition of ['"in stock"', '"saved"', '"$5.00"', '"Price 5.00 USD"']) {
      const judge = createFakeJudge((kind) => (kind === "screen_check" ? 0.05 : undefined));
      expect((await checkCondition({ judge, ...ids, condition, observation: mug })).met).toBe(false);
      expect(judge.calls).toHaveLength(1);
    }
    const judge = createFakeJudge(() => 0);
    expect(await checkCondition({ judge, ...ids, condition: '"Price 5.00 EUR"', observation: mug })).toEqual({
      met: true,
      p: 1,
    });
  });

  test("long runs of spaces in a condition or a question take no time to read", async () => {
    const saved = look("- status: Saved");
    const spaces = " ".repeat(100_000);
    for (const text of [
      `"Saved"${spaces}x`,
      `page${spaces}x`,
      `"Saved"${spaces}and${spaces}x`,
      `"Saved" is${spaces}x`,
      `"Saved"${"  ".repeat(50_000)}.x`,
    ]) {
      const judge = createFakeJudge(() => 0.05);
      const started = performance.now();
      await checkCondition({ judge, ...ids, condition: text, observation: saved });
      await findInPage({ judge, ...ids, question: text, observation: saved });
      expect(performance.now() - started).toBeLessThan(200);
    }
  });

  test("a wait until words show ends on the first look that shows them, with no judgment", async () => {
    let n = 0;
    const surface: ScreenSurface = {
      observe: async () => look(ordersPage(n++ > 0 ? { status: "Export ready" } : {})),
      perform: async () => ({ ok: true, observation: null }),
    };
    const judge = createFakeJudge((kind) => (kind === "screen_check" ? 0.05 : undefined));
    const report = await runPlan({ judge, ...ids, scope: "s", surface, now: fakeClock() }, [
      { do: "wait", until: '"Export ready"', seconds: 30 },
    ]);
    expect(report.steps[0]?.status).toBe("done");
    expect(judge.calls).toHaveLength(1);
  });

  test("a find that names words returns their lines with context, with no judgment", async () => {
    const judge = createFakeJudge(() => 0);
    const found = await findInPage({ judge, ...ids, question: '"Cart total"', observation: page });
    expect(judge.calls).toHaveLength(0);
    expect(found.answered).toBe("yes");
    expect(found.text).toContain("- paragraph: Cart total 84.20 USD");
    expect(found.text).toContain('- button "Place order" [ref=e901]');
  });
});

describe("finding in a page sends each line once", () => {
  test("options are line ids; the same line is found far down the page", async () => {
    const page = look(ordersPage());
    const judge = createFakeJudge((kind, id, state) => {
      if (kind !== "screen_find") return undefined;
      const text = (state.page as { lines: string }).lines;
      const hit = /^(L\d+): - paragraph: Cart total/m.exec(text)?.[1];
      if (id === "answers") return hit ? 0.95 : 0.02;
      return hit ? { choice: hit, probabilities: { [hit]: 0.9 } } : "none";
    });
    const found = await findInPage({ judge, ...ids, question: "the cart total", observation: page });
    expect(found.answered).toBe("yes");
    expect(found.text).toContain("- paragraph: Cart total 84.20 USD");
    for (const c of judge.calls) {
      const criteria = (c.questions.where as { criteria: Record<string, string> }).criteria;
      for (const [key, value] of Object.entries(criteria)) {
        if (key !== "none") expect(value).toBe(`line ${key}`);
      }
      expect(size(c)).toBeLessThan(45_000);
    }
  });
});

describe("a long page in more windows than are asked", () => {
  /** 2,000 lines: 10 windows of 200. Seven hold some of the question's words, window 1 the fewest. */
  const lines = Array.from({ length: 2000 }, (_, i) => `- paragraph: row ${i + 1} of the archive`);
  const plant = (window: number, words: string) => {
    lines[window * 200 + 17] = `- paragraph: ${words}`;
  };
  plant(1, "invoice");
  plant(2, "invoice refund");
  plant(4, "invoice refund amount");
  plant(5, "invoice refund amount customer");
  plant(7, "invoice refund amount customer march");
  plant(8, "invoice refund amount customer march approved");
  plant(9, "invoice refund amount customer");
  const page = look(lines.join("\n"));

  test("at most 6 windows go, the ones with the most of the question's words, and the answer says how much was searched", async () => {
    const judge = createFakeJudge((kind, id) =>
      kind !== "screen_find" ? undefined : id === "answers" ? 0.02 : "none",
    );
    const found = await findInPage({
      judge,
      ...ids,
      question: "the approved March refund amount on the customer invoice",
      observation: page,
    });
    expect(judge.calls).toHaveLength(6);
    const first = judge.calls.map((c) => {
      const criteria = (c.questions.where as { criteria: Record<string, string> }).criteria;
      return Object.keys(criteria)[0];
    });
    // Windows 2, 4, 5, 7, 8 and 9: window 1 (one word) and those with none stay out.
    expect(first.sort((a, b) => Number(a?.slice(1)) - Number(b?.slice(1)))).toEqual([
      "L401",
      "L801",
      "L1001",
      "L1401",
      "L1601",
      "L1801",
    ]);
    expect(found).toMatchObject({ answered: "no", searched: { lines: 1200, of: 2000 } });
  });
});

describe("which windows of a long page are asked", () => {
  /** 2,000 lines in 10 windows; the last one holds the answer. */
  const pageWith = (row: (i: number) => string, filler: string, answer: string) => {
    const lines = Array.from({ length: 2000 }, (_, i) => `- paragraph: ${row(i)}`);
    for (let w = 0; w < 9; w++) lines[w * 200 + 50] = `- paragraph: ${filler}`;
    lines[1900] = `- paragraph: ${answer}`;
    return look(lines.join("\n"));
  };
  const findingJudge = (answer: string) =>
    createFakeJudge((kind, id, state) => {
      if (kind !== "screen_find") return undefined;
      const hit = new RegExp(`^(L\\d+): - paragraph: ${answer}`, "m").exec(
        (state.page as { lines: string }).lines,
      )?.[1];
      if (id === "answers") return hit ? 0.95 : 0.02;
      return hit ? { choice: hit, probabilities: { [hit]: 0.9 } } : "none";
    });

  test("words on every window count for little: the one window with the rare words is asked", async () => {
    const answer = "Order total 84.20 USD";
    const page = pageWith((i) => `row ${i + 1} of the archive`, "what is this for? the guide says", answer);
    const judge = findingJudge(answer);
    const found = await findInPage({ judge, ...ids, question: "what is the total for this order", observation: page });
    // It answers there: the other five are never asked.
    expect(judge.calls).toHaveLength(1);
    expect(found).toMatchObject({ answered: "yes", searched: { lines: 200, of: 2000 } });
    expect(found.text).toContain(answer);
  });

  test("the window with the most words doesn't answer: the rest are asked, and their answer comes back", async () => {
    const answer = "Amount due 84.20 USD";
    // 5 windows: the first has the question's words, the last the answer.
    const lines = Array.from({ length: 1000 }, (_, i) => `- paragraph: row ${i + 1} of the archive`);
    lines[50] = "- paragraph: the order total is shown at checkout";
    lines[950] = `- paragraph: ${answer}`;
    const judge = findingJudge(answer);
    const found = await findInPage({ judge, ...ids, question: "the order total", observation: look(lines.join("\n")) });
    expect(judge.calls).toHaveLength(5);
    expect(found.answered).toBe("yes");
    expect(found.text).toContain(answer);
  });

  test("no window has the question's words: every window goes at once", async () => {
    const answer = "Amount due 84.20 USD";
    // The answer is in the first window: asked first and alone, it would have been the only request.
    const lines = Array.from({ length: 600 }, (_, i) => `- paragraph: row ${i + 1} of the archive`);
    lines[50] = `- paragraph: ${answer}`;
    const judge = findingJudge(answer);
    const found = await findInPage({
      judge,
      ...ids,
      question: "quanto devo pagar?",
      observation: look(lines.join("\n")),
    });
    expect(judge.calls).toHaveLength(3);
    expect(found.answered).toBe("yes");
    expect(found.text).toContain(answer);
  });

  test("a question in another script finds its window too", async () => {
    const answer = "Итого к оплате 84,20 ₽";
    const page = pageWith((i) => `строка ${i + 1} архива`, "раздел справки", answer);
    const found = await findInPage({
      judge: findingJudge(answer),
      ...ids,
      question: "итого к оплате",
      observation: page,
    });
    expect(found.answered).toBe("yes");
    expect(found.text).toContain(answer);
  });
});

describe("a wait on a long page", () => {
  test("what changed since the wait began reaches the judge, far from the condition's words", async () => {
    const ready = ordersPage().replace(
      '    - button "Place order"',
      '    - paragraph: Your file is ready to download\n    - button "Place order"',
    );
    let n = 0;
    const surface: ScreenSurface = {
      observe: async () => look(n++ > 0 ? ready : ordersPage()),
      perform: async () => ({ ok: true, observation: null }),
    };
    const judge = readingJudge("ready to download");
    const report = await runPlan({ judge, ...ids, scope: "s", surface, now: fakeClock() }, [
      { do: "wait", until: "the export finished", seconds: 30 },
    ]);
    expect(report.steps[0]?.status).toBe("done");
    expect(judge.calls).toHaveLength(2);
  });

  /** The orders page with `n` lines of a log filling in under it, and the export's status line once it's done. */
  const logPage = (n: number, done: boolean) =>
    [
      ordersPage(),
      ...Array.from(
        { length: n },
        (_, i) => `    - listitem: Sync log ${1000 + i}: shard ${i % 40} copied to cold storage`,
      ),
      ...(done ? ["    - status: Export finished, 4,812 rows"] : []),
    ].join("\n");

  test("on a busy page each look sends what changed since the judge's last one, so the answer isn't crowded out", async () => {
    let n = 0;
    const surface: ScreenSurface = {
      observe: async () => {
        const k = n++;
        return look(logPage(k * 120, k >= 5));
      },
      perform: async () => ({ ok: true, observation: null }),
    };
    const judge = readingJudge("Export finished");
    const report = await runPlan({ judge, ...ids, scope: "s", surface, now: fakeClock() }, [
      { do: "wait", until: "the export finished", seconds: 30 },
    ]);
    expect(report.steps[0]?.status).toBe("done");
    const last = (judge.calls.at(-1) as JudgeRequest).state.screen as { what_just_changed?: string };
    expect(last.what_just_changed).not.toContain("Sync log 1000:");
  });

  test("many lines added leave room for the lines with the condition's words", async () => {
    const before = look(ordersPage());
    const after = look(logPage(400, true));
    const judge = readingJudge("Export finished");
    const r = await checkCondition({
      judge,
      ...ids,
      condition: "the export finished",
      observation: after,
      changes: diffObservations(before, after),
    });
    expect(sentText(judge.calls[0] as JudgeRequest)).toContain("status: Export finished");
    expect(r.met).toBe(true);
  });

  test("an added line past the halfway point still reaches the judge when the words match only one line", async () => {
    const header = ["- main", ...Array.from({ length: 39 }, (_, i) => `  - link "Section ${i}" [ref=e${i}]`)];
    const rows = Array.from({ length: 280 }, (_, i) =>
      i === 220
        ? `    - listitem: Row ${1000 + i} failed: duplicate email address`
        : `    - listitem: Row ${1000 + i} copied to customers, 12 fields`,
    );
    const before = look(header.join("\n"));
    const after = look([...header, ...rows, "    - status: Import finished"].join("\n"));
    const judge = createFakeJudge(() => 0.95);
    await checkCondition({
      judge,
      ...ids,
      condition: "the import finished",
      observation: after,
      changes: diffObservations(before, after),
    });
    expect(sentText(judge.calls[0] as JudgeRequest)).toContain("Row 1220 failed");
  });
});

/** A clock that moves a second each time it is read: a wait polls without sleeping. */
function fakeClock() {
  let t = 0;
  return () => (t += 1000);
}
