import type { UsageOverview } from "@agenteschat/client";
import { formatPercent, formatTokensShort } from "@agenteschat/client/lib/format";
import { type OverviewSource, partLine } from "@agenteschat/client/lib/usage-overview";
import {
  accountLimit,
  matchCuts,
  periodTitle,
  tokensIn,
  type UsageCut,
  type UsageCuts,
  type UsageWay,
} from "@agenteschat/client/lib/usage-parts";
import { Button, Dialog, DialogSearchList, ProviderLogo, RoleMark } from "@agenteschat/ui";
import { type CSSProperties, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { softBreaks } from "@/lib/soft-breaks";
import { AllAccounts, SourceLogo } from "./AccountRows";
import type { CutTones } from "./use-cut-tones";

const LIST_TITLE = {
  agents: "usageOverview.byAgent",
  departments: "team.chart.bySector",
  models: "usageOverview.byModel",
  accounts: "usageOverview.byAccount",
} as const satisfies Record<UsageWay, string>;

const SEARCH = {
  agents: "agentPicker.search",
  departments: "filters.search",
  models: "models.search",
  accounts: "models.search",
} as const satisfies Record<UsageWay, string>;

/** A model's raw id past these letters takes its row's width on a phone, its numbers under it. */
const RAW_LONG = 24;

/**
 * Who used the period, under its chart (ADR 0296, addendum of 2026-12-23): the pointer on one shows it alone on the
 * whole page, a press keeps it there. An account's press opens its own view.
 */
export function CutList({
  view,
  cuts,
  tones,
  sources,
  focus,
  pinned,
  onOver,
  onPin,
  onAccount,
}: {
  view: UsageOverview;
  cuts: UsageCuts<UsageWay>;
  tones: CutTones;
  sources: OverviewSource[];
  /** The one the page shows alone, and the one a press left there. */
  focus: string | null;
  pinned: string | null;
  onOver: (key: string | null) => void;
  onPin: (key: string | null) => void;
  onAccount: (key: string) => void;
}) {
  const { t } = useTranslation();
  const accounts = cuts.by === "accounts";
  return (
    <div className="uso-list">
      <ul className="uso-cuts" aria-label={t(LIST_TITLE[cuts.by])} onPointerLeave={() => onOver(null)}>
        {cuts.shown.map((c) => (
          <li
            key={c.key}
            data-on={focus === c.key || undefined}
            data-dim={(focus !== null && focus !== c.key) || undefined}
            style={{ "--tone": tones.alone(c.key) } as CSSProperties}
          >
            <Button
              variant="bare"
              className="uso-cut"
              aria-pressed={accounts ? undefined : pinned === c.key}
              onPointerEnter={(e) => e.pointerType === "mouse" && onOver(c.key)}
              onFocus={(e) => e.currentTarget.matches(":focus-visible") && onOver(c.key)}
              onBlur={() => onOver(null)}
              onClick={() => (accounts ? onAccount(c.key) : onPin(pinned === c.key ? null : c.key))}
            >
              <CutWords cut={c} by={cuts.by} tone={focus === c.key ? tones.alone(c.key) : tones.page.get(c.key)} />
            </Button>
          </li>
        ))}
        {cuts.rest && (
          <li data-dim={focus !== null || undefined}>
            <span className="uso-cut">
              <CutWords cut={cuts.rest} by={cuts.by} tone={tones.rest} />
            </span>
          </li>
        )}
      </ul>
      {accounts
        ? (cuts.all.length > cuts.shown.length || sources.some((s) => s.tokens === 0)) && (
            <AllAccounts sources={sources} total={view.tokens} onPick={onAccount} />
          )
        : cuts.all.length > cuts.shown.length && <EveryCut view={view} cuts={cuts} />}
    </div>
  );
}

function CutWords({ cut: c, by, tone, money }: { cut: UsageCut; by: UsageWay; tone?: string; money?: boolean }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const other = c.key === "other";
  const limit = c.source ? accountLimit(t, locale, c.source) : null;
  const raw = by === "models" && !/\s/.test(c.name);
  // An agent's face and a department's mark are their colour; anything else says its own.
  const coloured = by === "agents" || by === "departments";
  const swatch = tone && <i className="uso-cut__tone" style={{ background: tone }} aria-hidden="true" />;
  return (
    <>
      <span className="uso-cut__lead">
        {other ? (
          coloured && swatch
        ) : c.mark ? (
          <RoleMark {...c.mark} size={24} />
        ) : by === "agents" ? (
          <AgentAvatar agentId={c.key} name={c.name} size="sm" />
        ) : c.source ? (
          <SourceLogo source={c.source} size="chip" />
        ) : (
          <ProviderLogo id={c.provider ?? ""} size="chip" />
        )}
      </span>
      <span className="uso-cut__name" data-raw={raw ? (c.name.length > RAW_LONG ? "long" : "") : undefined}>
        {softBreaks(c.name, "@")}
      </span>
      <b className="uso-cut__value tabular">{formatTokensShort(t, locale, c.tokens)}</b>
      {c.sub && <small className="uso-cut__sub">{c.sub}</small>}
      {/* Not beside an account's limit, a bar too, which says what is left. */}
      {by !== "accounts" && tone && (
        <span className="uso-cut__part" aria-hidden="true">
          <i style={{ "--part": `${c.share * 100}%`, "--color": tone } as CSSProperties} />
        </span>
      )}
      <small className="uso-cut__share tabular">
        {!coloured && swatch}
        {money ? partLine(locale, c, c.share > 0 ? c.tokens / c.share : 0) : formatPercent(locale, c.share * 100)}
      </small>
      {limit && (
        <span className="uso-limit" data-level={limit.level}>
          {limit.left !== null && (
            <span className="uso-limit__bar" style={{ "--left": `${limit.left}%` } as CSSProperties} aria-hidden="true">
              <i />
              {limit.pace !== null && <b style={{ left: `${limit.pace}%` }} />}
            </span>
          )}
          <small>{limit.text}</small>
        </span>
      )}
    </>
  );
}

/** Every agent, department or model of the period, the folded ones too, with what the API keys charged for who sees money. */
function EveryCut({ view, cuts }: { view: UsageOverview; cuts: UsageCuts<UsageWay> }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { rows, searchable } = matchCuts(cuts, query);
  const title = t(LIST_TITLE[cuts.by]);
  const search = t(SEARCH[cuts.by]);
  return (
    <>
      <Button
        variant="link"
        aria-haspopup="dialog"
        aria-label={`${t("channel.long.more")} · ${title}`}
        onClick={() => {
          setQuery("");
          setOpen(true);
        }}
      >
        {t("channel.long.more")}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        subtitle={`${periodTitle(t, i18n.language, view)}: ${formatTokensShort(t, i18n.language, view.tokens)} ${tokensIn(t, i18n.language, view.responses)}`}
        className={searchable ? "uso-searchable" : undefined}
      >
        <DialogSearchList
          search={searchable}
          query={query}
          onQueryChange={setQuery}
          searchLabel={search}
          searchPlaceholder={search}
          listLabel={title}
          focusableList
          isEmpty={rows.length === 0}
          emptyText={t("common.noMatch", { q: query.trim() })}
        >
          <ul className="uso-cuts uso-cuts--all">
            {rows.map((c) => (
              <li key={c.key}>
                <span className="uso-cut">
                  <CutWords cut={c} by={cuts.by} money />
                </span>
              </li>
            ))}
          </ul>
        </DialogSearchList>
      </Dialog>
    </>
  );
}
