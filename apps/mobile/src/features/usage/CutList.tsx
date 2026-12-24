import type { UsageOverview } from "@agenteschat/client";
import { formatPercent, formatTokensShort } from "@agenteschat/client/lib/format";
import { breaksAfterAt } from "@agenteschat/client/lib/text";
import { OTHER_MODELS, type OverviewSource, partLine } from "@agenteschat/client/lib/usage-overview";
import {
  accountLimit,
  matchCuts,
  periodTitle,
  tokensIn,
  type UsageBy,
  type UsageCut,
  type UsageCuts,
} from "@agenteschat/client/lib/usage-parts";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import {
  Button,
  EmptyState,
  ProviderLogo,
  RowPressable,
  SearchField,
  SHEET_X,
  Sheet,
  SheetBar,
  Text,
  TOUCH,
} from "@/ui";
import { AgentFace } from "../shared/Face";
import { NoResults } from "../shared/FirstUse";
import { AccountRows, LimitLine, SourceLogo } from "./AccountRows";
import type { CutTones } from "./cut-tones";
import { Swatch } from "./parts";

const LIST_TITLE = {
  agents: "usageOverview.byAgent",
  models: "usageOverview.byModel",
  accounts: "usageOverview.byAccount",
} as const satisfies Record<UsageBy, string>;

const LEAD = 32;

/**
 * Who used the period, under its chart (ADR 0296, addendum of 2026-12-23): a tap leaves one alone on the whole page,
 * another gives every one back. An account's tap opens its own view.
 */
export function CutList({
  view,
  cuts,
  tones,
  sources,
  pinned,
  onPin,
  onAccount,
}: {
  view: UsageOverview;
  cuts: UsageCuts;
  tones: CutTones;
  sources: OverviewSource[];
  /** The one alone on the page. */
  pinned: string | null;
  onPin: (key: string | null) => void;
  onAccount: (key: string) => void;
}) {
  const accounts = cuts.by === "accounts";
  const more = cuts.all.length > cuts.shown.length || (accounts && sources.some((s) => s.tokens === 0));
  return (
    <View>
      {cuts.shown.map((c) => (
        <CutRow
          key={c.key}
          cut={c}
          by={cuts.by}
          tone={pinned === c.key ? tones.alone(c.key) : tones.page.get(c.key)}
          dim={pinned !== null && pinned !== c.key}
          {...(accounts ? {} : { selected: pinned === c.key })}
          onPress={() => (accounts ? onAccount(c.key) : onPin(pinned === c.key ? null : c.key))}
        />
      ))}
      {cuts.rest ? <CutRow cut={cuts.rest} by={cuts.by} tone={tones.rest} dim={pinned !== null} /> : null}
      {more ? (
        accounts ? (
          <AllAccounts sources={sources} total={view.tokens} onPick={onAccount} />
        ) : (
          <EveryCut view={view} cuts={cuts} />
        )
      ) : null}
    </View>
  );
}

function CutRow({
  cut: c,
  by,
  tone,
  dim = false,
  selected,
  money = false,
  onPress,
}: {
  cut: UsageCut;
  by: UsageBy;
  tone?: string | undefined;
  dim?: boolean;
  selected?: boolean;
  /** With what it would cost, for who sees money. */
  money?: boolean;
  onPress?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const other = c.key === OTHER_MODELS;
  const tokens = formatTokensShort(t, locale, c.tokens);
  const share = money
    ? partLine(locale, c, c.share > 0 ? c.tokens / c.share : 0)
    : formatPercent(locale, c.share * 100);
  const limit = c.source ? accountLimit(t, locale, c.source) : null;
  const content = (
    <>
      <View style={styles.lead}>
        {other ? (
          // An agent's face is its colour; anything else says its own at the row's end.
          by === "agents" && tone ? (
            <Swatch color={tone} />
          ) : null
        ) : by === "agents" ? (
          <AgentFace agentId={c.key} size={LEAD} live={false} />
        ) : c.source ? (
          <SourceLogo source={c.source} />
        ) : (
          <ProviderLogo id={c.provider ?? ""} size="sm" />
        )}
      </View>
      <View style={styles.words}>
        <View style={styles.line}>
          <Text variant="subhead" tone="ink" style={[styles.bold, styles.grow]}>
            {breaksAfterAt(c.name)}
          </Text>
          <Text variant="subhead" tone="ink" style={[styles.bold, styles.tabular]}>
            {tokens}
          </Text>
        </View>
        <View style={styles.line}>
          <Text variant="footnote" tone="muted" style={styles.grow}>
            {c.sub}
          </Text>
          <View style={styles.share}>
            {by !== "agents" && tone ? <Swatch color={tone} /> : null}
            <Text variant="footnote" tone="muted" style={styles.tabular}>
              {share}
            </Text>
          </View>
        </View>
        {limit ? <LimitLine {...limit} /> : null}
      </View>
    </>
  );
  const style = [styles.row, { opacity: dim ? 0.45 : 1 }];
  if (!onPress) return <View style={style}>{content}</View>;
  return (
    <RowPressable
      accessibilityRole="button"
      {...(selected === undefined ? {} : { accessibilityState: { selected } })}
      accessibilityLabel={[c.name, tokens, share, c.sub, limit?.text].filter(Boolean).join(", ")}
      onPress={onPress}
      style={style}
    >
      {content}
    </RowPressable>
  );
}

/** The button under a list and the sheet with all of it, which lives only while it is on screen. */
function MoreSheet({
  title,
  intro,
  tall = false,
  onGone,
  children,
}: {
  title: string;
  /** Pinned under the bar. */
  intro?: ReactNode;
  tall?: boolean;
  onGone?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [there, setThere] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button
        variant="text"
        size="sm"
        label={t("channel.long.more")}
        hint={title}
        onPress={() => {
          setThere(true);
          setOpen(true);
        }}
      />
      {there ? (
        <Sheet
          open={open}
          onClose={close}
          onGone={() => {
            setThere(false);
            onGone?.();
          }}
          {...(tall ? { detents: [0.8, 1] } : {})}
          header={
            <View>
              <SheetBar title={title} onClose={close} />
              {intro ? <View style={styles.intro}>{intro}</View> : null}
            </View>
          }
        >
          {children(close)}
        </Sheet>
      ) : null}
    </>
  );
}

/** Every agent or model of the period, the folded ones too, with what each would cost for who sees money. */
function EveryCut({ view, cuts }: { view: UsageOverview; cuts: UsageCuts }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [query, setQuery] = useState("");
  const { rows, searchable } = matchCuts(cuts, query);
  const search = t(cuts.by === "agents" ? "agentPicker.search" : "models.search");
  return (
    <MoreSheet
      title={t(LIST_TITLE[cuts.by])}
      tall={searchable}
      onGone={() => setQuery("")}
      intro={
        <>
          <Text variant="footnote" tone="muted">
            {`${periodTitle(t, locale, view)}: ${formatTokensShort(t, locale, view.tokens)} ${tokensIn(t, locale, view.responses)}`}
          </Text>
          {searchable ? (
            <SearchField
              value={query}
              onChangeText={setQuery}
              placeholder={search}
              accessibilityLabel={search}
              returnKeyType="search"
            />
          ) : null}
        </>
      }
    >
      {() =>
        rows.length > 0 ? (
          <View>
            {rows.map((c) => (
              <CutRow key={c.key} cut={c} by={cuts.by} money />
            ))}
          </View>
        ) : query.trim() ? (
          <NoResults title={t("filters.noResults")} label={t("filters.clearSearch")} onPress={() => setQuery("")} />
        ) : (
          <EmptyState size="inline" title={t("filters.noResults")} />
        )
      }
    </MoreSheet>
  );
}

/** Every account with its limits, the ones the period didn't use too. Each opens its own view once the sheet is gone. */
function AllAccounts({
  sources,
  total,
  onPick,
}: {
  sources: OverviewSource[];
  total: number;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <MoreSheet
      title={t("usageOverview.byAccount")}
      onGone={() => {
        if (picked) onPick(picked);
        setPicked(null);
      }}
    >
      {(close) => (
        <AccountRows
          sources={sources}
          total={total}
          onPick={(key) => {
            setPicked(key);
            close();
          }}
        />
      )}
    </MoreSheet>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 8, minHeight: TOUCH },
  lead: { width: LEAD, height: LEAD, marginTop: 4, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0 },
  line: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  share: { flexDirection: "row", alignItems: "center", gap: 8 },
  intro: { paddingHorizontal: SHEET_X, gap: 12, paddingBottom: 8 },
});
