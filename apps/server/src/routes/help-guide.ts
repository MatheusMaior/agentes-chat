import { createHash } from "node:crypto";
import { helpPagesMarkdown } from "@agenteschat/engine";
import { en } from "@agenteschat/i18n/en";
import { leaves } from "@agenteschat/i18n/tree";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { etagMatches } from "../http/byte-range";

/**
 * The app's string sections a support reader is most often asked about, in the guide's "Where things are in the app".
 * `devices` (about 41k characters) is left out to keep the guide near 90k tokens: the computers help pages cover it.
 * So are the camera rooms' names (`agentPage.camera.scenes`, about 3k): Settings › Camera shows each with its picture.
 * And the routine templates' prompts (`routines.presets.*.prompt`, about 4k): picking a template fills the form with its
 * prompt whole, and the guide keeps each template's name and text.
 */
export const GUIDE_SECTIONS = [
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
] as const satisfies readonly (keyof typeof en)[];

const route = createRoute({
  method: "get",
  path: "/help/guide.md",
  tags: ["System"],
  summary: "The product guide, as one Markdown file",
  description:
    'Public. Every help page in English, each with the edition it speaks to, then every label of the app\'s main screens as `section.key: "Label"` lines. For a support assistant to answer from. It changes with each release. Answers 304 to a matching `If-None-Match`.',
  responses: {
    200: { description: "The guide", content: { "text/markdown": { schema: z.string() } } },
    304: { description: "Unchanged since the `ETag` sent" },
  },
});

let built: { body: string; etag: string } | undefined;

export function helpGuide() {
  if (built) return built;
  // Large groups such as wiki.import and wiki.gitSync share the screen path once instead of paying for it
  // on every line. Keep each label and its relative key so a support reader can still identify the control.
  const where = GUIDE_SECTIONS.map((section) => {
    const labels: string[] = [];
    const groups: string[] = [];
    for (const [name, group] of Object.entries(en[section])) {
      const path = `${section}.${name}`;
      const entries = leaves(group, path).filter(
        ([key]) => !key.startsWith("agentPage.camera.scenes.") && !/^routines\.presets\.\w+\.prompt$/.test(key),
      );
      if (entries.length < 20) {
        for (const [key, value] of entries) labels.push(`${key}: ${JSON.stringify(value)}`);
      } else {
        const rows = entries.map(([key, value]) => `${key.slice(path.length + 1)}: ${JSON.stringify(value)}`);
        groups.push(`#### ${path}\n\n${rows.join("\n")}`);
      }
    }
    return [`### ${section}`, labels.join("\n"), ...groups].join("\n\n");
  });
  const body = [
    "# agentes.chat guide",
    "Where people and AI agents work together. First the help pages, then where things are in the app.",
    helpPagesMarkdown(),
    "## Where things are in the app",
    'Every label on the app\'s main screens, as `section.key: "Label"`: group headings give the shared prefix of the keys below them. `{{name}}` stands for a value filled in on screen.',
    ...where,
  ].join("\n\n");
  built = { body: `${body}\n`, etag: `"${createHash("sha256").update(body).digest("base64url")}"` };
  return built;
}

export function registerHelpGuide(api: OpenAPIHono) {
  api.openapi(route, (c) => {
    const { body, etag } = helpGuide();
    const headers = { etag, "cache-control": "public, max-age=3600" };
    if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
    return c.body(body, 200, { ...headers, "content-type": "text/markdown; charset=utf-8" });
  });
}
