import { useAuthConfig } from "@agenteschat/client";
import { supportLineOf } from "@agenteschat/client/lib/errors";
import { type LegalBlock, type LegalKind, legalEn, legalInline, loadLegal } from "@agenteschat/i18n/legal/load";
import { Button, Disclosure, Logo, PHONE_QUERY, Select, useMatchMedia } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { NoticeScreen } from "@/components/ErrorScreen";
import { SupportLine } from "@/components/Standing";
import { type LocaleCode, locales, usePageT } from "@/i18n";
import { useDocumentTitle } from "@/lib/desktop";
import { useToast } from "@/lib/toast";
import "./legal.css";

/**
 * agentes.chat Cloud's Terms of Use and Privacy Policy (`/terms`, `/privacy` on the Cloud): public pages, the same
 * text as the landing page's (`@agenteschat/i18n/legal`). They open in English wherever the reader is, and another
 * language is downloaded when it is picked.
 */
export function LegalPage({ kind }: { kind: LegalKind }) {
  const [{ lang, pages }, setShown] = useState<{ lang: LocaleCode; pages: typeof legalEn }>({
    lang: "en",
    pages: legalEn,
  });
  const [loading, setLoading] = useState<LocaleCode | null>(null);
  const t = usePageT(lang);
  const toast = useToast();
  const show = (picked: LocaleCode) => {
    setLoading(picked);
    loadLegal(picked)
      .then((pages) => setShown({ lang: picked, pages }))
      .catch(() => toast.show(t("common.loadFailed"), "error"))
      .finally(() => setLoading(null));
  };
  const doc = pages[kind];
  const other = pages[kind === "terms" ? "privacy" : "terms"];
  const updated = new Intl.DateTimeFormat(lang, { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(`${doc.updated}T00:00:00Z`),
  );
  useDocumentTitle(`${doc.title} · agentes.chat`);
  // On a phone the contents take a screen and a half: folded under their name, the text starts in sight.
  const phone = useMatchMedia(PHONE_QUERY);
  const contents = (
    <ol>
      {doc.sections.map((s) => {
        // "7. Model providers…": the number apart, so a heading that wraps hangs under its words, not its number.
        const [, n, words] = /^(\d+\.)\s+(.+)$/.exec(s.heading) ?? [];
        return (
          <li key={s.id}>
            <a href={`#${s.id}`}>
              {n ? (
                <>
                  <span className="legal__toc-n tabular">{n}</span>
                  <span>{words}</span>
                </>
              ) : (
                s.heading
              )}
            </a>
          </li>
        );
      })}
    </ol>
  );

  return (
    <div className="legal" lang={lang}>
      <header className="legal__bar">
        <Link to="/" aria-label={t("legal.home")}>
          <Logo size={24} />
        </Link>
        <Select
          size="sm"
          aria-label={t("shell.language")}
          value={loading ?? lang}
          disabled={loading !== null}
          onValueChange={(v) => show(v as LocaleCode)}
          options={locales.map((l) => ({ value: l.code, label: l.label }))}
        />
      </header>
      <main className="page page--narrow">
        <header className="legal__head">
          <h1 className="page-title">{doc.title}</h1>
          <p className="page-sub">{doc.summary}</p>
          <p className="legal__date">{t("legal.updated", { date: updated })}</p>
          {doc.courtesy && <p className="legal__courtesy">{doc.courtesy}</p>}
        </header>
        <nav className="legal__toc" aria-label={t("legal.contents")}>
          {phone ? <Disclosure summary={t("legal.contents")}>{contents}</Disclosure> : contents}
        </nav>
        <article className="md legal__doc">
          {doc.sections.map((s) => (
            <Fragment key={s.id}>
              <h2 id={s.id}>{s.heading}</h2>
              {s.blocks.map((b, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the text is fixed, its order never changes
                <Block key={i} block={b} />
              ))}
            </Fragment>
          ))}
        </article>
        <footer className="legal__foot">
          <Link to={kind === "terms" ? "/privacy" : "/terms"}>{other.title}</Link>
        </footer>
      </main>
    </div>
  );
}

/**
 * `/terms` or `/privacy` on a server with no page of its own for it: an address that leads nowhere, in the not-found
 * page's look, with where to ask and the way back.
 */
export function NoLegalPage({ kind }: { kind: LegalKind }) {
  const { t } = useTranslation();
  const asks = supportLineOf(useAuthConfig().data) !== null;
  return (
    <NoticeScreen
      languages
      face="notFound"
      title={t(`legal.none.${kind}`)}
      text={asks ? <SupportLine /> : undefined}
      action={
        <Button asChild variant="primary" size="lg">
          <Link to="/">{t("empty.goHome")}</Link>
        </Button>
      }
    />
  );
}

function Block({ block }: { block: LegalBlock }) {
  if (typeof block === "string") return <Inline line={block} />;
  return (
    <ul>
      {block.list.map((item) => (
        <li key={item}>
          <Inline line={item} bare />
        </li>
      ))}
    </ul>
  );
}

function Inline({ line, bare }: { line: string; bare?: boolean }) {
  const parts = legalInline(line).map((p, i) =>
    p.kind === "bold" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed line
      <strong key={i}>{p.text}</strong>
    ) : p.kind === "link" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed line
      <a key={i} href={p.href} className="ac-link">
        {p.text}
      </a>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed line
      <Fragment key={i}>{p.text}</Fragment>
    ),
  );
  return bare ? parts : <p>{parts}</p>;
}
