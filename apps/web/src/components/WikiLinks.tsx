import { useWikiPage, useWikiTree } from "@agenteschat/client";
import { readsAsPageTitle } from "@agenteschat/client/lib/markdown";
import { resolveWikiLink, splitSection } from "@agenteschat/client/lib/wiki";
import { movesByKeys, Popover, useHoverCard } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { headingId, Markdown, type WikiLinkRenderer } from "@/lib/markdown";

/**
 * The first lines of a page, for the hover card: enough to read what it is, the rest is a press on the link away.
 * Whole lines up to a length too, so a page of long paragraphs is a peek and not a window-tall card; a first line
 * longer than that alone is cut at a word.
 */
export const previewOf = (body: string, lines = 8, chars = 360) => {
  const kept: string[] = [];
  let used = 0;
  for (const l of body.split("\n")) {
    if (!l.trim() || /^#\s/.test(l)) continue;
    if (kept.length === lines || (kept.length && used + l.length > chars)) break;
    kept.push(l.length > chars ? `${l.slice(0, chars).replace(/\s+\S*$/, "")}…` : l);
    used += l.length;
  }
  return kept.join("\n");
};

function PreviewCard({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const page = useWikiPage(org.id, slug);
  if (page.isError && !page.data) return <ErrorState error={page.error} onRetry={() => void page.refetch()} />;
  if (!page.data) return <p className="small muted">{t("common.loading")}</p>;
  return (
    <div className="wiki-preview">
      <span className="wiki-preview__title">{page.data.title}</span>
      {page.data.folder && <span className="small muted">{page.data.folder}</span>}
      <div className="wiki-preview__body">
        <Markdown source={previewOf(page.data.body)} variant="message" excerpt />
      </div>
    </div>
  );
}

/**
 * A `[[link]]`: a chip to the page (hover or focus shows its first lines),
 * or, when the page doesn't exist, a dashed link that offers "Criar página".
 */
function WikiLinkChip({ title, label }: { title: string; label: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const tree = useWikiTree(org.id);
  const page = resolveWikiLink(tree.data ?? [], title);
  const { section } = splitSection(title);
  // Under a mouse it opens at once. Focus on the link holds it open like a press, until the link's blur.
  const card = useHoverCard(0);
  if (!page && !readsAsPageTitle(title)) return <>{label}</>;
  if (!page) {
    return (
      <button
        type="button"
        className="wiki-link wiki-link--missing"
        title={t("wiki.missingHint", { title })}
        onClick={() =>
          void navigate({
            to: "/org/$orgId/wiki",
            params: { orgId: org.id },
            search: { new: splitSection(title).title },
          })
        }
      >
        {label}
      </button>
    );
  }
  return (
    <Popover
      hover={card}
      // Nothing in it to reach: the focus stays in the box or on the link, whose blur closes it.
      moveFocus={false}
      label={t("wiki.previewOf", { title: page.title })}
      // Under the link, as the words read on: over it, a link near the top covered the page's own title and buttons.
      side="bottom"
      className="wiki-preview-pop"
      trigger={
        <Link
          to="/org/$orgId/wiki/$slug"
          params={{ orgId: org.id, slug: page.slug }}
          hash={section ? `h-${headingId(section)}` : undefined}
          className="wiki-link"
          onFocus={() => {
            if (movesByKeys()) card.onOpenChange(true);
          }}
          onBlur={card.close}
        >
          {label}
        </Link>
      }
    >
      {card.open && <PreviewCard slug={page.slug} />}
    </Popover>
  );
}

/** Only actual links observe the wiki tree. A plain message needs no subscription. */
export const renderWikiLink: WikiLinkRenderer = (title, label, key) => (
  <WikiLinkChip key={key} title={title} label={label} />
);
