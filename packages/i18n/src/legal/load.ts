import type { AppLocale } from "../locale";
import { privacyEn } from "./privacy.en";
import { termsEn } from "./terms.en";
import type { LegalDocument, LegalKind } from "./types";

export { legalInline } from "./inline";
export type { LegalBlock, LegalKind } from "./types";

type LegalPages = Record<LegalKind, LegalDocument>;

export const legalEn: LegalPages = { terms: termsEn, privacy: privacyEn };

/** The legal pages of each other language as its own download: a reader opens them in English and may pick one. */
const load: Record<Exclude<AppLocale, "en">, () => Promise<Partial<LegalPages>>> = {
  "pt-BR": () =>
    Promise.all([import("./terms.pt-BR"), import("./privacy.pt-BR")]).then(([terms, privacy]) => ({
      terms: terms.termsPtBR,
      privacy: privacy.privacyPtBR,
    })),
  es: () => import("./es").then((m) => m.legalEs),
  fr: () => import("./fr").then((m) => m.legalFr),
  de: () => import("./de").then((m) => m.legalDe),
  it: () => import("./it").then((m) => m.legalIt),
  nl: () => import("./nl").then((m) => m.legalNl),
  ja: () => import("./ja").then((m) => m.legalJa),
  ko: () => import("./ko").then((m) => m.legalKo),
  "zh-Hans": () => import("./zh-Hans").then((m) => m.legalZhHans),
  id: () => import("./id").then((m) => m.legalId),
  tr: () => import("./tr").then((m) => m.legalTr),
  pl: () => import("./pl").then((m) => m.legalPl),
  ru: () => import("./ru").then((m) => m.legalRu),
};

/** Both legal pages in `code`, in English what that language doesn't have. */
export const loadLegal = async (code: AppLocale): Promise<LegalPages> =>
  code === "en" ? legalEn : { ...legalEn, ...(await load[code]()) };
