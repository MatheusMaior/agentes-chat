import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { TFunction } from "i18next";
import { Trans } from "@/i18n/Trans";
import { sourceFiles } from "../../../packages/i18n/test/maker-words";

const SRC = join(import.meta.dir, "..", "src");

/** Never called: the typecheck reads it. A key missing from the English source is an error, in `<Trans>` and in `t()`. */
export function keysAreChecked(t: TFunction) {
  return (
    <>
      <Trans i18nKey="deleteOrg.export" />
      {/* @ts-expect-error no such key */}
      <Trans i18nKey="deleteOrg.noSuchKey" />
      {t("common.close")}
      {/* @ts-expect-error no such key */}
      {t("common.noSuchKey")}
    </>
  );
}

describe("<Trans> comes from @/i18n/Trans", () => {
  test("no file imports react-i18next's own, which passes TypeScript's limit as the strings grow", () => {
    const offenders = sourceFiles(SRC, /\.tsx?$/)
      .filter((f) => !f.endsWith(join("i18n", "Trans.ts")))
      .filter((f) => /import \{[^}]*\bTrans\b[^}]*\} from "react-i18next"/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
