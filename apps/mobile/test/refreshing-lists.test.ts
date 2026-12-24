import { describe, expect, test } from "bun:test";

/**
 * As on the web: a list a tab or a filter refetches keeps what it held while the next one loads, dimmed under a bar
 * (`Refreshing` on the query's `isPlaceholderData`), never the old rows with no sign.
 */
const LISTS: [file: string, busy: string][] = [
  ["features/settings/AuditScreen.tsx", "audit.isPlaceholderData"],
  ["features/activity/ActivityScreen.tsx", "list.isPlaceholderData"],
  ["features/drive/DriveScreen.tsx", "list.isPlaceholderData"],
  ["features/issues/IssuesScreen.tsx", "issues.isPlaceholderData"],
  ["features/search/SearchFilters.tsx", "hits.isPlaceholderData"],
];

describe("tabbed and filtered lists", () => {
  for (const [file, busy] of LISTS)
    test(`${file} keeps its list dimmed under a bar while the next one loads`, async () => {
      const src = await Bun.file(new URL(`../src/${file}`, import.meta.url).pathname).text();
      expect(src).toContain(`<Refreshing busy={${busy}} label={t("common.loading")}>`);
    });
});
