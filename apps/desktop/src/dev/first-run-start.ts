/**
 * Development only (`bun run dev` in a browser, the fake host): `?first=<state>` opens the first run straight on one of
 * its states (each on its card over the team's sky, `layer/first-run/Flow.tsx`), so each can be looked at and captured
 * without clicking through. Not read in the app.
 *
 * - `welcome`, `company` (a company's server by its address), `install` (installing for the team on a server);
 * - Run here: `owner` (owner and access), `where` (access only with `scenario=here&run=0`),
 *   `net` (other devices, Tailscale chosen), `address` (a custom address), `programs` (with
 *   `programs=missing|manual|failed`), `setup` (starts setup as Ana Souza), `done` (the phone's code,
 *   with `scenario=here&reach=1`).
 *
 * The fake host's own options shape what each shows (`fake.ts`): `tailscale=missing|off` for the access step
 * (`install=1` turns it on about 6 s after Download or Open), `addr=unreachable|other|error` for an address that
 * doesn't lead here, `approve=1` for HTTPS approval, `hold=<step>` and `fail=<step>` for the setup's steps.
 */
export type FirstStart =
  | "welcome"
  | "company"
  | "install"
  | "owner"
  | "where"
  | "net"
  | "address"
  | "programs"
  | "setup"
  | "done";

const STARTS: readonly FirstStart[] = [
  "welcome",
  "company",
  "install",
  "owner",
  "where",
  "net",
  "address",
  "programs",
  "setup",
  "done",
];

/** The state `?first=` asks for, on the fake host only. */
export function devFirstStart(fake: boolean): FirstStart | null {
  if (!fake || typeof window === "undefined") return null;
  const asked = new URLSearchParams(window.location.search).get("first");
  return (STARTS as readonly string[]).includes(asked ?? "") ? (asked as FirstStart) : null;
}
