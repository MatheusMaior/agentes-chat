import type { ParseKeys, TOptions } from "i18next";
import type { ReactElement } from "react";
import { Trans as I18nextTrans, type useTranslation } from "react-i18next";

interface TransProps {
  i18nKey: ParseKeys;
  values?: Record<string, unknown>;
  components?: readonly ReactElement[] | { readonly [tagName: string]: ReactElement };
  count?: number;
  context?: string | undefined;
  tOptions?: TOptions;
  shouldUnescape?: boolean;
  t?: ReturnType<typeof useTranslation>["t"];
}

/**
 * react-i18next's `<Trans>`, with its key checked against the English source once. Its own types work the whole list of
 * keys out again for each shape of options, which passes TypeScript's limit for one expression (TS2589) from about
 * 22,540 keys on: import `Trans` from here, never from "react-i18next".
 */
export const Trans = I18nextTrans as unknown as (props: TransProps) => ReactElement;
