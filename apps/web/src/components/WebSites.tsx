import type { LiveRun } from "@agenteschat/client";
import { webSites } from "@agenteschat/client/lib/web-sites";
import { useTranslation } from "react-i18next";
import { SiteIcon } from "./browser/SiteIcon";
import "./web-sites.css";

/**
 * The sites an agent looked at so far, side by side under the row that says it works (the phone's
 * `features/chat/WebSites.tsx` is the same): each once, one that didn't open in quiet type where it was. The list only
 * grows until the reply takes the row's place, so nothing in it moves.
 */
export function WebSites({ run }: { run: LiveRun }) {
  const { t } = useTranslation();
  const { sites, more } = webSites(run);
  if (sites.length === 0) return null;
  return (
    <ul className="web-sites" aria-label={t("chat.webSites.label")}>
      {sites.map((s) => (
        <li key={s.name} className="web-sites__site" data-state={s.state}>
          <SiteIcon host={s.host} />
          <span className="web-sites__name">{s.name}</span>
        </li>
      ))}
      {more > 0 && <li className="web-sites__more">{t("chat.webSites.more", { count: more })}</li>}
    </ul>
  );
}
