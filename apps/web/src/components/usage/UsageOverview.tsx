import type { UsageOverview as Overview, UsageOverviewPeriod } from "@agenteschat/client";
import { useAgentGroups, useOverview, useUsageOverview } from "@agenteschat/client";
import { formatTokensShort } from "@agenteschat/client/lib/format";
import { USAGE_PERIODS } from "@agenteschat/client/lib/person-usage";
import { accountName, planMeterText } from "@agenteschat/client/lib/plan-usage";
import {
  accountLost,
  type OverviewSource,
  outlookSource,
  overviewSources,
  sourceNote,
  sourcePickLine,
} from "@agenteschat/client/lib/usage-overview";
import {
  compareLine,
  firstDay,
  periodTitle,
  posterData,
  statusLine,
  tokensIn,
  type UsageCut,
  type UsageWay,
  usageCuts,
} from "@agenteschat/client/lib/usage-parts";
import {
  Button,
  Icon,
  PHONE_QUERY,
  PlanMeter,
  Refreshing,
  Segmented,
  Select,
  SettingNote,
  Toolbar,
  useMatchMedia,
} from "@agenteschat/ui";
import type { PosterId } from "@agenteschat/ui/usage/posters";
import { Link } from "@tanstack/react-router";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingPage } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { AccountRows, SourceLogo } from "./AccountRows";
import { BurnChart } from "./BurnChart";
import { CutList } from "./CutList";
import { DayChart } from "./DayChart";
import { TokenKinds, UsageBlock, UsageFacts, WeekHours } from "./UsageBlocks";
import { UsageRecap } from "./UsageRecap";
import { UsageShare } from "./UsageShare";
import { useCutTones } from "./use-cut-tones";
import "./usage-overview.css";

/*
 * Configurações › IA e uso › Consumo (ADR 0296): every account, or one, and a period. Whether the agents' AI lasts, in
 * a line; then the period as one page (addendum of 2026-12-23): its number, its days and who used them, by agent, by
 * department, by model or by account, each a pointer away from having the page to itself. One account opens with its
 * limits now. The period's pictures and its story (`UsageShare`, `UsageRecap`) are of every account.
 */
export function UsageOverview({ orgId, children }: { orgId: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<UsageOverviewPeriod>("month");
  // This read also controls whether the API cards below the overview appear.
  useOverview(orgId, true);
  const [account, setAccount] = useState<string | null>(null);
  const phone = useMatchMedia(PHONE_QUERY);
  const query = useUsageOverview(orgId, period, account, true);
  const view = query.data;
  const sources = useMemo(() => overviewSources(t, view?.sources ?? []), [t, view?.sources]);
  // An account that is gone (removed since it was picked) shows every account again.
  const lost = accountLost(account, view, query.isPlaceholderData, sources);
  useEffect(() => {
    if (lost) setAccount(null);
  }, [lost]);
  const top = useRef<HTMLDivElement>(null);
  // From a row down the page, or the answer's Ver detalhes: the account's view from its start. The page moves only
  // when the toolbar (the first child) is out of sight, as from the list, never from the answer just under it.
  const open = (key: string) => {
    setAccount(key);
    top.current?.firstElementChild?.scrollIntoView?.({ block: "nearest" });
  };
  if (query.error && !view) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!view) return <LoadingPage rows={3} />;
  // What the numbers on screen are for: the last view's while the next one loads.
  const shown = view.account ? (sources.find((s) => s.key === view.account) ?? null) : null;
  // On a phone, at the end of the number's first line: beside the choices they would take a line of their own.
  const tell = !shown && view.tokens > 0 && !firstDay(view) && <Tell view={view} />;
  return (
    <div className="uso" ref={top}>
      <Toolbar size="sm" actions={!phone && tell}>
        <Select
          size="sm"
          aria-label={t("peopleUsage.periodLabel")}
          value={period}
          onValueChange={(v) => setPeriod(v as UsageOverviewPeriod)}
          options={USAGE_PERIODS.map((p) => ({ value: p, label: t(`peopleUsage.period.${p}`) }))}
        />
        {sources.length > 0 && <AccountPick sources={sources} value={account} onChange={setAccount} />}
      </Toolbar>
      <Refreshing className="uso-body" busy={query.isPlaceholderData} label={t("common.loading")}>
        <Status view={view} source={shown} onDetails={open} />
        {shown && <Limits view={view} source={shown} />}
        {view.tokens > 0 ? (
          <Period view={view} sources={shown ? [] : sources} onAccount={open} aside={phone && tell} />
        ) : (
          // The rows reach past the page's line as its lists do, their words on it.
          <div className="uso-none" style={{ "--card-pad": "var(--space-2)" } as CSSProperties}>
            <SettingNote icon="chart">{t("usageOverview.empty")}</SettingNote>
            {!shown && sources.length > 0 && <AccountRows sources={sources} total={0} onPick={open} />}
          </div>
        )}
        {!shown && children}
      </Refreshing>
    </div>
  );
}

/** Every account, or one: each with its logo and what tells two of one name apart. */
function AccountPick({
  sources,
  value,
  onChange,
}: {
  sources: OverviewSource[];
  value: string | null;
  onChange: (key: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <Select
      size="sm"
      aria-label={t("usageOverview.pick.label")}
      value={value ?? ""}
      onValueChange={(v) => onChange(v === "" ? null : v)}
      options={[
        { value: "", label: t("usageOverview.pick.all"), leading: <Icon name="layers" size={16} /> },
        ...sources.map((s) => ({
          value: s.key,
          label: s.name,
          description: sourcePickLine(s) ?? undefined,
          leading: <SourceLogo source={s} />,
        })),
      ]}
    />
  );
}

/** The period told: its story to watch and its pictures to share. */
function Tell({ view }: { view: Overview }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const [recap, setRecap] = useState(false);
  const [picture, setPicture] = useState<PosterId | null>(null);
  const data = useMemo(
    () => posterData(t, i18n.language, view, org.name, (id) => lookOf(dir.anyAgent(id))),
    [t, i18n.language, view, org.name, dir],
  );
  if (!data) return null;
  return (
    <>
      <Button size="sm" variant="ghost" icon="play" onClick={() => setRecap(true)}>
        {t("usageShare.recap")}
      </Button>
      <Button size="sm" icon="send" onClick={() => setPicture("city")}>
        {t("usageShare.title")}
      </Button>
      <UsageRecap
        open={recap}
        data={data}
        onClose={() => setRecap(false)}
        onShare={(id) => {
          setRecap(false);
          setPicture(id);
        }}
      />
      <UsageShare picture={picture} onPicture={setPicture} data={data} view={view} />
    </>
  );
}

/** Whether the AI lasts, in a line; of an account with no answer to give, why. Connecting one is the page header's. */
function Status({
  view,
  source,
  onDetails,
}: {
  view: Overview;
  source: OverviewSource | null;
  onDetails: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { outlook } = view;
  if (!outlook) {
    const note = source && sourceNote(t, source);
    return note ? <p className="uso-status">{note}</p> : null;
  }
  const words = statusLine(t, i18n.language, outlook, source ? 1 : 1 + view.accounts.length);
  const about = source || !(words.short || words.at) ? null : outlookSource(view);
  return (
    <section className="uso-status" aria-label={t("usageOverview.situation")}>
      <p>
        <b data-tone={words.short || words.at ? "danger" : "ok"}>{words.state}</b> {words.line}
      </p>
      {about && (
        <div className="ac-acts">
          <Button size="sm" variant="ghost" onClick={() => onDetails(about)}>
            {t("usageOverview.details")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** One account's limits now, and its window so far and at this pace. */
function Limits({ view, source }: { view: Overview; source: OverviewSource }) {
  const { t, i18n } = useTranslation();
  const usage = source.account ? source.usage : null;
  const { outlook } = view;
  if (!usage && !outlook) return null;
  const words = outlook && statusLine(t, i18n.language, outlook, 1);
  const text = planMeterText(t, i18n.language);
  const name = outlook?.account ? accountName(t, outlook.account) : null;
  return (
    <UsageBlock
      title={t("usageOverview.limits")}
      text={words?.why.join(" ")}
      // At the limit, the line over the page says so and until when.
      aside={
        usage && <PlanMeter usage={usage} text={words?.short && words.at ? { ...text, limited: () => "" } : text} />
      }
    >
      {outlook && (
        <BurnChart
          outlook={outlook}
          label={name ? t("usageOverview.chart.label", { name }) : t("usageOverview.chart.apiLabel")}
        />
      )}
    </UsageBlock>
  );
}

const WAY_LABEL = {
  agents: "usageOverview.by.agents",
  departments: "team.view.sectors",
  models: "usageOverview.by.models",
  accounts: "usageOverview.by.accounts",
} as const satisfies Record<UsageWay, string>;

const DAYS_LABEL = {
  agents: "usageOverview.days.byAgent",
  departments: "usageOverview.days.byDepartment",
  models: "usageOverview.days.label",
  accounts: "usageOverview.days.byAccount",
} as const satisfies Record<UsageWay, string>;

/** The period: its number, its days and who used them, then its numbers, its hours and what the tokens were. */
function Period({
  view,
  sources,
  onAccount,
  aside,
}: {
  view: Overview;
  /** Every account; none in one account's view. */
  sources: OverviewSource[];
  onAccount: (key: string) => void;
  /** At the end of the number's first line: what to do with the whole period. */
  aside: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org } = useOrg();
  const groups = useAgentGroups(org.id).data;
  const ways = useMemo(() => {
    const has: Record<UsageWay, boolean> = {
      agents: view.agents.length > 0,
      // A department may hold only channels.
      departments: !!groups?.some((g) => view.agents.some((a) => g.agentIds.includes(a.agentId))),
      models: view.models.length > 0,
      accounts: sources.length > 0,
    };
    return (["agents", "departments", "models", "accounts"] as const).filter((by) => has[by]);
  }, [view, sources, groups]);
  const [picked, setBy] = useState<UsageWay>("agents");
  const by = ways.includes(picked) ? picked : (ways[0] ?? "agents");
  const [over, setOver] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [unit, setUnit] = useState(0);
  const cuts = useMemo(() => usageCuts(t, locale, view, sources, by, groups), [t, locale, view, sources, by, groups]);
  const tones = useCutTones(cuts);
  const cut = cuts.shown.find((c) => c.key === (over ?? pinned)) ?? null;
  const tone = cut && tones.alone(cut.key);
  const first = firstDay(view);
  return (
    <div className="uso-page" style={{ "--tone": tone ?? "var(--ink)" } as CSSProperties}>
      <section className="uso-main" aria-label={t("usageOverview.title")}>
        <Say view={view} cut={cut} first={first} profile={by === "agents" && cut?.key === pinned} aside={aside} />
        {ways.length > 1 && (
          <Segmented
            size="sm"
            block
            className="uso-by"
            label={t("usageOverview.by.label")}
            value={by}
            onValueChange={(next) => {
              setOver(null);
              setPinned(null);
              setBy(next);
            }}
            options={ways.map((value) => ({ value, label: t(WAY_LABEL[value]) }))}
          />
        )}
        <DayChart
          view={view}
          cuts={cuts}
          tones={tones}
          focus={cut && tone ? { cut, tone } : null}
          label={t(DAYS_LABEL[by])}
          onUnit={setUnit}
        />
        <div className="uso-who-used">
          {first && unit > 0 && (
            <p className="uso-say__more">
              {t("usageOverview.first.note", { tokens: formatTokensShort(t, locale, unit) })}
            </p>
          )}
          <CutList
            view={view}
            cuts={cuts}
            tones={tones}
            sources={sources}
            focus={cut?.key ?? null}
            pinned={pinned}
            onOver={setOver}
            onPin={setPinned}
            onAccount={onAccount}
          />
        </div>
      </section>
      {!first && (
        <>
          <UsageFacts view={view} cut={cut} />
          <WeekHours view={view} cut={cut} />
          <TokenKinds view={view} cut={cut} />
        </>
      )}
    </div>
  );
}

/** The period's number, or of the one alone on the page. */
function Say({
  view,
  cut,
  first,
  profile,
  aside,
}: {
  view: Overview;
  cut: UsageCut | null;
  first: boolean;
  /** Offer the agent's own usage page. */
  profile: boolean;
  aside: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org } = useOrg();
  const { tokens, responses } = cut ?? view;
  const compared = compareLine(t, locale, view, cut);
  return (
    <div className="uso-say">
      <div className="uso-say__head">
        <p className="uso-say__of">
          {cut ? cut.name : first ? t("usageOverview.first.title") : periodTitle(t, locale, view)}
        </p>
        {aside && <div className="ac-acts">{aside}</div>}
      </div>
      <p className="uso-say__number tabular">
        {formatTokensShort(t, locale, tokens)
          .split(/(\.)/)
          .map((part, i) =>
            part === "." ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: the number's pieces, in order
              <span key={i} className="uso-say__point">
                .
              </span>
            ) : (
              part
            ),
          )}
      </p>
      <p className="uso-say__unit">{tokensIn(t, locale, responses)}</p>
      {!first && compared && (
        <p className="uso-say__more">
          {compared}{" "}
          {profile && cut && (
            <Link
              to="/org/$orgId/agents/$agentId"
              params={{ orgId: org.id, agentId: cut.key }}
              search={{ tab: "usage" }}
              className="ac-link"
            >
              {t("usageOverview.details")}
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
