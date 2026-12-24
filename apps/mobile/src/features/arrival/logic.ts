/*
 * The welcome a person gets on the phone when they arrive in a workspace (ADR 0162, ADR 0264's addendum), as pure
 * rules: which sheets open and in what order, which of the system's questions are asked, and when the screen in front
 * leaves room for them. Nothing here reads the phone or the server: the coordinator (`useArrival`) hands it what it
 * read.
 */

/** One sheet of the welcome, in the order they open. */
export type ArrivalStep = "ai" | "photo" | "permissions" | "tour";
export const ARRIVAL_STEPS: readonly ArrivalStep[] = ["ai", "photo", "permissions", "tour"];

/** The system's questions the welcome asks before the app needs them, in the order it asks them. */
export type PermissionKind = "mic" | "photos" | "location";
export const PERMISSION_KINDS: readonly PermissionKind[] = ["mic", "photos", "location"];

/** What the system says of a question: never asked, or answered. */
export type SystemAnswer = "undetermined" | "granted" | "denied";

/** The tour's pages, one idea each, the last one what is still to do. */
export const TOUR_PAGES = ["hello", "computer", "channels", "wiki", "memory", "routines", "ready"] as const;
export type TourPage = (typeof TOUR_PAGES)[number];

/**
 * Whether the welcome asks for an AI first: never on a billing hold (the plan comes first, ADR 0162), never while the
 * team already thinks, and only to someone who may connect one. Undefined while the AI status is still read: the
 * welcome waits for it, so its first sheet never changes under the person.
 */
export function asksForAi(o: { held: boolean; thinks: boolean | undefined; mayConnect: boolean }): boolean | undefined {
  if (o.held) return false;
  if (o.thinks === undefined) return undefined;
  return !o.thinks && o.mayConnect;
}

/**
 * Whether the app ever asks to read the photos on this system: only on the iPhone, where the attach panel draws the
 * library. Android has the system's photo picker, which needs no permission, and the app keeps the media reads out
 * of its manifest (`blockedPermissions` in app.config.ts): no page there, on any version.
 */
export const photosAsked = (os: string): boolean => os === "ios";

/**
 * The system's questions worth a page now, in order: only those the system has never asked (an answer, yes or no, is
 * the person's and stays), only once per phone (`shown`, kept across arrivals), and never one the system would not ask
 * on this phone (`photosAsked`).
 */
export function permissionPages(o: {
  answers: Partial<Record<PermissionKind, SystemAnswer>>;
  shown: readonly string[];
  os: string;
}): PermissionKind[] {
  return PERMISSION_KINDS.filter(
    (kind) => o.answers[kind] === "undetermined" && !o.shown.includes(kind) && (kind !== "photos" || photosAsked(o.os)),
  );
}

/**
 * The welcome's sheets for someone who just arrived, in order: the AI (when `asksForAi`), the photo with the team, the
 * system's questions (when any is left), the tour; `done`, the ones already seen on this phone (the app was closed in
 * the middle), are not opened again.
 */
export function arrivalSteps(o: {
  ai: boolean;
  permissions: readonly PermissionKind[];
  done?: readonly ArrivalStep[];
}): ArrivalStep[] {
  const steps: ArrivalStep[] = [
    ...(o.ai ? (["ai"] as const) : []),
    "photo",
    ...(o.permissions.length > 0 ? (["permissions"] as const) : []),
    "tour",
  ];
  return steps.filter((s) => !o.done?.includes(s));
}

/** A plan that turns on later (ADR 0079): the same two sheets, the AI only while the team has none. */
export const paidSteps = (ai: boolean): ArrivalStep[] => (ai ? ["ai", "photo"] : ["photo"]);

/**
 * Screens a sheet of the welcome never opens over: the first run and the sign-in still in front, an invitation, and
 * Connect an AI opened from the AI sheet, with who uses it at its end (the photo waits until the person is back).
 */
const BUSY_PATHS = [
  "/connect-ai",
  "/who-uses",
  "/onboarding",
  "/sign-in",
  "/invite",
  "/join",
  "/reset-password",
  "/new-agent",
];

/** Whether the screen in front (`pathname`) leaves room for the welcome's next sheet. */
export const roomFor = (pathname: string): boolean =>
  !BUSY_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}?`));

/**
 * The line over a permission page: "2 of 3" while more than one is asked, else none (a lone "1 of 1" counts nothing).
 */
export const permissionCount = (index: number, total: number): { n: number; total: number } | null =>
  total > 1 ? { n: index + 1, total } : null;
