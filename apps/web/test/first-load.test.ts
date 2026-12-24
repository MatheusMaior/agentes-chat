import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "../src");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
const SOURCES = files(SRC).map((f) => ({ path: relative(SRC, f), code: readFileSync(f, "utf8") }));

test("the onboarding's import of other agent apps loads when asked for, never with the onboarding's first screens", () => {
  // "Bring from another app" on the work step opens the import's dialog: only the page's `lazy(() => import(…))` reaches
  // it.
  const page = SOURCES.find((s) => s.path === "pages/OnboardingPage.tsx")?.code ?? "";
  expect(page).toContain('import("@/components/new-agent/ImportAgentsDialog")');
  // Types alone from the import's modules: their readers (every app's parser, the archive reader) stay behind.
  const heavy =
    /^import (?!type )[^;]*from "[^"]*\/(?:ImportFlow|ImportSheet|ImportAgentsDialog|import|import-flow|import\/[\w-]+)";/gm;
  for (const path of ["pages/OnboardingPage.tsx", "pages/MemberOnboardingPage.tsx"]) {
    const code = SOURCES.find((s) => s.path === path)?.code ?? "";
    expect({ path, heavy: code.match(heavy) }).toEqual({ path, heavy: null });
  }
  for (const step of ["AreaStep", "AgentStep", "AskStep", "HireStep", "AiStep", "CelebrateStep", "Shell"]) {
    const code = SOURCES.find((s) => s.path === `pages/onboarding/${step}.tsx`)?.code;
    // Every step listed is there: one renamed or gone is said here, never passed over as empty.
    expect({ step, found: code !== undefined }).toEqual({ step, found: true });
    expect({ step, heavy: code?.match(heavy) ?? null }).toEqual({ step, heavy: null });
  }
});
