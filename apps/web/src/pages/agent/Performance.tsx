import { QUALITY_MEASURES, type QualityMeasure, useAgentPerformance } from "@agenteschat/client";
import { qualityValue } from "@agenteschat/client/lib/team-week";
import { Card, InfoHint } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useAgentEdit } from "./context";

/**
 * Desempenho: its last seven days against its usual week (the four before), from stored data with no AI. The measure
 * far off its usual, the one its owner's card from the right hand names, has its value in the warning tone and says so
 * under its name. Owner and admins only.
 */
export function PerformanceCard() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const perf = useAgentPerformance(org.id, agent.id);
  const data = perf.data;
  // Money only for who may see usage: the server sends no cost to anyone else.
  const shown = QUALITY_MEASURES.filter((m) => !data || data.now[m] != null || data.usual[m] != null);
  const value = (m: QualityMeasure, v: number | null) =>
    v == null ? t("agentPage.performance.none") : qualityValue(t, locale, m, v);
  const usual = (m: QualityMeasure, v: number) =>
    t(m === "redo" || m === "setbacks" ? "teamWeek.quality.usualWeek" : "teamWeek.quality.usual", {
      usual: qualityValue(t, locale, m, v),
    });
  return (
    <Card as="section" className="agp-card" aria-label={t("agentPage.performance.title")}>
      {perf.isLoading ? (
        <LoadingList count={3} avatar={false} trailing />
      ) : !data ? (
        <ErrorState error={perf.error} onRetry={() => void perf.refetch()} />
      ) : data.week.runs + data.week.failed === 0 ? (
        <p className="small muted">{t("agentPage.performance.empty")}</p>
      ) : (
        <>
          <p className="agp-prose ac-hintline">
            <span>{t("agentPage.performance.runs", { count: data.week.runs })}</span>
            <InfoHint name={t("common.about", { label: t("agentPage.performance.title") })}>
              {t("agentPage.performance.hint")}
            </InfoHint>
          </p>
          <ul className="agp-list">
            {shown.map((m) => {
              const off = data.flag?.measure === m;
              const u = data.usual[m];
              return (
                <li key={m} className="agp-li agp-li--stat">
                  <span className="agp-li__t">
                    <b className="ac-captop" data-wrap="">
                      {t(`agentPage.performance.${m}`)}
                    </b>
                    <span>
                      {u == null ? t("agentPage.performance.noUsual") : usual(m, u)}
                      {off && ` ${t("agentPage.performance.off")}`}
                    </span>
                  </span>
                  <span className="agp-li__tail ac-captop" data-tone={off ? "warn" : undefined}>
                    <b>{value(m, data.now[m])}</b>
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}
