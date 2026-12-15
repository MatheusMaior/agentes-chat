import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, normalizePath } from "vite";
import { preloadLocale } from "./vite-locale-preload.ts";
import { workspaceChunks } from "./vite-workspace-chunks.ts";

const page = (file: string) => normalizePath(fileURLToPath(new URL(file, import.meta.url)));
const standalone = {
  publicDrive: page("./public-drive.html"),
  screen: page("./screen.html"),
  terminal: page("./terminal.html"),
};

// In development the web app runs on Vite (port 5173) and proxies /api,
// including the WebSocket at /api/ws, to the server (port 3000). In
// production the server serves the built files itself (WEB_DIR), so one
// process serves the API, the WebSocket and the app.
// React Compiler: components and hooks are memoized at build time (what doesn't follow the rules of
// React is left as written; `"use no memo"` opts a file out).
export default defineConfig({
  // The locale loader reads each JSON dictionary through its default export. Skip an extra export per section.
  json: { namedExports: false },
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    preloadLocale(),
    // When this build was made, on its pages: a later build's `agentes-oldest-good` (index.html) is compared with it.
    {
      name: "agentes-build",
      transformIndexHtml: () => [
        { tag: "meta", attrs: { name: "agentes-build", content: new Date().toISOString() }, injectTo: "head" },
      ],
    },
  ],
  // One copy of Yjs: it checks its own types with instanceof (live files, ADR 0196).
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    dedupe: ["yjs", "lib0", "y-protocols", "prosemirror-model", "prosemirror-state", "prosemirror-view"],
  },
  server: {
    port: 5173,
    proxy: { "/s/": "http://localhost:3000", "/api": { target: "http://localhost:3000", ws: true } },
  },
  // `screen.html`: the agent's screen for the phone app (ADR 0098), a small page of its own, not the web app.
  // `terminal.html`: a code session's terminal for the phone app (ADR 0215), the same way.
  build: {
    outDir: "dist",
    sourcemap: true,
    // Keep small font subsets out of the initial CSS so unicode-range can defer them until their glyphs are used.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    rollupOptions: {
      input: { main: page("./index.html"), ...standalone },
      output: {
        codeSplitting: {
          // Route declarations share their preload lists and no longer each cost a request on cold starts.
          groups: workspaceChunks(Object.values(standalone)),
        },
      },
    },
  },
});
