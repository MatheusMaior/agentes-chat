import type { ActivityEntry } from "@agenteschat/adapters/runner-control";
import {
  Avatar,
  Button,
  GroupHeading,
  Icon,
  MenuItem,
  MoreMenu,
  PixelSpinner,
  Refreshing,
  Segmented,
  SettingRow,
  SkeletonList,
} from "@agenteschat/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../../app";
import {
  type ActivityCursor,
  groupByDay,
  type HomeEntry,
  type HomePage,
  hasMore,
  homesToFetch,
  mergePages,
  saidText,
  startCursor,
} from "../../control/activity";
import { orgName, pairedHomes } from "../../control/store";
import { agentOf, useAppInfo } from "../../hooks";
import type { DesktopTranslations } from "../../i18n/keys.en";
import { mountReportPanel } from "../../report/panel";
import { computerReport } from "../../report/report";
import { AgentFace, OrgTile } from "../../ui/bits";
import { PageHead } from "../../ui/settings";
import { useToast } from "../../ui/Toast";
import { clock, dayLabel } from "../../ui/time";

const PAGE = 40;

export function Activity() {
  const { t, i18n } = useTranslation();
  const store = useStore();
  const snap = useSnapshot();
  const toast = useToast();
  const homes = pairedHomes(snap);
  const homeKey = homes.map((h) => h.homeId).join(",");
  const [filter, setFilter] = useState<string>("all");
  const [entries, setEntries] = useState<HomeEntry[]>([]);
  const [cursor, setCursor] = useState<ActivityCursor>({});
  const [loading, setLoading] = useState(true);
  const [incomplete, setIncomplete] = useState(false);
  // Another organization's first page: the lines shown stay, dimmed, until it comes.
  const [replacing, setReplacing] = useState(false);
  const generation = useRef(0);

  const selected = homes.some((h) => h.homeId === filter) ? filter : "all";
  const scope = selected === "all" ? homes.map((h) => h.homeId) : [selected];
  const scopeKey = scope.join(",");

  const loadPage = useCallback(
    async (from: ActivityCursor, append: boolean) => {
      const gen = ++generation.current;
      setLoading(true);
      setReplacing(!append);
      const ids = homesToFetch(from);
      let failed = false;
      const pages: HomePage[] = await Promise.all(
        ids.map(async (homeId) => {
          try {
            const res = await store.request(homeId, { type: "activity", before: from[homeId]?.before, limit: PAGE });
            return { homeId, entries: res.entries, more: res.more };
          } catch {
            failed = true;
            return { homeId, entries: [], more: false };
          }
        }),
      );
      if (gen !== generation.current) return;
      // Keep the other workspaces’ entries, but never present a failed read as an empty history.
      setIncomplete((previous) => failed || (append && previous));
      const merged = mergePages(pages, from, PAGE);
      setEntries((prev) => (append ? [...prev, ...merged.entries] : merged.entries));
      setCursor(merged.cursor);
      setLoading(false);
      setReplacing(false);
    },
    [store],
  );

  // First page whenever the filter or the organizations change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the scope's ids
  useEffect(() => {
    void loadPage(startCursor(scope), false);
  }, [scopeKey, homeKey, loadPage]);

  // New lines arrive live.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the scope's ids
  useEffect(
    () =>
      store.onEvent((homeId, event) => {
        if (event.kind !== "activity") return;
        if (!scope.includes(homeId)) return;
        setEntries((prev) => [{ ...event.entry, homeId }, ...prev]);
      }),
    [store, scopeKey],
  );

  const copyDiagnostics = async () => {
    const texts = await Promise.all(
      scope.map(async (homeId) => {
        const home = store.home(homeId);
        const name = home ? orgName(home) : homeId;
        try {
          const res = await store.request(homeId, { type: "diagnostics" });
          return `# ${name}\n${res.text}`;
        } catch {
          return `# ${name}\n(unavailable)`;
        }
      }),
    );
    try {
      await navigator.clipboard.writeText(texts.join("\n\n"));
      toast(t("desktop.prefs.activity.diagCopied"), "copy");
    } catch {
      toast(t("desktop.common.error"), "alert");
    }
  };

  const [reporting, setReporting] = useState(false);

  const options = [
    { value: "all", label: t("desktop.prefs.activity.all") },
    ...homes.map((h) => ({
      value: h.homeId,
      label: orgName(h),
      mark: <OrgTile logo={h.logo} size="sm" />,
    })),
  ];
  const groups = groupByDay(entries);
  const kept = replacing && entries.length > 0;

  return (
    <>
      <PageHead
        // Rarely needed: behind the head's ⋯.
        action={
          <MoreMenu>
            <MenuItem icon="copy" disabled={scope.length === 0} onSelect={() => void copyDiagnostics()}>
              {t("desktop.prefs.activity.copyDiag")}
            </MenuItem>
            <MenuItem icon="flag" disabled={scope.length === 0} onSelect={() => setReporting(true)}>
              {t("desktop.report.button")}
            </MenuItem>
          </MoreMenu>
        }
      />
      {homes.length > 1 && (
        <div className="dk-orgpick">
          <Segmented
            size="sm"
            label={t("desktop.prefs.activity.org")}
            value={selected}
            onValueChange={setFilter}
            options={options}
          />
        </div>
      )}
      {incomplete && (
        <SettingRow fit title={t("desktop.prefs.activity.incomplete")}>
          <Button
            size="sm"
            loading={loading && replacing}
            disabled={loading}
            onClick={() => void loadPage(startCursor(scope), false)}
          >
            {t("desktop.common.retry")}
          </Button>
        </SettingRow>
      )}
      <div>
        {entries.length === 0 &&
          !incomplete &&
          (loading ? (
            <SkeletonList count={5} label={t("common.loading")} />
          ) : (
            <p className="dk-help">{t("desktop.prefs.activity.empty")}</p>
          ))}
        <Refreshing busy={kept} label={t("common.loading")}>
          <div className="dk-act">
            {groups.map((g) => (
              <div key={g.key}>
                <GroupHeading
                  className="dk-act__day"
                  level={3}
                  title={
                    g.kind === "today"
                      ? t("desktop.prefs.activity.today")
                      : g.kind === "yesterday"
                        ? t("desktop.prefs.activity.yesterday")
                        : dayLabel(g.day, i18n.language)
                  }
                />
                {g.entries.map((e) => (
                  <EntryRow
                    key={`${e.homeId}-${e.at}-${e.summary}`}
                    entry={e}
                    showOrg={selected === "all" && homes.length > 1}
                  />
                ))}
              </div>
            ))}
          </div>
        </Refreshing>
        {entries.length > 0 && ((loading && !kept) || hasMore(cursor)) && (
          <div className="dk-act__more">
            {loading && !kept ? (
              <PixelSpinner size={16} />
            ) : (
              // The cursor is the kept organization's: another page of it would land under the new one's lines.
              <Button size="sm" disabled={kept} onClick={() => void loadPage(cursor, true)}>
                {t("desktop.prefs.activity.showMore")}
              </Button>
            )}
          </div>
        )}
      </div>
      {reporting && scope[0] && <ComputerReport homeId={scope[0]} onClose={() => setReporting(false)} />}
    </>
  );
}

/**
 * Send a report for one computer, from here: the only way when it can't reach its server. The runner gives its facts
 * and its log, scrubbed; an app too old for that says so.
 */
function ComputerReport({ homeId, onClose }: { homeId: string; onClose: () => void }) {
  const store = useStore();
  const app = useHost();
  const info = useAppInfo();
  const { i18n } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  // Live activity redraws the page: the panel stays as it is (with what was typed) until it closes.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // In the dialog itself, beside its page, not in it: the page's scroll fade would clip the scrim and the panel.
    const dialog = anchor.current?.closest(".ac-dialog");
    if (!dialog || !info) return;
    const el = document.createElement("div");
    el.className = "dk-report-scrim";
    dialog.append(el);
    // The panel interpolates the raw templates itself. Both dictionaries are already in this window.
    const words: DesktopTranslations["report"] = {
      ...i18n.getResource("en", "translation", "desktop.report"),
      ...i18n.getResource(i18n.language, "translation", "desktop.report"),
    };
    let unmount = () => {};
    let live = true;
    // This computer's system and size come too; an app whose Rust is older than its page goes without them.
    Promise.all([store.request(homeId, { type: "report" }), app.reportFacts().catch(() => null)]).then(
      ([parts, about]) => {
        if (!live) return;
        unmount = mountReportPanel(el, {
          words,
          kitButtons: true,
          report: computerReport(parts, info, about, [], i18n.language),
          onClose: () => close.current(),
        });
      },
      () => {
        if (live)
          unmount = mountReportPanel(el, {
            words,
            kitButtons: true,
            report: null,
            notes: [words.oldApp],
            onClose: () => close.current(),
          });
      },
    );
    return () => {
      live = false;
      unmount();
      el.remove();
    };
  }, [store, app, homeId, info, i18n, i18n.language]);
  return <span ref={anchor} hidden />;
}

function EntryRow({ entry, showOrg }: { entry: HomeEntry; showOrg: boolean }) {
  const { t, i18n } = useTranslation();
  const store = useStore();
  const home = store.home(entry.homeId);
  const agent = entry.agent ? agentOf(home, entry.agent) : null;
  const said = saidText(t, entry, (iso) => clock(iso, i18n.language, new Date()));
  // An agent's line still running: its face at work in its aura says it (ADR 0084 §26), no spinner at the end.
  const working = Boolean(agent) && entry.result === "running";
  return (
    <div className="dk-ev">
      <span className="dk-ev__tm">{clock(entry.at, i18n.language, new Date(entry.at))}</span>
      <span className="dk-ev__av">
        {agent ? (
          <AgentFace agent={agent} size="xs" state={working ? "writing" : undefined} />
        ) : (
          <Avatar name={t("desktop.prefs.activity.you")} size="xs" />
        )}
      </span>
      <span className="dk-ev__tx">
        {agent && <b>{agent.name} </b>}
        {said}
        {entry.where && <span className="dk-faint"> · {entry.where}</span>}
        {showOrg && home && <small>{orgName(home)}</small>}
        {entry.command && entry.command !== entry.summary && entry.command !== said && (
          <small>
            <code className="dk-code-inline">{entry.command}</code>
          </small>
        )}
      </span>
      <span className="dk-ev__st">
        <ResultMark result={entry.result} faced={working} />
      </span>
    </div>
  );
}

/** How a line ended. Still running: a spinner, unless the agent's face already says it (`faced`): then words alone. */
function ResultMark({ result, faced = false }: { result: ActivityEntry["result"]; faced?: boolean }) {
  const { t } = useTranslation();
  if (result === "running" && faced)
    return <span className="ac-visually-hidden">{t("desktop.prefs.activity.resultRunning")}</span>;
  if (result === "running") return <PixelSpinner size={14} label={t("desktop.prefs.activity.resultRunning")} />;
  // Done is what most lines are: only what failed or was refused gets a mark.
  if (result === "ok") return <span className="ac-visually-hidden">{t("desktop.prefs.activity.resultOk")}</span>;
  if (result === "failed")
    return <Icon name="close" size={14} className="dk-danger-text" label={t("desktop.prefs.activity.resultFailed")} />;
  if (result === "refused")
    return <Icon name="block" size={14} className="dk-faint" label={t("desktop.prefs.activity.resultRefused")} />;
  return null;
}
