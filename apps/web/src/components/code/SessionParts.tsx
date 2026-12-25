import {
  type CodingFile,
  type CodingTask,
  linesOf,
  pullName,
  type Stretch,
  sessionApp,
  sessionChecks,
  sessionPlace,
  sessionSize,
  stretchText,
} from "@agenteschat/client";
import { Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { SessionLogo } from "./SessionLogo";
import "./session-parts.css";

/** "+17 −5" */
export function LineCounts({ additions, deletions }: { additions: number; deletions: number }) {
  const { i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.language);
  if (!additions && !deletions) return null;
  return (
    <span className="line-counts" dir="ltr">
      {additions > 0 && <b data-sign="add">+{format.format(additions)}</b>}
      {deletions > 0 && <b data-sign="del">−{format.format(deletions)}</b>}
    </span>
  );
}

/** Where the work is or, while the pointer rests on the trace, what that column holds. */
export function SessionPlace({ task, peek }: { task: CodingTask; peek?: Stretch | null }) {
  const { t, i18n } = useTranslation();
  const app = sessionApp(task);
  return (
    <span className="session-place" data-peek={peek ? "" : undefined}>
      <SessionLogo app={app} label={app.name} />
      {peek ? (
        <span>
          {stretchText(t, i18n.language, peek)} <LineCounts {...linesOf(peek.steps)} />
        </span>
      ) : (
        <span>{sessionPlace(task)}</span>
      )}
    </span>
  );
}

/** "Checks passed", "Merged": nothing when nobody reported any. */
export function ChecksFact({ task }: { task: CodingTask }) {
  const { t } = useTranslation();
  const checks = sessionChecks(t, task);
  if (!checks) return null;
  if (checks.kind === "closed") return <span className="session-fact">{checks.label}</span>;
  const icon = { merged: "checks", pending: "clock", passed: "check", failed: "alert" } as const;
  return (
    <span className="session-fact" data-ci={checks.kind === "merged" ? "passed" : checks.kind}>
      <Icon name={icon[checks.kind]} size={14} />
      {checks.label}
    </span>
  );
}

export function PullFact({ url }: { url: string | null }) {
  const { t } = useTranslation();
  if (!url) return null;
  return (
    <a className="session-fact session-pr" href={url} target="_blank" rel="noopener noreferrer">
      <Icon name="gitPull" size={14} />
      {pullName(t, url)}
    </a>
  );
}

export function FilesFact({ task, files }: { task: CodingTask; files: CodingFile[] }) {
  const { t } = useTranslation();
  const size = sessionSize(task, files);
  if (!size) return null;
  return (
    <span className="session-fact">
      {size.count ? t("coding.session.files", { count: size.count }) : null}
      <LineCounts {...size} />
    </span>
  );
}
