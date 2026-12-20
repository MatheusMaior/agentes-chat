import { expect, test } from "bun:test";
import { HELP, HELP_PAGES, type HelpSlug } from "@agenteschat/i18n/help";
import { createApp } from "../src/app";
import { GUIDE_SECTIONS } from "../src/routes/help-guide";

const app = createApp({ edition: "selfhost", version: "1", modules: [], pingDatabase: async () => {} });

test("the guide is public Markdown, cached an hour, and 304 to its own ETag", async () => {
  const res = await app.request("/api/help/guide.md");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
  const etag = res.headers.get("etag") ?? "";
  expect(etag).toMatch(/^"[\w-]+"$/);
  const again = await app.request("/api/help/guide.md", { headers: { "if-none-match": `W/${etag}` } });
  expect(again.status).toBe(304);
  expect(again.headers.get("etag")).toBe(etag);
  expect(await again.text()).toBe("");
  const openapi = (await (await app.request("/api/openapi.json")).json()) as { paths: Record<string, unknown> };
  expect(openapi.paths["/help/guide.md"]).toBeDefined();
});

test("the guide holds every help page with its edition, then the labels of the listed sections", async () => {
  const body = await (await app.request("/api/help/guide.md")).text();
  for (const slug of Object.keys(HELP_PAGES) as HelpSlug[]) {
    const doc = HELP.en[slug];
    expect(body).toContain(`## ${doc?.title}\n\nFor: `);
    for (const s of doc?.sections ?? []) expect(body).toContain(`### ${s.heading}\n`);
  }
  expect(body).toContain("For: agentes.chat Cloud only.");
  expect(body).toContain("For: self-hosted servers only.");
  expect(body).toContain("````\n---\nname: create-agent-package\n");
  expect(body).toContain("```json\n{\n");
  // Links a reader can open: the pages' own `/help/…` and site paths become the public docs site's.
  expect(body).not.toMatch(/\]\(\//);
  expect(body).toContain("\nshell.");
  expect(body).toContain('#### wiki.gitSync\n\nopen: "Git sync"');
  expect(body).toContain('\nconnect: "Connect and sync"');
  expect(body).toContain("#### wiki.import\n");
  const presets = body.split("#### routines.presets\n")[1]?.split("\n###")[0];
  expect(presets).toMatch(/\ndayPlan\.name: "/);
  expect(presets).toMatch(/\ndayPlan\.text: "/);
  expect(presets).not.toMatch(/\n\w+\.prompt: "/);
  expect(body).toMatch(/\nerrors\.[\w.]+: "/);
});

test("the guide's sections stay this list, and the guide stays a size an assistant reads whole", async () => {
  expect([...GUIDE_SECTIONS]).toEqual([
    "shell",
    "settings",
    "agentPage",
    "newAgent",
    "connectors",
    "routines",
    "approvals",
    "wiki",
    "team",
    "channel",
    "auth",
    "errors",
  ]);
  const body = await (await app.request("/api/help/guide.md")).text();
  // Key paths and prose run about 3.8 characters a token: 240k to 340k characters is about 60k to 90k tokens,
  // above the model's caching floor, and every answer pays for the whole guide.
  expect(body.length).toBeGreaterThan(240_000);
  expect(body.length).toBeLessThan(340_000);
});
