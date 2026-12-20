/**
 * Real inbox against the built SPA, the application server and a fresh PGlite database.
 * bun run --cwd apps/web build && bun run check:inbox [--shots <dir>]
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxServer, seedInbox } from "../apps/server/test/inbox-seed";
import { findChrome, launch } from "./geometry/check";
import { openTab, SIZES } from "./geometry/shifts";

const web = join(import.meta.dir, "../apps/web/dist");
const origin = "http://localhost:3987";
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : undefined;
assert(await Bun.file(join(web, "index.html")).exists(), "Build apps/web before running check:inbox");

const t = await inboxServer(web, origin);
const server = Bun.serve({
  port: 3987,
  hostname: "127.0.0.1",
  fetch: (req, srv) => t.realtime.fetch(req, srv, (r) => t.app.fetch(r)),
  websocket: t.realtime.websocket,
});
const profile = mkdtempSync(join(tmpdir(), "inbox-e2e-"));
try {
  const { orgId, cookie, api } = await seedInbox(t, origin);
  const url = `${origin}/org/${orgId}/notifications`;
  const counts = async () => {
    const res = await api("/notifications/count");
    assert.equal(res.status, 200);
    return (await res.json()) as { waiting: number; unread: number };
  };
  const before = await counts();
  assert.equal(before.waiting, 3);
  const browser = await launch(findChrome(), profile);
  try {
    // Check the narrow route first so both sizes see the same open question.
    for (const size of [...SIZES].reverse()) {
      const tab = await openTab(browser, size, { origin, cookies: cookie });
      const check = async () => {
        const visible = (selector: string) =>
          tab.run<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`);
        const click = async (selector: string) => {
          assert(await visible(selector), `Missing visible control ${selector}`);
          await tab.run(`document.querySelector(${JSON.stringify(selector)}).click()`);
          await tab.settle();
        };
        const shot = async (name: string) => {
          if (shots) await tab.shot(join(shots, `${size.name}-${name}.png`));
        };
        const open = async () => {
          await tab.navigate(url);
          await tab.settle();
          assert(await visible(".ib-summary"));
          assert.equal(await visible(".ib-brief"), !size.mobile);
          if (size.mobile) {
            await shot("list");
            await click(".ib-summary");
          }
          assert.equal(await visible(".ib-list"), !size.mobile);
          assert(await visible(".ib-brief"));
        };
        tab.at("open summary");
        await open();
        assert.deepEqual(await counts(), before, "Opening the summary must not read anything");
        assert.equal(await tab.run("document.querySelectorAll('.ib-brief__request').length"), 3);
        assert.equal(await tab.run("document.querySelectorAll('.ib-brief__row').length"), 6);
        await shot("summary");
        if (size.mobile) {
          await click(".ib-brief .ib-read__back");
          assert(await visible(".ib-list"));
          assert.equal(await visible(".ib-read"), false);
          return;
        }
        tab.at("review and answer");
        await click(".ib-brief__cover button");
        assert(await visible(".ib-read .rq__choices"));
        assert.equal((await counts()).waiting, 3);
        await shot("question");
        await click(".ib-read .rq__choices button");
        await t.drain();
        assert.equal((await counts()).waiting, 2);
        tab.at("reload inbox");
        await open();
        assert.equal(await tab.run("document.querySelectorAll('.ib-brief__request').length"), 2);
        assert.equal(
          await tab.run("document.querySelector('.ib-brief').innerText.includes('Quem recebe o convite do Aurora?')"),
          false,
        );
        await shot("after-reload");
      };
      try {
        await tab.guard(check());
      } finally {
        await tab.close();
      }
    }
  } finally {
    browser.close();
    // Chrome can still write its cache until the process exits.
    await browser.exited;
  }
} finally {
  server.stop(true);
  await t.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log("Inbox E2E passed");
