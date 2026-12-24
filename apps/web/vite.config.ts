import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, normalizePath } from "vite";
import { compileCache } from "./vite-compile-cache.ts";
import { preloadLocale } from "./vite-locale-preload.ts";
import { workspaceChunks } from "./vite-workspace-chunks.ts";
import { preloadWorkspaceFiles } from "./vite-workspace-preload.ts";

const page = (file: string) => normalizePath(fileURLToPath(new URL(file, import.meta.url)));
const standalone = {
  publicDrive: page("./public-drive.html"),
  screen: page("./screen.html"),
  terminal: page("./terminal.html"),
  wikiMap: page("./wiki-map.html"),
};

/**
 * The camera background's segmentation runtime (src/calls/backgrounds.ts): its loader and WebAssembly under fixed
 * names in one folder, as the runtime asks for them, served by this server instead of a third party's CDN. Only the
 * SIMD build: a browser without WebAssembly SIMD gets no backgrounds.
 */
const SEGMENTER_FILES = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"];
const segmenterPackage = dirname(createRequire(import.meta.url).resolve("#segmenter-runtime"));
const segmenterRuntime = () => join(segmenterPackage, "wasm");
/** Versioned: everything under /assets is cached for good. */
const SEGMENTER_DIR = `assets/segmenter-${JSON.parse(readFileSync(join(segmenterPackage, "package.json"), "utf8")).version}`;

// React Compiler: components and hooks are memoized at build time (what doesn't follow the rules of
// React is left as written; `"use no memo"` opts a file out).
const compiler = babel({ presets: [reactCompilerPreset()] });
/** A folder of compiled files from an earlier build. CI's checks alone set it, never a build that ships. */
const compiled = process.env.REACT_COMPILER_CACHE;

// In development the web app runs on Vite (port 5173) and proxies /api,
// including the WebSocket at /api/ws, to the server (port 3000). In
// production the server serves the built files itself (WEB_DIR), so one
// process serves the API, the WebSocket and the app.
export default defineConfig({
  // The locale loader reads each JSON dictionary through its default export. Skip an extra export per section.
  json: { namedExports: false },
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    compiled ? compileCache(compiler, compiled) : compiler,
    preloadLocale(),
    preloadWorkspaceFiles(),
    {
      name: "agentes-segmenter",
      configureServer(server) {
        server.middlewares.use(`/${SEGMENTER_DIR}/`, (req, res, next) => {
          const name = req.url?.split("?")[0]?.replace(/^\//, "") ?? "";
          if (!SEGMENTER_FILES.includes(name)) return next();
          res.setHeader("content-type", name.endsWith(".wasm") ? "application/wasm" : "text/javascript");
          res.end(readFileSync(join(segmenterRuntime(), name)));
        });
      },
      generateBundle() {
        for (const name of SEGMENTER_FILES)
          this.emitFile({
            type: "asset",
            fileName: `${SEGMENTER_DIR}/${name}`,
            source: readFileSync(join(segmenterRuntime(), name)),
          });
      },
    },
    // When this build was made, on its pages: a later build's `agentes-oldest-good` (index.html) is compared with it.
    {
      name: "agentes-build",
      transformIndexHtml: () => [
        { tag: "meta", attrs: { name: "agentes-build", content: new Date().toISOString() }, injectTo: "head" },
      ],
    },
  ],
  define: { __SEGMENTER_DIR__: JSON.stringify(`/${SEGMENTER_DIR}`) },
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
  // `wiki-map.html`: the wiki's map views for the phone app, drawn from the scene the app sends it.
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
