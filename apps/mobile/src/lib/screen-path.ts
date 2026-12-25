/** Route params whose value is a fixed name the app chose (a step of the first run), said as it is. */
const NAMED = new Set(["step"]);
const NAME = /^[a-z][a-z-]{0,30}$/;

/**
 * A screen as product analytics says it (ADR 0274): its route's template from expo-router's segments, groups left out
 * (`["(app)", "(main)", "chat", "[channelId]"]` → `/chat/[channelId]`), never the address with its ids. A param of
 * `NAMED` with a plain name keeps it (`/onboarding/name`): the first run's steps are its funnel.
 */
export function screenPath(segments: readonly string[], params: Record<string, string | string[] | undefined>): string {
  const parts = segments
    .filter((s) => !(s.startsWith("(") && s.endsWith(")")))
    .map((s) => {
      const param = /^\[(?:\.\.\.)?(\w+)\]$/.exec(s)?.[1];
      const value = param ? params[param] : undefined;
      if (param && NAMED.has(param) && typeof value === "string" && NAME.test(value)) return value;
      return s.replace(/[^A-Za-z0-9_$[\].:-]/g, "");
    })
    .filter(Boolean);
  return `/${parts.join("/")}`.slice(0, 200);
}
