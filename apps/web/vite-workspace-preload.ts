import type { Plugin } from "vite";

/** Where index.html's inline script takes the workspace's files: empty in development, where it preloads nothing. */
export const WORKSPACE_FILES = "/* WORKSPACE_FILES */ {}";

/** What opens on a workspace's address: its frame, then a channel's or a direct message's page. */
const PAGES = {
  org: /\/routes\/org\.\$orgId\.tsx(?:\?.*)?$/,
  c: /\/pages\/ChannelPage\.tsx$/,
  dm: /\/pages\/DmPage\.tsx$/,
};

interface Chunk {
  type: string;
  fileName: string;
  isDynamicEntry?: boolean;
  facadeModuleId?: string | null;
  imports?: string[];
  viteMetadata?: { importedCss: Set<string> };
}

/** Each page's scripts and styles that `html` doesn't already load; a conversation's leave out the frame's too. */
export function workspaceFiles(html: string, bundle: Record<string, unknown>): Record<keyof typeof PAGES, string[]> {
  const chunks = Object.values(bundle as Record<string, Chunk>).filter((out) => out.type === "chunk");
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const filesOf = (page: RegExp, there: (file: string) => boolean) => {
    const names = new Set(
      chunks.filter((c) => c.isDynamicEntry && page.test(c.facadeModuleId ?? "")).map((c) => c.fileName),
    );
    const styles = new Set<string>();
    for (const name of names) {
      for (const dep of byName.get(name)?.imports ?? []) names.add(dep);
      for (const css of byName.get(name)?.viteMetadata?.importedCss ?? []) styles.add(css);
    }
    return [...names, ...styles].filter((file) => !there(file));
  };
  const org = filesOf(PAGES.org, (file) => html.includes(file));
  const there = (file: string) => html.includes(file) || org.includes(file);
  return { org, c: filesOf(PAGES.c, there), dm: filesOf(PAGES.dm, there) };
}

/**
 * Someone back in their workspace loads its files beside the app's own, not after the session's answer picks the page:
 * the built index.html gets their names, and its inline script asks for them on a workspace's address.
 */
export function preloadWorkspaceFiles(): Plugin {
  let base = "/";
  return {
    name: "agentes:preload-workspace",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!html.includes(WORKSPACE_FILES)) return html;
        const files = workspaceFiles(html, ctx.bundle ?? {});
        const at = (list: string[]) => list.map((file) => base + file);
        return html.replace(
          WORKSPACE_FILES,
          JSON.stringify({ org: at(files.org), c: at(files.c), dm: at(files.dm) }).replaceAll("$", "$$$$"),
        );
      },
    },
  };
}
