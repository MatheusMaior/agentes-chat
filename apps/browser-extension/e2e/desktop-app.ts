import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixture } from "./fixture";
import { launch, sessionCookies } from "./launch";
import { picture, sidePanel } from "./panel";

/**
 * A server of one's own, used through the desktop app: its owner is signed in there and not in the browser that gets
 * the extension (ADR 0303, addendum of 2026-12-22). The desktop app's window is a browser that says it is one, as the
 * app's window does to the site, and keeps the address it would open in the person's browser. Whether the installed app
 * then takes a link back is its own test (deep_link.rs).
 */
const t = await fixture();
const { origin, orgId, agentId, site } = t;
const desktop = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
const ctx = await launch();
const shots = process.env.EXTENSION_SHOTS;
/** A page of the headless browser, which no picture of the screen shows. */
const photo = async (view: Page, name: string) => {
  if (!shots) return;
  await Bun.sleep(900);
  await view.screenshot({ path: join(shots, `${name}.png`) });
};
const appLink = (href: string | null) => {
  const link = new URL(href ?? "");
  assert.equal(`${link.protocol}//${link.host}${link.pathname}`, "agenteschat://desktop/signed-in");
  return Object.fromEntries(link.searchParams);
};
try {
  // From the extension: it only has to know which server is theirs.
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.setDefaultTimeout(9_000);
  await page.goto(site);
  const first = await sidePanel(ctx, page);
  const type = async (text: string) => {
    await first.evaluate("document.querySelector('#pairing')?.select()");
    await first.enter("#pairing", text);
  };
  const disabled = () => first.evaluate<boolean>("document.querySelector('button[type=submit]').disabled");
  await first.has("Onde você usa o agentes.chat?");
  await picture("20-onde");
  await first.click("No meu servidor");
  assert(await disabled());
  await type("ABCD-EFGH");
  await first.click("Continuar");
  await first.has("Este código é para entrar na sua conta em outro dispositivo.");
  await picture("21-codigo-de-entrar");
  await type("http://192.0.2.10:3000");
  await first.click("Continuar");
  await first.has("A extensão precisa do seu servidor num endereço https.");
  await type(new URL(origin).host);
  await first.has(origin);
  await picture("22-meu-servidor");
  const asking = ctx.waitForEvent("page", { timeout: 10_000 });
  await first.click("Continuar");
  const ask = await asking;
  await ask.getByRole("heading", { name: "Continue no app" }).waitFor();
  assert.deepEqual(appLink(await ask.getByRole("link", { name: "Abrir o app" }).getAttribute("href")), {
    server: origin,
    open: "browser",
  });
  assert.equal(await ask.getByRole("textbox").count(), 0, "Never a sign-in form");
  await first.has("Continue na página ao lado.");
  await picture("23-continue-no-app");
  console.log("The extension finds the way with the server's address alone, for someone signed in to the app only");
  // The next click opens the panel by itself.
  await first.evaluate("window.close()").catch(() => {});

  // The app, on what that link opens.
  const app = await desktop.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 860 } });
  await app.addCookies(sessionCookies(t.owner.cookie(), origin));
  // main_window.rs hands this path to the person's browser, and the window stays where it is.
  await app.addInitScript({
    content: `window.__agentesDesktop = { platform: "macos", signedInLink: true };
      window.opened = [];
      navigation.addEventListener("navigate", (e) => {
        if (new URL(e.destination.url).pathname !== "/desktop/sign-in") return;
        e.preventDefault();
        window.opened.push(e.destination.url);
      });`,
  });
  const own = await app.newPage();
  own.setDefaultTimeout(9_000);
  const button = (name: string) => own.getByRole("button", { name, exact: true });
  await own.goto(`${origin}/?open=browser`);
  // Every agent starts on. This person leaves one.
  assert.equal(await own.getByRole("switch", { name: "Dev", exact: true }).getAttribute("aria-checked"), "true");
  await own.getByRole("switch", { name: "Lodi", exact: true }).click();
  await photo(own, "24-app-agentes");
  await button("Continuar no navegador").click();
  await button("Abrir de novo").waitFor();
  const address = await own.evaluate<string>("window.opened.join()");
  assert(address.startsWith(`${origin}/desktop/sign-in#`));
  await photo(own, "25-app-navegador");
  console.log("The app asks for the agents, and opens the browser");

  // A browser with no extension yet.
  const bare = await (await desktop.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 860 } })).newPage();
  await bare.goto(address);
  await bare.getByRole("link", { name: "Adicionar ao Chrome" }).waitFor();
  assert.equal(bare.url(), `${origin}/connect/browser`, "The code leaves the address bar at once");
  await photo(bare, "26-instalar");
  await bare.close();

  // The one with it.
  await ask.goto(address);
  const connect = ask.getByRole("button", { name: "Conectar", exact: true });
  await connect.waitFor();
  await picture("27-conectar");
  const panel = await sidePanel(ctx, ask, () => connect.click());
  const { has, click } = panel;
  await has(origin);
  await ask.getByRole("heading", { name: "Confirme na extensão" }).waitFor();
  await picture("28-confirme");
  await click("Conectar");
  await ask.getByRole("heading", { name: "Navegador conectado" }).waitFor();
  assert.deepEqual(appLink(await ask.getByRole("link", { name: "Abrir o app" }).getAttribute("href")), {
    server: origin,
    org: orgId,
    agent: agentId,
  });
  await picture("29-conectado");
  await own.getByRole("status").filter({ hasText: "Navegador conectado" }).waitFor();
  await photo(own, "30-app-conectado");
  console.log("One click on the page and one in the extension, with nothing to copy and nothing left to choose");

  await page.bringToFront();
  await click("Compartilhar esta aba");
  await has("Parar de compartilhar");
  const opening = ctx.waitForEvent("page", { timeout: 10_000 });
  await click("Conversar no app");
  const back = await opening;
  await back.getByRole("link", { name: "Abrir o app" }).waitFor();
  const url = new URL(back.url());
  assert.equal(`${url.origin}${url.pathname}`, `${origin}/desktop/back`);
  assert.deepEqual(appLink(decodeURIComponent(url.hash.slice(1))), { server: origin, org: orgId, agent: agentId });
  assert.equal(
    await back.getByRole("link", { name: "Abrir neste navegador" }).getAttribute("href"),
    `/org/${orgId}/dm/agent/${agentId}`,
  );
  assert.equal(await back.getByRole("textbox").count(), 0, "Never a sign-in form");
  await picture("31-voltar-ao-app");
  console.log("Ask in the app goes to the desktop app, not to a web sign-in");
} catch (error) {
  await picture("failure");
  throw error;
} finally {
  await ctx.close();
  await desktop.close();
  await t.close();
}
