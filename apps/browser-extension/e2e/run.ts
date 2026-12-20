import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { BROWSER_EXTENSION_STORE_URL } from "@agenteschat/client/lib/browser-extension";
import { chromium } from "playwright-core";
import { readZip } from "../../../packages/engine/src/zip";
import { fixture } from "./fixture";
import { allowHost, picture, sidePanel, toolbar, until } from "./panel";
import { addPersonalTab, agentGroup, groups, openFromChat, personalLayout } from "./tab-groups";

// Chromium loads unpacked folders at startup. Use this build's ZIP, the one a release sends to the Chrome Web Store.
const archive = await Bun.file(resolve(import.meta.dir, "../.data/agentes-chat-chromium.zip")).bytes();
const dist = mkdtempSync(resolve(tmpdir(), "agentes-browser-"));
process.once("exit", () => rmSync(dist, { recursive: true, force: true }));
for (const { path, data } of readZip(archive, { maxFiles: 200, maxBytes: 12_000_000 })) {
  const file = resolve(dist, path);
  assert(file.startsWith(dist + sep));
  await Bun.write(file, data);
}
assert(await Bun.file(resolve(dist, "manifest.json")).exists());
const manual = process.env.EXTENSION_MANUAL === "1";
const dark = process.env.EXTENSION_DARK === "1";
const t = await fixture();
const { origin, orgId, model, site, other } = t;
const ctx = await chromium.launchPersistentContext("", {
  executablePath: process.env.CHROME_BIN,
  channel: "chromium",
  headless: false,
  locale: "pt-BR",
  colorScheme: dark ? "dark" : "light",
  viewport: null,
  args: [
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    "--window-size=1440,970",
    "--window-position=0,0",
    "--lang=pt-BR",
    ...(dark ? ["--force-dark-mode"] : []),
  ],
});
const log: string[] = [];
ctx.on("weberror", (err) => log.push(`${err.page()?.url() ?? "worker"} ${err.error().message}`));
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.setDefaultTimeout(9_000);
let panel: Awaited<ReturnType<typeof sidePanel>> | undefined;
try {
  // Keep the demo isolated, including the app's optional update check.
  await ctx.route(/^https?:\/\//, (route) =>
    [origin, site, other].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
  );
  await ctx.addCookies(
    t.owner
      .cookie()
      .split("; ")
      .map((x) => ({ name: x.slice(0, x.indexOf("=")), value: x.slice(x.indexOf("=") + 1), url: origin })),
  );
  await page.goto(`${origin}/org/${orgId}/settings/devices`);
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  await button("Conectar um dispositivo").click();
  await button(/^Navegador/).click();
  // The extension installs from the Chrome Web Store, in a new tab. This test never leaves its own sites.
  const store = page.getByRole("link", { name: "Adicionar ao Chrome" });
  const storeLink = async () => {
    await store.waitFor();
    assert.equal(await store.getAttribute("href"), BROWSER_EXTENSION_STORE_URL);
    assert.equal(await store.getAttribute("target"), "_blank");
  };
  await storeLink();
  assert.equal(await button("Voltar").count(), 0);
  await picture("00-loja");
  await button("Já instalei").click();
  await button("Usar código").waitFor();
  await picture("00-conectar");
  const back = await button("Voltar").boundingBox();
  const useCode = await button("Usar código").boundingBox();
  const dialog = await page.getByRole("dialog").boundingBox();
  assert(back && useCode && dialog);
  assert(back.x - dialog.x < 44 && dialog.x + dialog.width - useCode.x - useCode.width < 44);
  const pairing = () => page.locator("[data-agentes-browser-pairing]").getAttribute("data-agentes-browser-pairing");
  assert(await pairing());
  await storeLink();
  console.log("The Chrome Web Store link stays offered while pairing");
  assert.equal(await page.locator("[role=dialog] pre").count(), 0);
  let code = "";
  if (manual) {
    await button("Usar código").click();
    await store.waitFor();
    const shown = await page.locator("dialog pre, [role=dialog] pre").innerText();
    assert(shown.startsWith(`${origin} acbp_`), "Expected the pairing address of the local fixture");
    await button("Copiar").click();
    await button("Copiado").waitFor();
    // Let the real copy gesture finish first. Only the loopback test page reads back the isolated X11 clipboard.
    await ctx.grantPermissions(["clipboard-read"], { origin });
    code = await page.evaluate<string>("navigator.clipboard.readText()");
    await ctx.clearPermissions();
    assert(code === shown, "Copy must preserve the exact pairing text");
  }
  panel = await sidePanel(ctx, page);
  const { has, click, enter, sw } = panel;
  const { evaluate } = panel;
  // Count distinct prompts, including any that flash and disappear between two browser assertions.
  await evaluate(`window.reviews=new Set();chrome.runtime.onMessage.addListener((m)=>{
    if(m.type==="state" && m.value.prompt)window.reviews.add(m.value.prompt.id);
  })`);
  const reviews = () => evaluate<number>("window.reviews.size");
  const geometry = async () => {
    const size = await evaluate<{ width: number; scroll: number; theme: string }>(
      `({width:innerWidth,scroll:document.documentElement.scrollWidth,theme:document.documentElement.dataset.theme})`,
    );
    assert(size.scroll <= size.width, "Panel overflow");
    assert.equal(size.theme, dark ? "dark" : "light");
    return size;
  };
  console.log("Panel", await geometry(), await page.evaluate("navigator.userAgent"));
  await has("Usar outro código");
  await has(origin);
  await picture("01-conectar");
  if (manual) {
    await click("Usar outro código");
    await enter("#pairing", code);
  } else assert(!(await evaluate<boolean>("!!document.querySelector('input')")));
  console.log(manual ? "Manual pairing" : "No-copy pairing from the owner’s Devices dialog");
  await click("Conectar");
  await has("Navegador conectado");
  const agent = page.getByRole("switch", { name: "Dev", exact: true });
  await agent.waitFor();
  assert.equal(await agent.getAttribute("aria-checked"), "false");
  await agent.click();
  await geometry();
  await picture("02-permissao");
  await button("Salvar").click();
  await has("Posso abrir um site para você.");
  await picture("02-pronto");
  assert(!(await panel.evaluate<boolean>("!!document.querySelector('textarea')")));
  await button("Meu navegador").waitFor();
  console.log("Paired and explicitly granted Dev");
  await openFromChat(ctx, panel, t);
  await personalLayout(ctx, panel, site);
  const work = await ctx.newPage();
  await work.goto(site);
  await work.bringToFront();
  toolbar();
  await has("Compartilhar esta aba");
  await picture("02-escolher");
  await click("Compartilhar esta aba");
  await has("Parar de compartilhar");
  await work.locator("html > div").waitFor();
  await geometry();
  const sharedGroup = await agentGroup(sw, 1);
  await picture("03-compartilhada");
  const opening = ctx.waitForEvent("page", { timeout: 10000 });
  await click("Conversar no app");
  const dm = await opening;
  dm.setDefaultTimeout(12000);
  await dm.waitForURL(`${origin}/org/${orgId}/dm/agent/${t.agentId}`);
  const composer = dm.locator(".ac-composer textarea:visible").first();
  const tell = async (text: string, stayInApp = false) => {
    await dm.bringToFront();
    await composer.fill(text);
    await composer.press("Enter");
    await dm.locator(".channel__messages .ac-msg").filter({ hasText: text }).last().waitFor();
    if (!stayInApp) await work.bringToFront();
  };
  const approval = async (label: string) => {
    await has("Permitir uma vez");
    await has(label);
    await geometry();
  };
  const allow = () => click("Permitir uma vez");
  const answer = async (text: string) => {
    await dm.bringToFront();
    await dm.locator(".channel__messages .ac-msg").filter({ hasText: text }).last().waitFor();
    if (model.error) throw model.error;
    await work.bringToFront();
    console.log("DM", text);
  };
  const reveal = async () => {
    await has("Ver aba");
    assert(await dm.evaluate("document.visibilityState==='visible'"));
    await click("Ver aba");
    await until(() => work.evaluate<boolean>("document.visibilityState==='visible'"), "the requested tab in front");
  };
  // Inspect the painted cursor in the extension's own world. The underlying control must still receive pointer events.
  const cursor = async (target: "button" | "input" | "hidden" | "typing") => {
    const tabId = await sw.evaluate<number>(
      `chrome.tabs.query({active:true,lastFocusedWindow:true}).then(([tab])=>tab.id)`,
    );
    const read = () =>
      sw.evaluate<string>(`chrome.scripting.executeScript({
      target:{tabId:${tabId}}, func:()=>{
        const root = chrome.dom.openOrClosedShadowRoot(document.querySelector("html > div"));
        const arrow = root.querySelector(".brw-cur__arrow");
        if (!arrow.getClientRects().length) return "hidden";
        if (root.querySelector(".brw-cur__who b").textContent !== "Dev") return "wrong agent";
        if (${target === "typing"} && root.querySelector(".brw-cur__mark.is-caret")) return "typing";
        const {x,y} = arrow.getBoundingClientRect();
        return document.elementFromPoint(x,y)?.localName;
      }
    }).then(([r])=>r.result)`);
    await until(async () => (await read()) === target, `agent cursor: ${target}`);
  };
  const personal = await addPersonalTab(ctx, sw, site, sharedGroup.id);
  const initial = { ...t.traffic };
  const task = "Revisar a proposta";
  const done = "Adicionei “Revisar a proposta” à lista de hoje e conferi que ela aparece em Projetos.";
  model.plan(
    [
      { action: "devices", thinkMs: process.env.EXTENSION_SHOTS ? 1600 : 500 },
      { action: "tabs" },
      { action: "read" },
      { action: "fill", label: "Nova tarefa", text: task },
      { action: "read", thinkMs: 550 },
      { action: "click", label: "Adicionar" },
      { action: "read", thinkMs: 550 },
    ],
    done,
  );
  await tell("Adicione “Revisar a proposta” à lista de hoje na aba que compartilhei.", true);
  await picture("04-pedido");
  await reveal();
  await until(async () => (await work.locator("input").inputValue()) === task, "autonomous fill");
  await cursor("input");
  await has("Trabalhando na aba");
  await picture("04-preencher", 0);
  // The form moves when the list grows. Check the pointer while the button is still at the click location.
  await cursor("button");
  await picture("05-adicionar", 0);
  await work.getByText(task, { exact: false }).waitFor();
  await answer(done);
  assert.equal(model.results.length, 7);
  assert.equal(await personal.locator("html > div").count(), 0);
  await personal.close();
  assert.deepEqual(await agentGroup(sw, 1), sharedGroup);
  console.log("A personal tab added to the native group remained invisible to the agent");
  assert(model.results.at(-1)?.content.includes(task));
  await geometry();
  await picture("06-concluida");
  await dm.bringToFront();
  await picture("06-resposta-app");
  await work.bringToFront();
  console.log("Created the task through a real browser form");

  assert.equal(await reviews(), 0);
  assert.equal(t.traffic.answer - initial.answer, 6);
  assert(t.traffic.status - initial.status < 6, "Routine actions must not each require a status refresh");
  console.log("No extension prompts for the task");

  const received = "Capturei a lista de hoje.";
  model.plan([{ action: "tabs" }, { action: "screenshot" }], received);
  await tell("Mostre uma captura da aba compartilhada.", true);
  await until(async () => model.results.length === 2, "screenshot delivery");
  await answer(received);
  assert.equal(model.results.at(-1)?.images?.length, 1);
  assert.equal(await reviews(), 0);
  console.log("Captured the shared tab without a separate approval");

  // Delay delivery of the actual browser capture so both tab switches occur between the document checks.
  await sw.evaluate(`(() => {
    const capture = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
    chrome.tabs.captureVisibleTab = async (...args) => {
      chrome.tabs.captureVisibleTab = capture;
      const image = await capture(...args);
      await new Promise(resolve => { globalThis.releaseImage = resolve; setTimeout(resolve, 6000); });
      delete globalThis.releaseImage;
      return image;
    };
  })()`);
  const interrupted = "Descartei a imagem após a troca de aba.";
  model.plan([{ action: "tabs" }, { action: "screenshot" }], interrupted);
  await tell("Teste a captura enquanto troco de aba.");
  await until(() => sw.evaluate<boolean>("!!globalThis.releaseImage"), "pending screenshot");
  await dm.bringToFront();
  await work.bringToFront();
  await sw.evaluate("globalThis.releaseImage()");
  await answer(interrupted);
  assert(model.results.at(-1)?.isError);
  assert(!model.results.at(-1)?.images?.length);
  assert.equal(await reviews(), 0);
  console.log("Switching away and back during capture discarded the image");

  const another = "Preparar a apresentação";
  const background = "Adicionei e conferi a segunda tarefa.";
  model.plan(
    [
      { action: "tabs" },
      { action: "read" },
      { action: "fill", label: "Nova tarefa", text: another },
      { action: "read" },
      { action: "click", label: "Adicionar" },
      { action: "read" },
    ],
    background,
  );
  await tell("Adicione “Preparar a apresentação” enquanto continuo no app.", true);
  await dm.locator(".channel__messages .ac-msg").filter({ hasText: background }).last().waitFor();
  assert(await dm.evaluate("document.visibilityState==='visible'"));
  assert.equal(model.results.length, 6);
  assert(model.results.at(-1)?.content.includes(another));
  assert.equal(await work.getByRole("listitem").filter({ hasText: another }).count(), 1);
  assert.equal(await reviews(), 0);
  console.log("Completed the request while the person stayed in the app");

  const navigated = "Continuei no mesmo site.";
  model.plan([{ action: "tabs" }, { action: "navigate", url: `${site}/agenda` }, { action: "read" }], navigated);
  await tell("Abra a agenda na mesma aba.", true);
  await answer(navigated);
  assert.equal(work.url(), `${site}/agenda`);
  assert.deepEqual(await agentGroup(sw, 1), sharedGroup);
  assert.equal(model.results.length, 3);
  assert(!model.results.some((r) => r.isError));
  assert.equal(await reviews(), 0);
  console.log("Same-origin navigation stayed in the original toolbar grant");

  // The agent's own click leads the tab to another site: the grant follows it there, with no question.
  const partner = `${other}/parceiro`;
  await work.evaluate(
    `document.querySelector("main").insertAdjacentHTML("beforeend",'<p><a href="${partner}">Ver parceiro</a></p>')`,
  );
  const followed = "Abri a página do parceiro na mesma aba.";
  model.plan(
    [{ action: "tabs" }, { action: "read" }, { action: "click", label: "Ver parceiro" }, { action: "read" }],
    followed,
  );
  await tell("Abra a página do parceiro.", true);
  await answer(followed);
  assert.equal(work.url(), partner);
  assert(!model.results.some((r) => r.isError));
  assert(model.results.at(-1)?.content.includes(`"site":"${other}"`));
  assert.equal(await reviews(), 0);
  await agentGroup(sw, 1);
  await has(new URL(other).host);
  await picture("06-outro-site");
  console.log("The grant followed the agent's link to another site without a question");

  // The person's own navigation to another site still ends the sharing. Share the tab again for what follows.
  await work.goto(`${site}/agenda`);
  await work.locator("html > div").waitFor({ state: "detached" });
  await until(async () => (await groups(sw)).length === 0, "end the sharing on the person's own navigation");
  toolbar();
  await click("Compartilhar esta aba");
  await work.locator("html > div").waitFor();
  await agentGroup(sw, 1);
  console.log("The person's own navigation to another site ended the sharing");

  const addCritical = () =>
    work.evaluate(`(()=>{
    const section=document.createElement("form");
    section.id="billing";
    section.innerHTML='<label>Valor<input name="amount" value="120,00"></label><button>Pagar R$ 120,00</button>';
    section.onsubmit=e=>{e.preventDefault();section.dataset.done="yes"};
    document.querySelector('main').append(section);
  })()`);
  await addCritical();
  const pay = (reply = "A operação foi interrompida.") =>
    model.plan([{ action: "tabs" }, { action: "read" }, { action: "click", label: "Pagar R$ 120,00" }], reply);
  const denied = "Parei antes de confirmar o pagamento.";
  model.plan([{ action: "tabs" }, { action: "read" }, { action: "press", label: "Valor", key: "Enter" }], denied);
  await tell("Teste a confirmação do formulário de pagamento com Enter.", true);
  await approval("Confirmar uma transação?");
  await has("Pagar R$ 120,00");
  await reveal();
  await picture("07-seguranca");
  await click("Negar");
  await answer(denied);
  await cursor("hidden");
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("#billing").getAttribute("data-done"), null);
  assert.equal(await reviews(), 1);
  console.log("Denying an implicit form payment prevented submission");

  pay();
  await tell("Confira o botão de pagamento da página de teste.");
  await approval("Confirmar uma transação?");
  await work.evaluate(
    "document.querySelector('#billing button').replaceWith(document.querySelector('#billing button').cloneNode(true))",
  );
  await allow();
  await answer("A operação foi interrompida.");
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("#billing").getAttribute("data-done"), null);
  console.log("A replaced control could not use the approval");

  const changed = "O valor mudou, então parei.";
  pay(changed);
  await tell("Verifique o valor do formulário de teste.");
  await approval("Confirmar uma transação?");
  await work.locator("#billing input").fill("240,00");
  await allow();
  await answer(changed);
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("#billing").getAttribute("data-done"), null);
  console.log("Changing the amount invalidated approval even with the original button");

  await work.evaluate("document.querySelector('#billing button').textContent='OK'");
  const flagged = "Confirmei a alteração no formulário de teste.";
  model.plan([{ action: "tabs" }, { action: "read" }, { action: "click", label: "OK", risk: "access" }], flagged);
  await tell("Teste uma ação crítica com um rótulo genérico.");
  await approval("Permitir alteração de acesso?");
  assert.equal(await work.locator("#billing").getAttribute("data-done"), null);
  await allow();
  await answer(flagged);
  assert.equal(await work.locator("#billing").getAttribute("data-done"), "yes");
  assert.equal(await reviews(), 4);
  await work.evaluate("document.querySelector('#billing').remove()");
  console.log("An explicit risk on a generic control asked only once");

  await work.evaluate(
    `document.body.insertAdjacentHTML("beforeend",'<input type="password" value="private-example" aria-label="private-label"><label>Anotação<textarea>private-note</textarea><span data-private>private-only</span></label>')`,
  );
  const blocked = "Essa página tem campos privados. A captura foi bloqueada.";
  model.plan([{ action: "tabs" }, { action: "read" }, { action: "screenshot" }], blocked);
  await tell("Confira se posso capturar a página com esse formulário.");
  await answer(blocked);
  assert(!model.results[1]?.content.includes("private-"));
  assert(model.results[2]?.isError);
  assert(!model.results[2]?.images?.length);
  console.log("Secret values and private controls stayed out of the result");
  await work.evaluate(
    "document.querySelectorAll('input[type=password],textarea,[data-private]').forEach(el=>el.remove())",
  );

  await addCritical();
  const moved = "A página mudou antes da confirmação.";
  pay(moved);
  await tell("Confira a operação antes de mudar de página.");
  await approval("Confirmar uma transação?");
  await work.goto(`${site}/reload`);
  await answer(moved);
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("input").inputValue(), "");
  await work.locator("html > div").waitFor();
  await cursor("hidden");
  console.log("Changing the document canceled the pending action and removed the cursor");

  // Interrupt an autonomous fill during the cursor's glide, before the worker commits it.
  const paused = "Controle devolvido.";
  model.plan(
    [{ action: "tabs" }, { action: "read" }, { action: "fill", label: "Nova tarefa", text: "Não executar" }],
    paused,
  );
  await tell("Comece outra tarefa na lista.");
  await cursor("typing");
  await work.locator("html > div").click();
  await has("Retomar");
  await answer(paused);
  assert.equal(model.results.length, 3);
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("input").inputValue(), "");
  await geometry();
  assert.deepEqual(await groups(sw), []);
  await picture("08-controle");
  await click("Retomar");
  await has("Compartilhar esta aba");
  console.log("Takeover canceled the autonomous action and stopped sharing");

  const beforeSite = await reviews();
  const selected = "Escolhi Equipe na nova aba.";
  model.plan(
    [
      { action: "open", url: `${site}/new` },
      { action: "navigate", url: `${site}/next` },
      { action: "focus" },
      { action: "scroll", pixels: 100 },
      { action: "read" },
      { action: "select", label: "Área", text: "Equipe" },
      { action: "read" },
      { action: "press", label: "Nova tarefa", key: "Tab" },
    ],
    selected,
  );
  const opened = ctx.waitForEvent("page", { timeout: 9000 });
  await tell("Abra outra aba da lista e selecione Equipe.");
  const newTab = await opened;
  await until(async () => model.results.length === 8 || !!model.results.at(-1)?.isError, "autonomous tab actions");
  assert(!model.results.some((result) => result.isError));
  assert.equal(await newTab.locator("select").inputValue(), "Equipe");
  assert(model.results[3]?.content.includes("Scrolled to 100."));
  assert(await newTab.evaluate("document.activeElement===document.querySelector('select')"));
  await answer(selected);
  await agentGroup(sw, 1);
  const closed = "Fechei a aba que abri.";
  model.plan([{ action: "tabs" }, { action: "close" }], closed);
  await tell("Feche só a aba nova.");
  await answer(closed);
  assert(newTab.isClosed() && !work.isClosed());
  assert.deepEqual(await groups(sw), []);
  assert.equal(await reviews(), beforeSite);
  assert(await sw.evaluate<boolean>("chrome.permissions.contains({origins:['<all_urls>']})"));
  console.log("Opened, navigated, focused, scrolled, selected, pressed and closed a new tab with no question");

  await click("Configurações do navegador");
  await has("Atividade recente");
  assert(!(await panel.text()).includes("Fechar a aba"));
  await click("Atividade recente");
  await has("Fechar a aba");
  assert.equal(await evaluate<number>("document.querySelectorAll('details[open] li time[datetime]').length"), 5);
  await geometry();
  await click("Voltar");
  console.log("Recent activity expanded to the last five actions with timestamps");

  // The person keeps the extension to the app and a site of their own in the browser's settings. Only a site outside
  // asks, with how to stop the question. The browser keeps the site allowed there, like the person's own: the
  // extension cannot take back a site its manifest asks for.
  const extensionId = new URL(sw.url()).host;
  const app = `${new URL(origin).protocol}//${new URL(origin).hostname}/*`;
  const theirs = "https://mine.example.com/*";
  const granted = async () => (await sw.evaluate<string[]>("chrome.permissions.getAll().then(p => p.origins)")).sort();
  const extensions = await ctx.newPage();
  await extensions.goto(`chrome://extensions/?id=${extensionId}`);
  const siteAccess = (script: string) =>
    extensions.evaluate(`(async (id) => { const api = chrome.developerPrivate; ${script} })("${extensionId}")`);
  await siteAccess(`await api.updateExtensionConfiguration({ extensionId: id, hostAccess: "ON_SPECIFIC_SITES" });
    await api.addHostPermission(id, "${app}");
    await api.addHostPermission(id, "${theirs}");`);
  await until(
    async () => JSON.stringify(await granted()) === JSON.stringify([app, theirs].sort()),
    "the person's sites",
  );
  await picture("11-sites-da-pessoa");
  await work.bringToFront();
  const limited = "Abri a agenda com o acesso que você deu.";
  model.plan([{ action: "open", url: `${site}/agenda` }], limited);
  const beforeLimited = await reviews();
  const agenda = ctx.waitForEvent("page", { timeout: 20000 });
  await tell("Abra a agenda numa aba nova.");
  await has("Permitir acesso a este site?");
  await has("Para não perguntar mais, permita a extensão em todos os sites nos detalhes dela.");
  assert(!(await panel.text()).includes("Acesso negado"));
  await geometry();
  await picture("11-site-fora");
  await click("Permitir acesso");
  await allowHost();
  await agenda;
  await answer(limited);
  assert.equal(await reviews(), beforeLimited + 1);
  const lent = `${new URL(site).protocol}//${new URL(site).hostname}/*`;
  assert((await granted()).includes(lent));
  const closedLimited = "Fechei a agenda.";
  model.plan([{ action: "tabs" }, { action: "close" }], closedLimited);
  await tell("Feche a agenda.");
  await answer(closedLimited);
  assert.deepEqual(await granted(), [app, lent, theirs].sort());
  console.log("With sites limited in the browser, only a site outside asked, and the person's own sites stayed");
  await siteAccess(`await api.updateExtensionConfiguration({ extensionId: id, hostAccess: "ON_ALL_SITES" });`);
  await until(async () => (await granted()).includes("<all_urls>"), "every site again");
  await extensions.close();

  await work.bringToFront();
  toolbar();
  await click("Compartilhar esta aba");
  await work.locator("html > div").waitFor();
  await addCritical();
  pay();
  await tell("Prepare a operação antes de eu retirar o acesso.");
  await approval("Confirmar uma transação?");
  await page.bringToFront();
  await button("Meu navegador").click();
  await agent.click();
  await button("Salvar").click();
  await has("Navegador conectado");
  assert(!(await panel.text()).includes("Permitir uma vez"));
  await work.locator("html > div").waitFor({ state: "detached" });
  assert.equal(await work.locator("#billing").getAttribute("data-done"), null);
  await until(async () => model.results.at(-1)?.isError, "agent grant revoked");
  assert.deepEqual(await groups(sw), []);
  console.log("Revoking the agent in Devices canceled the live request");

  await button("Meu navegador").click();
  await button("Remover").click();
  await button("Remover").click();
  await has("Este navegador foi desconectado");
  await geometry();
  await picture("09-desconectado");
  const local = await sw.evaluate<{ credential?: unknown }>("chrome.storage.local.get('credential')");
  assert(!local.credential);
  // Every site stays with the installation, which acts on nothing without a credential.
  assert(await sw.evaluate<boolean>("chrome.permissions.contains({origins:['<all_urls>']})"));
  console.log("Device requests", JSON.stringify(t.traffic));
  assert.equal(t.traffic.limited, 0, "The real device rate limit must cover the full sequence");
  assert.deepEqual(log, []);
  console.log("Disconnected and cleared the credential");
} catch (error) {
  await picture("failure");
  console.error(
    "App",
    page.url(),
    (
      await page
        .locator("body")
        .innerText()
        .catch(() => "")
    )
      .slice(-590)
      .replace(/acbp_[\w-]+/g, "…"),
  );
  console.error("Panel", await panel?.text().catch(() => ""), log, model.error);
  for (const tab of ctx.pages())
    if (tab.url().includes("/dm/"))
      console.error(
        "Conversation",
        (
          await tab
            .locator("body")
            .innerText()
            .catch(() => "")
        ).slice(-500),
      );
  throw error;
} finally {
  await ctx.close();
  await t.close();
}
