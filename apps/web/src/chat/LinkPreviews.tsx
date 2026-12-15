import { useLinkPreview } from "@agenteschat/client";
import { previewLinks } from "@agenteschat/client/lib/preview-links";
import { siteName } from "@agenteschat/client/lib/sites";
import { useMemo, useState } from "react";
import { SiteIcon } from "@/components/browser/SiteIcon";
import { useOrgIfAny } from "@/components/org-context";
import { ownOrigins } from "@/lib/public-origin";
import "../components/browser/browser.css";

/** The host of an address (`https://www.tiktok.com/@a` → `www.tiktok.com`), or null. */
const hostOf = (href: string) => /^https:\/\/([^/?#:@]+)/i.exec(href)?.[1]?.toLowerCase() ?? null;

/**
 * The cards of the links in a message's words (`previewLinks`: its first three https addresses, never one of this
 * server), each the page's own words as the server read them (`useLinkPreview`, ADR 0278): its site with its icon, its
 * title, a line or two of what it is and its picture. A link the server can't read, or one an agent made up, shows no
 * card (its words still link it).
 */
export function LinkPreviews({ body, messageId }: { body: string; messageId: string }) {
  const links = useMemo(() => previewLinks(body, ownOrigins()), [body]);
  if (links.length === 0) return null;
  return (
    <div className="link-previews">
      {links.map((href) => (
        <LinkPreviewCard key={href} href={href} messageId={messageId} />
      ))}
    </div>
  );
}

/** One link's card: nothing until the server has read the page, and nothing when it couldn't. */
function LinkPreviewCard({ href, messageId }: { href: string; messageId: string }) {
  const orgId = useOrgIfAny()?.org.id ?? null;
  const preview = useLinkPreview(orgId, href, messageId);
  // Keyed by the picture it failed for: a card whose page changed its picture tries again.
  const [broken, setBroken] = useState<string | null>(null);
  const host = hostOf(href);
  if (!preview?.title || !host) return null;
  const site = preview.siteName || siteName(host);
  const image = preview.image && preview.image !== broken ? preview.image : null;
  return (
    <a className="link-preview ac-msgcard" href={href} target="_blank" rel="noopener noreferrer" title={href}>
      <span className="link-preview__words">
        <span className="link-preview__site ac-iconline">
          <SiteIcon host={host} />
          <span className="link-preview__site-name">{site}</span>
        </span>
        <span className="link-preview__title">{preview.title}</span>
        {preview.description ? <span className="link-preview__text">{preview.description}</span> : null}
      </span>
      {image ? (
        <img
          className="link-preview__thumb"
          src={image}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setBroken(image)}
        />
      ) : null}
    </a>
  );
}
