# agentes.chat

A Slack/Teams-style workspace where people and AI agents work together. A Bun + Hono + Drizzle server on PostgreSQL,
a Vite + React web app, an Expo phone app and a Tauri desktop app, all AGPL-3.0-only (`LICENSE`, `CONTRIBUTING.md`).

This file is for every coding agent and contributor. Claude Code reads `CLAUDE.md`, which imports this file.

## Commands

`bun run ci:local` (most of CI's checks, on this machine) · `bun test <file>` · `bun run typecheck` · `bun run lint` ·
`bun run format` · `bun run check:boundaries` · `bun run check:licenses` · `bun run db:generate <name>` ·
`bun run docs:env` · `bun run dev`

Run lint, typecheck, the tests you touched and boundaries before calling work done. Tests run on in-memory PGlite and
fakes: no Docker, no local Postgres, no `.env`, no network. Run one test file at a time (`bun test path/to/x.test.ts`);
CI runs the whole suite and is the verdict.

A test earns its place by failing on a mistake a person would suffer from. Write none that:

- checks that something you removed is still gone: delete its old tests instead (an absence under a condition, such as
  a button a member without the right isn't offered, is behaviour: test it);
- quotes the code: a line of source, a prop, a class or a stylesheet's value (counters `phone-source-reads` and
  `css-value-pins`, `apps/web/test/text-pin-ratchet.test.ts`);
- repeats a constant, what the types already prove, or another test.

## Where the rest is

- The non-negotiables (one required dependency, the edition boundary, `org_id` everywhere, the Model Gateway, env vars,
  immutable migrations) and the map of where every backend piece lives: `CLAUDE.md`, sections "Non-negotiables" and
  "Map". Read them before changing the server, the engine or a package.
- Architecture decisions: `docs/adr/`. A new decision, or a change to one, gets an ADR.
- Every file is public: no internal planning ids or private docs (`bun run check:boundaries`), and no real people's
  data. Fixtures use made-up names and `example.com` addresses.

## Changing the UI

The product has its own design system: build from its kit, never from generic components. Each folder's rules name the
check that enforces them:

- `packages/ui/AGENTS.md`: the kit, its tokens and its own checks.
- `apps/web/AGENTS.md`: screens, the counters CI holds, the layout checks, states, text, stories, and
  `scripts/ui-check.ts` (what a change adds against the rules).
- `apps/mobile/AGENTS.md`: the phone app and its own kit (`apps/mobile/src/ui`).
- `apps/desktop/AGENTS.md`: the desktop app's windows and the engines they render on.
- `tools/catalog/README.md`: the catalog of every kit part and screen in each of its states.

A web change has a phone twin and the other way round: change both, or say why in the pull request
(`.github/PULL_REQUEST_TEMPLATE.md`).

## Commits and pull requests

Conventional Commits with a scope (`feat(web): …`, `fix(engine): …`). Keep pull requests focused, with tests where
behaviour changes. Outside contributions come in under the CLA (`CLA.md`).
