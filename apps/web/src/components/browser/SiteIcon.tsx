import { useSiteIconRetry } from "@agenteschat/client/lib/site-icons";
import { siteName } from "@agenteschat/client/lib/sites";
import { type ReactNode, useEffect, useState } from "react";
import "./site-icon.css";

type Rule = typeof import("@agenteschat/adapters/site-domain");
let rule: Rule | null = null;
// The public suffix list stays out of the first load; it is on its way as soon as anything can show a site.
const loading = import("@agenteschat/adapters/site-domain").then((m) => {
  rule = m;
  return m;
});
/**
 * A site's icon, as this server keeps it (ADR 0278 §9): asked by its registrable domain, never from the site. While it
 * loads, the empty tile; with none, the site's first letter, or `fallback` (a globe where one stood), asking again a
 * little later in case the server was still fetching it. One 18px tile whatever it shows, so the line never shifts.
 * Never a broken picture: one that failed is hidden at once, and one that failed before React put it on the page is
 * read when it gets there (`failedEarly`).
 */
export function SiteIcon({ host, fallback }: { host: string; fallback?: ReactNode }) {
  const [psl, setPsl] = useState(rule);
  useEffect(() => {
    if (!psl) void loading.then(setPsl);
  }, [psl]);
  const domain = psl?.siteDomain(host.replace(/:\d+$/, "")) ?? null;
  const { waiting, missed } = useSiteIconRetry(domain);
  if (psl && (!domain || waiting)) {
    return fallback ? (
      fallback
    ) : (
      <span className="brw-site-icon brw-site-icon--letter" aria-hidden="true">
        {siteName(host).charAt(0)}
      </span>
    );
  }
  return (
    <span className="brw-site-icon" aria-hidden="true">
      {psl && domain && (
        <img
          // One picture per site: a host still being written (an agent's words as they come) never hands one site's
          // failed picture to the next.
          key={domain}
          ref={(img) => {
            if (img && failedEarly(img)) missed();
          }}
          src={psl.siteIconPath(domain)}
          alt=""
          draggable={false}
          onError={(e) => {
            // Until React draws the fallback, so WebKit never paints its broken picture for a frame.
            e.currentTarget.hidden = true;
            missed();
          }}
        />
      )}
    </span>
  );
}

/**
 * A picture whose load already failed when React put it on the page: done, with no size. Its error event fired before
 * then, and React drops an event on an element it hasn't put on the page yet: a conversation drawn in the background
 * (a deferred render yields to the browser between rows) asks for an icon the browser already knows is missing, and
 * the browser answers from its cache before React gets back to it. WebKit then showed its broken picture for good.
 */
const failedEarly = (img: HTMLImageElement) => img.complete && img.naturalWidth === 0;
