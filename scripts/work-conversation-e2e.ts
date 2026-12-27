/**
 * bun run --cwd apps/web build && bun run check:work-conversation [--size desktop|phone] [--shots <dir>]
 *   [--safety-net | --recent-update | --transfer]
 * The two real-time tests cover an idle run and a run that speaks just before the original deadline.
 * Chromium, the built app, the actual HTTP and WebSocket server, workers and a disposable PostgreSQL database.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ask,
  begin,
  calculator,
  choose,
  progress,
  publish,
  say,
  tool,
  workConversation,
} from "../apps/server/test/work-conversation";
import { findChrome, launch } from "./geometry/check";
import { openTab, SIZES, sizesAsked } from "./geometry/shifts";

const web = join(import.meta.dir, "../apps/web/dist");
assert(await Bun.file(join(web, "index.html")).exists(), "Build apps/web first");
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : undefined;
// The real timer runs separately so each suite gets the browser watchdog's full ten minutes.
const transferOnly = process.argv.includes("--transfer");
const recentUpdate = process.argv.includes("--recent-update");
const realTimer = recentUpdate || process.argv.includes("--safety-net");
const sizes = sizesAsked(process.argv);
// The wall-clock checks can run alongside each other and the interaction suite.
const port = recentUpdate ? 3991 : realTimer ? 3989 : 3990;
const origin = `http://localhost:${port}`;
/**
 * How long nothing may change before what is on screen is read. A request in flight counts as change and the server's
 * jobs are done by then, so what is left to wait out is the page's own short timers: a draft saves after 400 ms, and the
 * conversation's next longer ones take a second or more, which is for the step that needs one to `wait` on.
 */
const QUIET_MS = 500;
type Fixture = Awaited<ReturnType<typeof workConversation>>;
type Tab = Awaited<ReturnType<typeof openTab>>;

function delayedReads() {
  let gate: { match: (url: URL) => boolean; pending: boolean; read: PromiseWithResolvers<void> } | undefined;
  return {
    pause(match: (url: URL) => boolean) {
      gate = { match, pending: false, read: Promise.withResolvers<void>() };
    },
    async hold(req: Request) {
      if (!gate?.match(new URL(req.url))) return;
      gate.pending = true;
      await gate.read.promise;
    },
    pending: () => gate?.pending === true,
    release() {
      gate?.read.resolve();
      gate = undefined;
    },
  };
}

async function exercise(f: Fixture, tab: Tab, size: string, delay: ReturnType<typeof delayedReads>) {
  const { script, rows, jobs, drain, dm, channelId, orgId, agentId } = f;
  const root = `${origin}/org/${orgId}`;
  const url = `${root}/dm/agent/${agentId}`;
  const shot = async (name: string) => {
    if (shots) await tab.shot(join(shots, `${size}-${name}.png`));
  };
  const step = (name: string, limit = 45_000) => {
    console.log(`${size} · ${name}`);
    tab.at(name, limit);
  };
  const wait = async (why: string, check: () => Promise<boolean>, ms = 10_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (await check()) return;
      await Bun.sleep(50);
    }
    throw new Error(`${why} — ${await tab.run("document.body.innerText.slice(-1200)")}`);
  };
  const open = async (where = url) => {
    // A load reads what the server stored: over a slow network it reads the same, a dozen reads one after another later.
    await tab.latency(0);
    await tab.navigate(where);
    await tab.settle();
    await tab.latency();
    await wait("missing composer", () => tab.run("Boolean(document.querySelector('.ac-composer textarea'))"));
  };
  const count = (selector: string) => tab.run<number>(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const text = (s: string) => tab.run<boolean>(`document.body.innerText.includes(${JSON.stringify(s)})`);
  const shown = async (s: string) => {
    await wait(`missing text '${s}'`, () => text(s));
    await tab.settle();
  };
  const press = async (selector: string, label = "") => {
    const clicked = await tab.run<boolean>(`(() => {
      const el=[...document.querySelectorAll(${JSON.stringify(selector)})].find(b=>!b.disabled && b.getClientRects().length && b.innerText.includes(${JSON.stringify(label)}));
      if (!el) return false;
      el.scrollIntoView({block:"center"});
      el.click();
      return true;
    })()`);
    assert(clicked, `no visible button: ${selector} '${label}'`);
  };
  const click = async (selector: string, label = "") => {
    await press(selector, label);
    await tab.settle();
  };
  /** Where a job posts is a choice in its open line's ⋯ (ADR 0121). */
  const cardMenu = (card: string) => `${card} button[aria-label="Mais opções"]`;
  const openCardMenu = async (card: string) => {
    await wait("the work's card has no menu", async () => (await count(cardMenu(card))) === 1);
    if (await count(`${card} [aria-expanded="false"].task-line__head`)) await click(`${card} .task-line__head`);
    await tab.run(`document.querySelector('${cardMenu(card)}').focus()`);
    await tab.press("Enter");
    await wait("the menu did not open", async () => (await count('[role="menuitem"]')) > 0);
  };
  const postIn = async (card: string, label: "Postar o andamento em uma thread" | "Postar o andamento no chat") => {
    await openCardMenu(card);
    await click('[role="menuitem"]', label);
  };
  const type = async (body: string, id = dm, scope = "") => {
    const composer = `${scope}.ac-composer`;
    const copies = async () => (await rows(id)).filter((m) => m.body === body).length;
    const prior = await copies();
    await tab.run(`document.querySelector('${composer} textarea').focus()`);
    await tab.insertText(body);
    await wait("send disabled", () => tab.run(`Boolean(document.querySelector('${composer}__send:not(:disabled)'))`));
    await click(`${composer}__send`);
    await wait("message did not reach the server", async () => (await copies()) > prior);
  };
  const replyTo = async (id: string, body: string, channel = dm) => {
    const selector = `[data-message-id="${id}"] button[aria-label="Responder"]`;
    await wait("reply action missing", async () => (await count(selector)) > 0);
    await tab.run(`document.querySelector('${selector}').click()`);
    await tab.settle();
    assert.equal(await count(".composer-quote"), 1);
    assert.equal(await count(".thread-panel"), 0);
    await type(body, channel);
    const sent = (await rows(channel)).find((m) => m.body === body);
    assert(sent);
    assert.equal((sent.meta.replyTo as { messageId: string })?.messageId, id);
    return sent;
  };
  const assertSingle = async (id: string) => {
    assert.equal(await count(`[data-message-id="${id}"]`), 1, `expected one visible copy of ${id}`);
    assert(await tab.run<boolean>(`document.querySelector('[data-message-id="${id}"]').getClientRects().length>0`));
  };
  const flat = async () => {
    const history = await rows(dm);
    assert.deepEqual(
      history.filter((m) => m.threadId || m.meta.workUpdate).map((m) => m.body),
      [],
      "no hidden replies or progress posts",
    );
    assert.equal((await f.threadRoots(dm)).length, 0);
    assert.equal(await count(".thread-line, .thread-panel"), 0);
    assert.equal(await tab.run("document.documentElement.scrollWidth <= innerWidth"), true, "horizontal overflow");
  };

  const transfer = async () => {
    step("DM · move a live question to a thread, then bring it back without restarting the job", 65_000);
    await f.read("/me/start", { method: "PUT", json: { page: "last" } });
    await open();
    const question = "Qual o destino do material impresso?";
    const title = "Os cartazes para o evento";
    script(begin(title), ask(question, ["Recepção", "Auditório"]));
    await type("Prepara os cartazes do nosso evento");
    await drain();
    await shown(question);
    const work = (await jobs()).find((job) => job.title === title);
    const card = (await rows(dm)).find((m) => m.body === question);
    assert(work && card);
    const anchor = work.anchorMessageId;
    const workCard = `[data-message-id="${anchor}"] .task-line`;
    const controls = `${workCard} button`;
    const askCard = `[data-message-id="${card.id}"]`;
    const cardPlace = async () => (await rows(dm)).find((m) => m.id === card.id)?.threadId;
    const threadCard = `.thread-panel ${askCard}`;
    assert.equal(await cardPlace(), null);
    await assertSingle(card.id);
    await shot("15-move-offer");
    const observer = await openTab(browser, size === "desktop" ? SIZES[1] : SIZES[0], {
      origin,
      cookies: f.cookie,
      quietMs: QUIET_MS,
    });
    try {
      await observer.navigate(url);
      await observer.settle();
      const desktop = size === "desktop" ? tab : observer;
      const inSidebar = () =>
        desktop.run<boolean>(`[...document.querySelectorAll(".side-rows--threads .side-row")].some(
          row => row.textContent.includes(${JSON.stringify(title)}))`);
      const checkOther = async (moved: boolean) => {
        await wait("the other screen lost the card or opened the thread on its own", () =>
          observer.run<boolean>(`!document.querySelector(".thread-panel") &&
            document.querySelectorAll('${askCard}').length === ${moved ? 0 : 1} &&
            document.querySelectorAll('${workCard}').length === 1 &&
            [...document.querySelectorAll('${controls}')].some(button => button.innerText.trim() === "Abrir conversa") === ${moved}`),
        );
      };
      await checkOther(false);
      await openCardMenu(workCard);
      // Hold the actual reply request while the new composer is on screen. The inbox can still
      // have the DM link, but the question is about to appear in this thread.
      delay.pause((url) => url.pathname.endsWith("/messages") && url.searchParams.get("threadId") === anchor);
      try {
        await press('[role="menuitem"]', "Postar o andamento em uma thread");
        await wait(
          "the thread never started loading",
          async () => delay.pending() && (await count(".thread-panel .ac-composer textarea")) === 1,
        );
        assert.equal(await count(threadCard), 0);
        assert.equal(await count('.thread-panel [data-ask="true"]'), 0, "a shortcut appeared before the card loaded");
        await shot("15-loading");
      } finally {
        delay.release();
      }
      await tab.settle();
      await wait("the thread did not open at its question", async () => (await count(threadCard)) === 1);
      await wait("no way back to the chat", async () => (await count(cardMenu(`.thread-panel ${workCard}`))) === 1);
      await wait("the main timeline still has the question", async () => (await count(askCard)) === 1);
      assert.equal(await cardPlace(), anchor);
      assert.equal(await count(`[data-message-id="${anchor}"] .task-line__question`), 0);
      assert.equal(await tab.run("document.documentElement.scrollWidth <= innerWidth"), true);
      await checkOther(true);
      // When the phone moves the work the desktop is still looking at the DM and its thread list.
      if (desktop === observer) await wait("the DM sidebar never listed the selected work thread", inSidebar);
      await shot("15-moved");
      await openCardMenu(`.thread-panel ${workCard}`);
      // The channel's thread index may arrive after the messages. The old link must go as soon
      // as the only request is back, on both screens, even before that read finishes.
      delay.pause((url) => url.pathname.endsWith(`/channels/${dm}/threads`));
      try {
        await press('[role="menuitem"]', "Postar o andamento no chat");
        await wait(
          "did not return to the original chat",
          async () => delay.pending() && (await count(".thread-panel")) === 0 && (await count(askCard)) === 1,
        );
        await checkOther(false);
        assert.equal(await count(".thread-line"), 0, "the empty thread still offers a reply");
        assert(
          await observer.run<boolean>('!document.querySelector(".thread-line")'),
          "the other screen kept a stale link",
        );
        await shot("15-return-loading");
        await wait(
          "the DM sidebar kept an empty work thread while its read was delayed",
          async () => !(await inSidebar()),
        );
      } finally {
        delay.release();
      }
      await shown(question);
      await assertSingle(card.id);
      assert.equal(await cardPlace(), null);
      const threads = await f.read<{ threads: { id: string }[] }>("/threads");
      assert(!threads.threads.some((entry) => entry.id === anchor), "returning left an empty thread in the list");
      await checkOther(false);
      await shot("15-back");
    } finally {
      await observer.close();
    }
    step("DM · reopen the workspace after another device reads the now empty thread");
    assert.equal((await f.api(`/threads/${anchor}/read`, { json: {} })).status, 204);
    await open(root);
    await shown(question);
    await assertSingle(card.id);
    assert.equal(await count(".thread-panel, .thread-line"), 0, "the last place resurrected the empty thread");
    await shot("15-resume");
    step("DM · reopen the selected thread after reload and deliver the answer there only");
    await postIn(workCard, "Postar o andamento em uma thread");
    await wait("question missing after the second move", async () => (await count(threadCard)) === 1);
    await open();
    await wait("card missing after reload", async () => (await count(controls)) > 0);
    assert.equal(await count(askCard), 0);
    assert.equal(await text(question), false, "the main composer repeats the moved question");
    await shot("15-main");
    if (size === "desktop") {
      const side = ".side-rows--threads .side-row";
      await wait("the DM sidebar did not show who is needed", () =>
        tab.run<boolean>(`document.querySelector('${side}')?.innerText.includes("Esperando você") === true`),
      );
      await click(side, title);
      await wait("the sidebar did not open the pending question", async () => (await count(threadCard)) === 1);
      await click('.thread-panel button[aria-label="Fechar painel"]');
      await wait("the thread panel did not close", async () => !(await count(".thread-panel")));
      assert.equal(await cardPlace(), anchor, "closing the panel changed where the job replies");
    }
    await click(controls, "Abrir conversa");
    await wait("moved question missing after reload", async () => (await count(threadCard)) === 1);
    step("DM · a second request in the selected thread does not answer the pending question");
    const followUp = "Qual é o horário da feira?";
    const schedule = "A feira começa às 10h.";
    script(say(schedule));
    await type(followUp, dm, ".thread-panel ");
    await drain();
    await shown(schedule);
    const conversation = await rows(dm);
    const scheduleRequest = conversation.find((m) => m.body === followUp);
    assert(scheduleRequest && scheduleRequest.threadId === anchor && !scheduleRequest.meta.answersQuestionId);
    assert.equal(conversation.filter((m) => m.body === schedule).length, 1);
    const answer = conversation.find((m) => m.body === schedule);
    assert(answer && answer.threadId === anchor && answer.agentRunId !== card.agentRunId);
    assert((await count(`${threadCard} .rq__choice`)) > 0);
    await shot("15-new-request");
    const report = "Os cartazes foram preparados para o auditório.";
    script(say(report));
    await click(`${threadCard} .rq__choice`, "Auditório");
    await drain();
    await shown(report);
    const reports = (await rows(dm)).filter((m) => m.body === report);
    assert.equal(reports.length, 1);
    const [delivery] = reports;
    assert(delivery);
    assert.equal(delivery.threadId, anchor);
    assert.equal(delivery.agentRunId, card.agentRunId);
    assert.equal((await jobs()).filter((job) => job.id === work.id && job.status === "done").length, 1);
    assert.equal(await count(`.thread-panel [data-message-id="${delivery.id}"]`), 1);
    await shot("15-finished");
    await open();
    assert.equal(await count(`[data-message-id="${delivery.id}"]`), 0);
    await click(controls, "Ver resultado");
    await shown(report);
    await assertSingle(delivery.id);

    step("Channel · move the job before its first reply, bring an approval back and approve just once", 65_000);
    await open(`${root}/c/${channelId}`);
    const held = Promise.withResolvers<void>();
    const action = "A publicação dos horários";
    const executions = f.executed.length;
    script(begin(action), { ...publish(), chunks: [""], hold: held.promise });
    await type("@dev publica os horários das palestras quando eu aprovar", channelId);
    const pending = drain();
    try {
      await wait("provider did not start the work", async () => f.remaining() === 0);
      const job = (await jobs()).find((j) => j.title === action);
      assert(job);
      const card = `[data-message-id="${job.anchorMessageId}"] .task-line`;
      await postIn(card, "Postar o andamento em uma thread");
      await wait("the work did not open in its thread", async () => (await count(`.thread-panel ${card}`)) === 1);
      assert.equal((await rows(channelId)).filter((m) => m.threadId === job.anchorMessageId).length, 0);
      await shot("16-no-reply-yet");
    } finally {
      held.resolve();
      await pending;
    }
    await drain();
    const job = (await jobs()).find((j) => j.title === action);
    assert(job);
    const request = (await rows(channelId)).find((m) => m.threadId === job.anchorMessageId && m.meta.approvalId);
    assert(request);
    const approve = `[data-approve="${request.meta.approvalId}"]`;
    await wait("approval missing in the thread", async () => (await count(`.thread-panel ${approve}`)) === 1);
    await assertSingle(request.id);
    assert.equal(f.executed.length, executions);
    await shot("16-approval");
    await postIn(".thread-panel .task-line", "Postar o andamento no chat");
    await wait(
      "approval did not follow the job back",
      async () => (await count(".thread-panel")) === 0 && (await count(approve)) === 1,
    );
    await assertSingle(request.id);
    assert.equal((await rows(channelId)).find((m) => m.id === request.id)?.threadId, null);
    assert.equal(f.executed.length, executions);
    const confirmed = "Os horários das palestras foram publicados.";
    script(say(confirmed));
    await click(approve);
    await drain();
    await shown(confirmed);
    const published = (await rows(channelId)).filter((m) => m.body === confirmed);
    assert.equal(published.length, 1);
    assert.equal(published[0]?.threadId, null);
    assert.equal(published[0]?.agentRunId, request.agentRunId);
    assert.equal(f.executed.length, executions + 1);
    await shot("16-approved");

    step("Channel · keep the answered question in the thread and bring only the next one back", 65_000);
    const first = "Qual o formato do folheto?";
    const next = "Em qual papel devo imprimir?";
    const brochure = "A impressão dos folhetos";
    script(begin(brochure), ask(first, ["A4", "A5"]));
    await type("@dev prepara os folhetos da feira", channelId);
    await drain();
    await shown(first);
    const printing = (await jobs()).find((j) => j.title === brochure);
    const format = (await rows(channelId)).find((m) => m.body === first);
    assert(printing && format);
    const rootId = printing.anchorMessageId;
    const printCard = `[data-message-id="${rootId}"] .task-line`;
    const oldCard = `[data-message-id="${format.id}"]`;
    await postIn(printCard, "Postar o andamento em uma thread");
    await wait("first question did not move", async () => (await count(`.thread-panel ${oldCard}`)) === 1);
    script(ask(next, ["Fosco", "Brilhante"]));
    await click(`.thread-panel ${oldCard} .rq__choice`, "A5");
    await drain();
    await shown(next);
    const paper = (await rows(channelId)).find((m) => m.body === next);
    assert(paper && paper.threadId === rootId);
    const newCard = `[data-message-id="${paper.id}"]`;
    await openCardMenu(`.thread-panel ${printCard}`);
    // Keep the stale list in flight. The old answer is still there, but its thread must no
    // longer claim that the second question needs an answer there too.
    delay.pause((url) => url.pathname.endsWith(`/channels/${channelId}/threads`));
    try {
      await press('[role="menuitem"]', "Postar o andamento no chat");
      await wait(
        "lost the new question or the link to the previous answer",
        async () =>
          delay.pending() &&
          (await count(".thread-panel")) === 0 &&
          (await count(newCard)) === 1 &&
          (await count(".thread-line")) === 1,
      );
      assert.equal(await count(oldCard), 0);
      const history = await rows(channelId);
      assert.equal(history.find((m) => m.id === format.id)?.threadId, rootId);
      assert.equal(history.find((m) => m.id === paper.id)?.threadId, null);
      await wait("no way to post in the thread again", async () => (await count(cardMenu(printCard))) === 1);
      await wait("the previous answer still asks for a reply in the thread", () =>
        tab.run<boolean>(`document.querySelector(".thread-line")?.innerText.includes("1 resposta") === true &&
          !document.querySelector(".thread-line")?.innerText.includes("Esperando")`),
      );
      if (size === "desktop")
        await wait("the sidebar lost the previous answer or still asks for the returned one", () =>
          tab.run<boolean>(
            `document.querySelector(".side-rows--threads .side-row")?.innerText.includes("2 mensagens") === true`,
          ),
        );
      await shot("17-history-delayed");
    } finally {
      delay.release();
    }
    await tab.settle();
    if (size === "desktop")
      assert.equal(
        await tab.run('document.querySelector(".side-rows--threads .side-row__title")?.textContent'),
        brochure,
        "after refreshing, the same discussion changed its name",
      );
    await shot("17-history-link");
    // Both links open the same history. Only the move action changes where the next question is answered.
    await click(size === "desktop" ? ".side-rows--threads .side-row" : ".thread-line");
    await wait("earlier answer missing from history", async () => (await count(`.thread-panel ${oldCard}`)) === 1);
    assert.equal(await count(`.thread-panel ${newCard}`), 0);
    assert.equal((await rows(channelId)).find((m) => m.id === paper.id)?.threadId, null);
    await click(`.thread-panel ${printCard} button`, "Ver pergunta");
    await wait(
      "history did not link to the main question",
      async () => (await count(".thread-panel")) === 0 && (await count(newCard)) === 1,
    );
    const done = "Os folhetos em A5 estão prontos em papel fosco.";
    script(say(done));
    await click(`${newCard} .rq__choice`, "Fosco");
    await drain();
    await shown(done);
    const printed = (await rows(channelId)).filter((m) => m.body === done);
    assert.equal(printed.length, 1);
    assert.equal(printed[0]?.agentRunId, format.agentRunId);
    assert.equal(printed[0]?.threadId, null);
    await shot("17-history-intact");
  };
  if (transferOnly) return transfer();

  // Exercise the production timer without editing a clock or database timestamps. One viewport is sufficient.
  if (realTimer) {
    step(
      recentUpdate ? "DM · a progress message restarts the timer" : "DM · four minutes of silence",
      recentUpdate ? 510_000 : 310_000,
    );
    await open();
    const speak = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const update = "Conferi a primeira parte. Vou revisar os detalhes.";
    const done = "A revisão completa terminou.";
    if (recentUpdate) script({ ...tool("say_now", { text: update }), chunks: [""], hold: speak.promise });
    script({ ...progress("Conferi o roteiro."), chunks: [""], hold: release.promise }, say(done));
    const started = Date.now();
    await type("Confere a versão mais longa do roteiro");
    const pending = drain();
    let lastSpoke = started;
    try {
      if (recentUpdate) {
        await wait("first model call never started", async () => f.remaining() === 2);
        // An update 49 seconds before the original deadline must buy four full minutes from the update.
        await Bun.sleep(191_000);
        speak.resolve();
        await shown(update);
        const line = (await rows(dm)).find((m) => m.body === update);
        assert(line?.meta.sayNow && !line.threadId);
        lastSpoke = line.createdAt.getTime();
        await Bun.sleep(55_000);
        assert.equal((await jobs()).length, 0, "the original deadline moved an active conversation");
        await assertSingle(line.id);
        await flat();
        await shot("08-active");
      }
      const deadline = lastSpoke + 285_000;
      while (!(await jobs()).some((job) => job.channelId === dm && job.how === "auto" && job.status === "live")) {
        if (Date.now() > deadline) throw new Error("automatic move never arrived");
        await Bun.sleep(1_000);
      }
      await tab.settle();
      const auto = (await jobs()).find((job) => job.how === "auto");
      assert(auto && !auto.ownThread);
      await assertSingle(auto.anchorMessageId);
      const anchor = (await rows(dm)).find((m) => m.id === auto.anchorMessageId);
      assert(anchor);
      const quiet = anchor.createdAt.getTime() - lastSpoke;
      assert(quiet >= 240_000, "the four-minute timer fired early");
      console.log("Time since the last exchange (ms)", quiet);
      await flat();
      await shot(recentUpdate ? "08-after-update" : "08-auto");
    } finally {
      speak.resolve();
      release.resolve();
      await pending;
    }
    await shown(done);
    await flat();
    const messages = await rows(dm);
    assert.equal(messages.filter((m) => m.body === done && m.meta.workEnd).length, 1);
    await open();
    await shown(done);
    await flat();
    await shot(recentUpdate ? "09-report-after-update" : "09-auto-report");
    return;
  }

  step("DM · start background work, see the question live and after reload");
  await open();
  const title = "As capas do vídeo";
  const request = "Prepara as capas do vídeo da campanha";
  const question = "Qual formato você prefere para as capas?";
  const preview = "Segue o primeiro esboço.";
  script(
    begin(title),
    progress("Conferi o material da campanha."),
    tool("create_artifact", { kind: "document", title: "Esboço da capa", markdown: "# Abertura" }),
    { ...ask(question, ["Vertical", "Quadrado"]), chunks: [preview] },
  );
  await type(request);
  await drain();
  await shown(question);
  const [work] = await jobs();
  assert(work);
  assert.equal(work.homeThreadId, null);
  assert.equal(work.ownThread, false);
  assert.equal(work.lastUpdateText, "Conferi o material da campanha.");
  const card = (await rows(dm)).find((m) => m.meta.questionId);
  assert(card);
  const original = (await rows(dm)).find((m) => m.body === request);
  assert(original);
  assert.equal((card.meta.replyTo as { messageId: string }).messageId, original.id);
  await assertSingle(card.id);
  await flat();
  await shot("01-question");
  await open();
  await shown(question);
  await flat();
  step("DM · reply to a file sent before the question without starting another thread or answering the question");
  const file = (await rows(dm)).find((m) => m.body === preview);
  assert(file?.meta.artifacts);
  assert.equal(file.agentRunId, card.agentRunId);
  await assertSingle(file.id);
  const ack = "Vou manter a cor da marca.";
  script(say(ack));
  const note = await replyTo(file.id, "Mantém a cor da marca.");
  assert.equal(note.meta.replyToWorkId, work.id);
  assert.equal(note.meta.answersQuestionId, undefined);
  await drain();
  await shown(ack);
  await assertSingle(card.id);
  await flat();
  await shot("01-preview-reply");
  await click(".task-line button", "Ver pergunta");
  await assertSingle(card.id);
  assert.equal(await count(".task-line__question"), 0);
  await flat();

  step("DM · answer once, reject a second answer, keep a single report");
  const report = "As capas verticais estão prontas.";
  script(say(report));
  await click(".rq__choice", "Vertical");
  await drain();
  await shown(report);
  const done = (await jobs()).find((w) => w.id === work.id);
  assert(done?.resultMessageId);
  const result = (await rows(dm)).find((m) => m.id === done.resultMessageId);
  assert.equal(result?.agentRunId, file.agentRunId);
  assert.equal((await rows(dm)).filter((m) => m.meta.artifacts).length, 1);
  assert.deepEqual((result?.meta.replyTo as { messageId: string })?.messageId, original?.id);
  assert.equal(
    (await f.api(`/questions/${card.meta.questionId}/answer`, { json: { choice: "Quadrado" } })).status,
    409,
  );
  await click(".task-line button", "Ver resultado");
  await assertSingle(done.resultMessageId);
  await flat();
  await shot("02-report");

  step("DM · select a choice on a report and see the follow-up beside it");
  const picker = "Que trilha devo usar?";
  script(
    begin("A trilha"),
    choose("Trilha sonora", picker, ["Instrumental", "Acústica"]),
    say("Escolha uma das trilhas."),
  );
  await type("Escolhe uma trilha comigo");
  await drain();
  await shown(picker);
  const pick = (await rows(dm)).find((m) => m.body === "Escolha uma das trilhas.");
  assert(pick?.meta.workEnd);
  await shot("03-choices");
  const picked = "A trilha acústica foi aplicada.";
  script(say(picked));
  await click(".choices__options .rq__choice", "Acústica");
  await drain();
  await shown(picked);
  const replies = (await rows(dm)).filter((m) => m.meta.choiceReply);
  assert.equal(replies.length, 1);
  const selection = replies[0];
  assert(selection);
  const checkChoice = async () => {
    await assertSingle(pick.id);
    await assertSingle(selection.id);
    assert.equal(
      await tab.run<number>(`document.body.innerText.split(${JSON.stringify(picker)}).length - 1`),
      1,
      "the person's reply already shows the question",
    );
  };
  await checkChoice();
  const choiceId = (selection.meta.choiceReply as { id: string }).id;
  assert.equal((await f.api(`/choices/${choiceId}/answer`, { json: { picks: [0] } })).status, 409);
  await open();
  await shown(picked);
  await checkChoice();
  await flat();
  await shot("04-choice-answer");

  step("DM · hold a draft across a continuation, deliver its interactive block once");
  const draft = "O simulador está pronto. Vou conferir os números.";
  const reviewed = "Conferi os números. O preço inicial deixa uma margem de 60%.";
  f.drafts.add(draft);
  script(begin("O preço do lançamento"), calculator(), say(draft), say(reviewed));
  await type("Monta um simulador de preço para o lançamento");
  await drain();
  await shown(reviewed);
  const completed = (await rows(dm)).find((m) => m.body === reviewed);
  assert(completed?.meta.workEnd);
  assert.equal((completed.meta.artifacts as unknown[])?.length, 1);
  assert(!(await rows(dm)).some((m) => m.body === draft), "a draft was posted as a separate delivery");
  await shown("Usar este preço");
  await shot("05-block");
  const stored = "Preço salvo no planejamento.";
  script(say(stored));
  await click("button", "Usar este preço");
  await drain();
  await shown(stored);
  assert.equal((await rows(dm)).filter((m) => m.meta.blockReply).length, 1);
  await flat();

  step("DM · find the approval in place, approve once, then return to the result");
  script(begin("A revisão do site"), publish());
  await type("Publica a revisão do site quando eu aprovar");
  await drain();
  const approval = (await rows(dm)).find((m) => m.meta.approvalId);
  assert(approval?.meta.replyTo);
  const approveButton = `[data-approve="${approval.meta.approvalId}"]`;
  // The request is the very next message: the work's line offers no second way to it.
  await wait("no approval request", async () => (await count(approveButton)) > 0);
  await tab.settle();
  assert.equal(await text("Ver pedido"), false);
  await assertSingle(approval.id);
  assert.deepEqual(f.executed, []);
  await flat();
  await shot("05-approval");
  const published = "A revisão do site foi publicada.";
  script(say(published));
  await click(approveButton);
  await drain();
  await shown(published);
  assert.deepEqual(f.executed, [42]);
  assert.equal((await f.api(`/approvals/${approval.meta.approvalId}/approve`, { json: {} })).status, 409);
  await drain();
  assert.deepEqual(f.executed, [42]);
  await flat();

  step("DM · reply to a live job mid-draft, deliver the corrected version, no second answer");
  const edit = Promise.withResolvers<void>();
  const change = "Retira a frase do prazo na abertura";
  const revised = "Removi a frase do prazo na abertura. Segue a versão final.";
  const old = "A versão com a frase do prazo está pronta.";
  f.coverage.set(change, revised);
  script(begin("A revisão do vídeo"), { ...say(old), hold: edit.promise });
  await type("Revisa o vídeo de apresentação");
  const running = f.t.drain();
  try {
    await wait(
      "no work before the correction",
      async () => f.remaining() === 0 && (await jobs()).some((w) => w.status === "live"),
    );
    const active = (await jobs()).find((w) => w.status === "live");
    assert(active);
    script(tool("steer_work", { work_id: active.id }), say("Vou retirar a frase na revisão em andamento."));
    const sent = await replyTo(active.anchorMessageId, change);
    await drain();
    assert.equal(sent.meta.replyToWorkId, active.id);
    const forwarded = (await rows(dm)).find((m) => m.id === sent.id);
    assert.deepEqual(forwarded?.meta.steeredWorkIds, [active.id]);
    script(say(revised));
  } finally {
    edit.resolve();
    await running;
  }
  await drain();
  await shown(revised);
  await open();
  await shown(revised);
  const edits = await rows(dm);
  assert(!edits.some((m) => m.body === old || (m.meta.notice as { kind: string })?.kind === "work_follow_up"));
  assert.equal(edits.filter((m) => m.body === revised && m.meta.workEnd).length, 1);
  await flat();
  await shot("05-correction");

  step("DM · two requests in parallel, both questions stay open until explicitly answered");
  const first = "Incluo a abertura no vídeo?";
  const second = "Qual é o idioma das legendas?";
  const both = "Manter o padrão";
  const held = Promise.withResolvers<void>();
  script(begin("A abertura do vídeo"), {
    ...ask(first, ["Incluir", "Remover", both]),
    chunks: [""],
    hold: held.promise,
  });
  await type("Edita a abertura do vídeo");
  const pending = f.t.drain();
  try {
    await wait(
      "the first work never yielded its conversation",
      async () => f.remaining() === 0 && (await jobs()).some((w) => w.status === "live"),
    );
    script(begin("As legendas da campanha"), ask(second, ["Espanhol", "Inglês", both]));
    await type("Em paralelo, prepara também as legendas", dm);
    await drain();
    await shown(second);
  } finally {
    held.resolve();
    await pending;
  }
  await drain();
  await shown(first);
  await open();
  await shown(first);
  await shown(second);
  assert.equal((await jobs()).filter((w) => w.status === "live").length, 2);
  await flat();
  const simultaneous = await rows(dm);
  for (const [q, from] of [
    [first, "Edita a abertura do vídeo"],
    [second, "Em paralelo, prepara também as legendas"],
  ]) {
    const card = simultaneous.find((m) => m.body === q);
    assert(card?.meta.questionId);
    assert.equal((card.meta.replyTo as { messageId: string }).messageId, simultaneous.find((m) => m.body === from)?.id);
    await assertSingle(card.id);
    assert(
      await tab.run<boolean>(
        `document.querySelector('[data-message-id="${card.id}"]').innerText.includes(${JSON.stringify(from)})`,
      ),
    );
  }
  await shot("06-parallel");
  const clarify = "Você quer confirmar a abertura ou o idioma?";
  script(say(clarify));
  await type(both);
  await drain();
  await shown(clarify);
  assert.equal((await rows(dm)).find((m) => m.body === both)?.meta.answersQuestionId, undefined);
  assert.equal((await jobs()).filter((w) => w.status === "live").length, 2);
  const finishedFirst = "Incluí a abertura.";
  script(say(finishedFirst));
  const opening = (await jobs()).find((w) => w.title === "A abertura do vídeo");
  assert(opening);
  const selectedOpening = await replyTo(opening.anchorMessageId, "Incluir");
  assert.equal(selectedOpening.meta.replyToWorkId, opening.id);
  assert.equal(selectedOpening.meta.answersQuestionId, simultaneous.find((m) => m.body === first)?.meta.questionId);
  await drain();
  await shown(finishedFirst);
  assert.deepEqual(
    (await jobs()).filter((w) => w.status === "live").map((w) => w.title),
    ["As legendas da campanha"],
  );
  step("DM · another request with one job still waiting, then an explicit answer");
  const extra = "Fiz a revisão da página.";
  script(begin("A revisão da página"), say(extra));
  const reviewRequest = "Aproveita para revisar a página de vendas em paralelo.";
  await type(reviewRequest);
  await drain();
  await shown(extra);
  assert.deepEqual(
    (await jobs()).filter((w) => w.status === "live").map((w) => w.title),
    ["As legendas da campanha"],
  );
  const isolated = await rows(dm);
  assert(!isolated.find((m) => m.body === reviewRequest)?.meta.answersQuestionId);
  assert(isolated.find((m) => m.body === extra)?.meta.workEnd);
  await open();
  await shown(second);
  await shot("06-waiting");

  step("DM · change the plan on one card, close only its question and show one answer");
  const color = "Qual cor uso na capa do catálogo?";
  script(begin("O catálogo"), ask(color, ["Azul", "Verde"]));
  await type("Prepara a capa do catálogo");
  await drain();
  await shown(color);
  const catalog = (await jobs()).find((w) => w.title === "O catálogo" && w.status === "live");
  const catalogQuestion = (await rows(dm)).find((m) => m.body === color);
  assert(catalog && catalogQuestion?.meta.questionId);
  const correction = "Não precisa escolher a cor, usa o padrão da marca";
  const changed = "A capa está pronta com a cor padrão da marca.";
  f.coverage.set(correction, changed);
  script(tool("withdraw_request", { id: catalogQuestion.meta.questionId }), say(changed), say(changed));
  const addressed = await replyTo(catalog.anchorMessageId, correction);
  assert.equal(addressed.meta.replyToWorkId, catalog.id);
  await drain();
  const updated = await rows(dm);
  assert.deepEqual(updated.find((m) => m.id === addressed.id)?.meta.steeredWorkIds, [catalog.id]);
  assert.equal(
    (updated.find((m) => m.id === catalogQuestion.id)?.meta.question as { withdrawn?: boolean })?.withdrawn,
    true,
  );
  const reportsAfterChange = updated.filter((m) => m.body === changed);
  assert.equal(reportsAfterChange.length, 1);
  const [answer] = reportsAfterChange;
  assert(answer?.meta.workEnd);
  assert.deepEqual(
    (await jobs()).filter((w) => w.status === "live").map((w) => w.title),
    ["As legendas da campanha"],
  );
  const checkChange = async () => {
    await shown(changed);
    await assertSingle(answer.id);
    await wait("the remaining question must identify the other job", () =>
      tab.run<boolean>(
        `(() => {
        const line = document.querySelector('.ac-typing[data-ask]');
        return line?.innerText.includes("As legendas da campanha") &&
          line.querySelector("button")?.innerText.includes("Ver pergunta") &&
          !line.innerText.includes("O catálogo") && !line.innerText.includes(${JSON.stringify(second)});
      })()`,
      ),
    );
    await wait("the question still looks open", () =>
      tab.run<boolean>(
        `document.querySelector('[data-message-id="${catalogQuestion.id}"]')?.innerText.includes("não precisa mais da resposta") === true`,
      ),
    );
    await flat();
  };
  await checkChange();
  await open();
  await checkChange();
  await shot("06-withdrawn");
  const captions = simultaneous.find((m) => m.body === second);
  assert(captions);
  const captionChoices = `[data-message-id="${captions.id}"] .rq__choice`;
  const showCaptions = async () => {
    await click(".ac-typing[data-ask] button", "Ver pergunta");
    // A DOM match alone can be offscreen or covered by another card. Check the hit target before
    // click() has a chance to scroll the choice into view itself.
    await wait("the shortcut did not reveal the remaining question", () =>
      tab.run<boolean>(
        `(() => {
          if (document.querySelector('.ac-typing[data-ask]')) return false;
          const option = Array.from(document.querySelectorAll('${captionChoices}')).find(el => el.innerText.includes("Espanhol"));
          if (!option) return false;
          const box = option.getBoundingClientRect();
          return option.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        })()`,
      ),
    );
    await flat();
  };
  await showCaptions();
  await shot("06-open-question");
  await open();
  step("DM · stop a different job while a question is open, then continue without a second stop");
  const cut = Promise.withResolvers<void>();
  const partial = "Texto provisório que não deve sair.";
  const canceledRequest = "Prepara também os créditos do vídeo";
  script(begin("Os créditos"), { ...say(partial), hold: cut.promise });
  await type(canceledRequest);
  const stopping = f.t.drain();
  let workId: string;
  try {
    const button = '.task-line button[aria-label="Parar: Os créditos"]';
    await wait("job missing its stop button", async () => f.remaining() === 0 && (await count(button)) === 1);
    const job = (await jobs()).find((w) => w.title === "Os créditos");
    assert(job);
    workId = job.id;
    await click(button);
    await wait("stop never landed", async () => (await jobs()).some((w) => w.id === job.id && w.status === "canceled"));
  } finally {
    cut.resolve();
    await stopping;
  }
  await drain();
  await open();
  const afterStop = await rows(dm);
  const stops = afterStop.filter(
    (m) => m.meta.canceled || (m.meta.workEnd as { status?: string })?.status === "canceled",
  );
  assert.equal(stops.length, 1);
  const [stop] = stops;
  assert(stop?.meta.canceled && stop.meta.workEnd);
  assert.equal(
    (stop.meta.replyTo as { messageId: string }).messageId,
    afterStop.find((m) => m.body === canceledRequest)?.id,
  );
  assert(!afterStop.some((m) => m.body.includes(partial)));
  await assertSingle(stop.id);
  await shot("06-stop");
  step("DM · another request and a temporary conflict cannot consume Continue");
  const other = "O vídeo é para sexta-feira.";
  const pause = Promise.withResolvers<void>();
  script({ ...say(other), hold: pause.promise });
  await type("Outra coisa, para quando ficou o vídeo?");
  const answering = f.t.drain();
  try {
    await wait("agent never started the separate answer", async () => f.remaining() === 0);
    await click(`[data-message-id="${stop.id}"] button`, "Continuar");
    await shown("Espere ele terminar para continuar.");
    await shot("06-busy");
    assert.equal((await jobs()).find((job) => job.id === workId)?.status, "canceled");
  } finally {
    pause.resolve();
    await answering;
  }
  await drain();
  await shown(other);
  await wait(
    "temporary conflict never cleared",
    async () => !(await text("Espere ele terminar para continuar.")),
    15_000,
  );
  await shot("06-still-stopped");
  const complete = "Os créditos do vídeo estão prontos.";
  script(say(complete));
  await click(`[data-message-id="${stop.id}"] button`, "Continuar");
  await drain();
  await shown(complete);
  assert.equal((await jobs()).find((w) => w.id === workId)?.status, "done");
  assert.deepEqual(
    (await jobs()).filter((w) => w.status === "live").map((w) => w.title),
    ["As legendas da campanha"],
  );
  await flat();
  await shot("06-continued");
  await showCaptions();
  await shot("06-after-resume");
  const finishedSecond = "As legendas em espanhol estão prontas.";
  script(say(finishedSecond));
  await click(captionChoices, "Espanhol");
  await drain();
  await shown(finishedSecond);
  await open();
  await shown(finishedSecond);
  assert.equal(await count(".ac-typing[data-ask]"), 0);
  const history = await rows(dm);
  for (const [request, answer] of [
    ["Edita a abertura do vídeo", finishedFirst],
    ["Em paralelo, prepara também as legendas", finishedSecond],
  ]) {
    const report = history.find((m) => m.body === answer);
    assert(report?.meta.workEnd);
    assert.equal((report.meta.replyTo as { messageId: string }).messageId, history.find((m) => m.body === request)?.id);
    await assertSingle(report.id);
  }
  await flat();
  await shot("07-parallel-done");

  step("DM · recover after the model fails during a draft rewrite");
  const unfinished = "O pacote está pronto, ainda sem a última alteração.";
  f.drafts.add(unfinished);
  script(begin("O pacote de entrega"), say(unfinished), {
    chunks: [],
    failMidStream: { error: "model_error", retryable: false, inputTokens: null },
  });
  const redo = "Revisa os textos do pacote de entrega";
  await type(redo);
  await drain();
  await open();
  const failed = (await rows(dm)).find((m) => (m.meta.workEnd as { status?: string })?.status === "failed");
  assert(failed?.agentRunId);
  assert.equal(await text(unfinished), false);
  await assertSingle(failed.id);
  const reason = "está fora do ar ou sobrecarregada";
  const checkRecovery = async (resumed: boolean, page = tab) => {
    const label = resumed ? "O trabalho foi retomado." : reason;
    await wait(`missing ${label}`, () =>
      page.run<boolean>(`document.body.innerText.includes(${JSON.stringify(label)})`),
    );
    await page.settle();
    const body = await page.run<string>("document.body.innerText");
    assert.equal(body.split(reason).length - 1, resumed ? 0 : 1);
    assert(!body.includes("{{provider}}"));
    assert(!body.includes("Tentar de novo"));
    assert(!body.includes("Peça de novo"));
    assert.equal(
      await page.run<number>(
        `[...document.querySelectorAll('[data-message-id="${failed.id}"] button')].filter(b => b.innerText.trim() === "Continuar").length`,
      ),
      resumed ? 0 : 1,
    );
  };
  await checkRecovery(false);
  await shot("07-failed");
  const retried = "Revisei os textos e o pacote está pronto.";
  // Another open client must see both the new answer and the updated failure without a page load.
  const peer = await openTab(browser, size === "desktop" ? SIZES[1] : SIZES[0], {
    origin,
    cookies: f.cookie,
    quietMs: QUIET_MS,
  });
  try {
    await peer.navigate(url);
    await peer.settle();
    await checkRecovery(false, peer);
    script(say(retried));
    await click(`[data-message-id="${failed.id}"] button`, "Continuar");
    await drain();
    await shown(retried);
    await checkRecovery(true);
    await checkRecovery(true, peer);
    await wait("the other client never received the result", () =>
      peer.run<boolean>(`document.body.innerText.includes(${JSON.stringify(retried)})`),
    );
    if (shots) await peer.shot(join(shots, `${size}-07-recovered-peer.png`));
  } finally {
    await peer.close();
  }
  await open();
  await shown(retried);
  await checkRecovery(true);
  const recovered = await rows(dm);
  const single = recovered.filter((m) => m.body === retried);
  assert(single[0]?.meta.workEnd);
  assert.equal(single.length, 1);
  assert.equal((single[0].meta.replyTo as { messageId: string }).messageId, recovered.find((m) => m.body === redo)?.id);
  assert.equal((await f.api(`/runs/${failed.agentRunId}/continue`, { json: {} })).status, 409);
  await drain();
  await flat();
  await shot("07-recovered");

  step("DM · an older report still answers here, leaving its existing progress thread intact");
  const layout = "Qual diagramação prefere?";
  script(
    begin("O convite"),
    choose("Convite", layout, ["Centralizada", "Alinhada à esquerda"]),
    say("Escolha a diagramação do convite."),
  );
  await type("Prepara o convite");
  await drain();
  await shown(layout);
  const invite = (await jobs()).find((w) => w.title === "O convite");
  assert(invite?.resultMessageId);
  const inviteReport = (await rows(dm)).find((m) => m.id === invite.resultMessageId);
  const cardId = (inviteReport?.meta.artifacts as { id: string }[] | undefined)?.[0]?.id;
  assert(cardId);
  await f.legacyUpdates(invite, cardId);
  script(say("O convite está salvo."));
  await f.send(dm, "Salvou o convite?", invite.anchorMessageId);
  await drain();
  const before = (await rows(dm)).filter((m) => m.threadId);
  assert.equal(before.length, 2);
  await open();
  await shown(layout);
  assert.equal(await count(".thread-line"), 1);
  const applied = "Centralizei o texto do convite.";
  script(say(applied));
  await click(".choices__options .rq__choice", "Centralizada");
  await drain();
  await shown(applied);
  await open();
  await shown(applied);
  const after = await rows(dm);
  const clicked = after.filter((m) => (m.meta.choiceReply as { id?: string } | undefined)?.id === cardId);
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0]?.threadId, null);
  assert.equal(after.find((m) => m.body === applied)?.threadId, null);
  assert.deepEqual(
    after.filter((m) => m.threadId).map((m) => m.id),
    before.map((m) => m.id),
  );
  assert.equal(await count(".thread-line"), 1);
  assert.equal(await text("O convite está salvo."), false);
  await shot("09-legacy-report");

  step("DM · reuse a progress thread on purpose and type the same option here and there");
  const options = ["Com narração", "Sem narração"];
  const longQuestion = "Como fica o áudio do vídeo?";
  const shortQuestion = "Qual é o áudio do corte?";
  const longDone = "O vídeo tem narração.";
  const shortDone = "O corte tem narração.";
  script(begin("O vídeo"), ask(longQuestion, options));
  await type("Prepara o vídeo do lançamento");
  await drain();
  await shown(longQuestion);
  await click(".thread-line");
  await shown("O convite está salvo.");
  script(begin("O corte"), ask(shortQuestion, options));
  await wait("no DM thread composer", async () => (await count(".thread-panel .ac-composer textarea")) === 1);
  await type("Prepara o corte para o celular", dm, ".thread-panel ");
  await drain();
  await shown(shortQuestion);
  const questionRows = await rows(dm);
  const here = questionRows.find((m) => m.body === longQuestion);
  const there = questionRows.find((m) => m.body === shortQuestion);
  assert(here?.meta.questionId && there?.meta.questionId);
  assert.equal(here.threadId, null);
  assert.equal(there.threadId, invite.anchorMessageId);
  assert.notEqual(here.meta.questionId, there.meta.questionId);
  assert.equal(await count(".thread-panel .wait-line"), 0, "the main question is out of the thread's composer");
  await shot("09-open-questions");
  step("DM · answer here, then use the link to the other question without quoting it");
  await open();
  await shown(longQuestion);
  assert.equal(await count(`[data-message-id="${there.id}"]`), 0);
  assert.equal(await count(".wait-line"), 0, "a local question has the input to itself");
  script(say(longDone));
  await type("Com narração");
  await drain();
  await shown(longDone);
  // The DM header counts work across conversations. Once this answer lands, just the thread is waiting.
  if (size === "desktop")
    await wait(
      "the DM still counts an answered question",
      () => count('.tm-pill[aria-label="1 tarefa · 1 espera você"]').then((n) => n === 1),
      5_000,
    );
  const firstAnswer = (await rows(dm)).filter((m) => m.body === "Com narração");
  assert.equal(firstAnswer.length, 1);
  assert.equal(firstAnswer[0]?.meta.answersQuestionId, here.meta.questionId);
  assert.equal(firstAnswer[0]?.threadId, null);
  await wait("the link to the other question never came back", async () => (await count(".wait-line")) === 1);
  assert.equal(await text(shortQuestion), false, "the other question is only a link here");
  assert(await tab.run<boolean>(`document.querySelector(".wait-line").href.includes("${there.id}")`));
  await shot("09-question-link");
  await click(".wait-line");
  await shown(shortQuestion);
  await wait("no DM thread composer", async () => (await count(".thread-panel .ac-composer textarea")) === 1);
  script(say(shortDone));
  await type("Com narração", dm, ".thread-panel ");
  await drain();
  await shown(shortDone);
  const deliveryRows = await rows(dm);
  const answers = deliveryRows.filter((m) => m.body === "Com narração");
  assert.equal(answers.length, 2);
  assert.equal(answers[1]?.threadId, invite.anchorMessageId);
  assert.equal(answers[1]?.meta.answersQuestionId, there.meta.questionId);
  assert.deepEqual(
    deliveryRows.filter((m) => m.body === longDone).map((m) => m.threadId),
    [null],
  );
  assert.deepEqual(
    deliveryRows.filter((m) => m.body === shortDone).map((m) => m.threadId),
    [invite.anchorMessageId],
  );
  assert.deepEqual(await f.threadRoots(dm), [invite.anchorMessageId]);
  await shot("09-same-option");
  await open();
  await shown(longDone);
  const otherReport = deliveryRows.find((m) => m.body === shortDone);
  assert(otherReport);
  assert.equal(await count(`[data-message-id="${otherReport.id}"]`), 0, "the thread report never became a DM message");
  assert.equal(await count(".thread-line"), 1);
  if (size === "desktop") {
    await wait("DM preview missing the thread label", () =>
      tab.run<boolean>(
        `[...document.querySelectorAll(".sidebar__preview")].some(el=>el.innerText.includes("Thread · ${shortDone}"))`,
      ),
    );
    await shot("09-thread-preview");
  }

  const channel = `${root}/c/${channelId}`;
  step("Channel · an ordinary mention and its result stay in the channel");
  await open(channel);
  const inChannel = "O texto do anúncio está revisado.";
  script(
    begin("O anúncio"),
    progress("Conferi o título do anúncio."),
    choose("Paleta do anúncio", "Qual cor de fundo?", ["Azul", "Verde"]),
    say(inChannel),
  );
  await type("@dev revisa o texto do anúncio", channelId);
  await drain();
  await shown(inChannel);
  assert.equal((await f.threadRoots(channelId)).length, 0);
  assert((await rows(channelId)).every((m) => !m.threadId && !m.meta.workUpdate));
  await shot("10-channel");
  step("Channel · reply to a completed job in place without mentioning its agent");
  const review = (await rows(channelId)).find((m) => m.body === inChannel);
  assert(review);
  const checked = "Também conferi o subtítulo.";
  script(say(checked));
  await replyTo(review.id, "Confere o subtítulo também", channelId);
  await drain();
  await shown(checked);
  assert.equal((await f.threadRoots(channelId)).length, 0);
  await shot("10-direct-reply");

  step("Channel · click an earlier card while another turn starts in a thread");
  const setThreads = (replyInThreads: boolean) =>
    f.read(`/channels/${channelId}`, { method: "PATCH", json: { replyInThreads } });
  await setThreads(true);
  const prompt = "@dev ajusta a duração do anúncio";
  const length = "Qual a duração do anúncio?";
  const durationStart = Promise.withResolvers<void>();
  script({ ...begin("A duração do anúncio"), chunks: [""], hold: durationStart.promise });
  await type(prompt, channelId);
  const measuring = f.t.drain();
  try {
    await wait("duration check never started", async () => f.remaining() === 0);
    const background = "Apliquei o fundo verde.";
    script(say(background));
    await click(".choices__options .rq__choice", "Verde");
    await wait("missing pick in the channel", async () => (await rows(channelId)).some((m) => m.meta.choiceReply));
    await drain();
    await shown(background);
    const written = await rows(channelId);
    assert.equal(written.find((m) => m.meta.choiceReply)?.threadId, null);
    assert.equal(written.find((m) => m.body === background)?.threadId, null);
    assert.equal(written.filter((m) => m.body === background).length, 1);
    await shot("11-click-during-thread");
    script(ask(length, ["15 segundos", "30 segundos"]));
  } finally {
    durationStart.resolve();
    await measuring;
  }
  step("Channel · a thread requested by policy survives a preference change mid-task");
  await drain();
  const main = (await rows(channelId)).find((m) => m.body === prompt);
  assert(main);
  const thread = `${root}/threads/${main.id}`;
  const messages = (await rows(channelId)).filter((m) => m.threadId === main.id);
  const duration = messages.find((m) => m.meta.questionId);
  assert(duration);
  assert.deepEqual(await f.threadRoots(channelId), [main.id]);
  await wait("missing thread link", async () => (await count(".thread-line")) === 1);
  assert.equal(await count(`[data-message-id="${duration.id}"]`), 0);
  await shot("11-thread-link");
  await click(".thread-line");
  await shown(length);
  assert(
    await tab.run<boolean>(
      `Array.from(document.querySelectorAll(".task-line__t")).some(el => el.textContent === "A duração do anúncio")`,
    ),
    "work inside a deliberate thread has a name",
  );
  // The question is the very next message: the work's line offers no second way to it.
  assert.equal(await text("Ver pergunta"), false);
  await assertSingle(duration.id);
  await shot("12-thread");
  await setThreads(false);
  const timed = "O anúncio ficou com 15 segundos.";
  script(say(timed));
  await click(".rq__choice", "15 segundos");
  await drain();
  await shown(timed);
  const final = (await rows(channelId)).filter((m) => m.body === timed);
  assert.equal(final.length, 1);
  assert(final[0]);
  assert.equal(final[0].threadId, main.id);
  assert.deepEqual(await f.threadRoots(channelId), [main.id]);
  await open(thread);
  await shown(timed);
  await assertSingle(final[0].id);
  await shot("13-thread-report");
  await open(channel);
  assert.equal(await count(`[data-message-id="${final[0].id}"]`), 0);
  assert.equal(await count(".thread-line"), 1);

  step("Channel · deliberately start a separate thread from a work report");
  const more = `[data-message-id="${review.id}"] button[aria-label="Mais ações da mensagem"]`;
  await tab.run(`document.querySelector('${more}').focus()`);
  await tab.press("Enter");
  await shown("Responder na thread");
  await click('[role="menuitem"]', "Responder na thread");
  await wait("no thread composer", async () => (await count(".thread-panel .ac-composer textarea")) === 1);
  const aside = "A variante curta está pronta.";
  script(begin("A versão curta"), progress("Ajustei a duração."), say(aside));
  await type("@dev faz uma variante curta aqui", channelId, ".thread-panel ");
  await drain();
  await shown(aside);
  const separate = (await rows(channelId)).filter((m) => m.body === aside);
  assert.equal(separate.length, 1);
  assert(separate[0]);
  assert.equal(separate[0].threadId, review.id);
  assert.deepEqual(await f.threadRoots(channelId), [main.id, review.id].sort());
  await shot("14-deliberate-thread");
  await open(channel);
  assert.equal(await count(`[data-message-id="${separate[0].id}"]`), 0);
  assert.equal(await count(".thread-line"), 2);
}

const profile = mkdtempSync(join(tmpdir(), "work-conversation-"));
const browser = await launch(findChrome(), profile, false, false);
try {
  for (const size of realTimer ? sizes.slice(0, 1) : sizes) {
    const f = await workConversation(origin, web);
    const delay = delayedReads();
    const server = Bun.serve({
      port,
      hostname: "127.0.0.1",
      fetch: (req, srv) =>
        f.t.realtime.fetch(req, srv, async (r) => {
          if (transferOnly) await delay.hold(r);
          return f.t.app.fetch(r);
        }),
      websocket: f.t.realtime.websocket,
    });
    try {
      const tab = await openTab(browser, size, { origin, cookies: f.cookie, quietMs: QUIET_MS });
      try {
        await tab.guard(exercise(f, tab, size.name, delay));
      } catch (error) {
        // Keep the original failure.
        console.error(`The server then: ${JSON.stringify(await f.state().catch(String))}`);
        if (shots)
          await tab.shot(join(shots, `${size.name}-${transferOnly ? "transfer-" : ""}failure.png`)).catch(() => {});
        throw error;
      } finally {
        await tab.close();
      }
    } finally {
      server.stop(true);
      await f.t.close();
    }
  }
} finally {
  browser.close();
  await browser.exited;
  rmSync(profile, { recursive: true, force: true });
}
console.log(realTimer ? "Work timer E2E passed" : "Work conversations E2E passed");
