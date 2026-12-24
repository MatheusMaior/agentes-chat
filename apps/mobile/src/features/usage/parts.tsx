import type { PlanAccountInfo, PlanUsage } from "@agenteschat/client";
import {
  accountName,
  accountWhose,
  type MeterSegment,
  type MeterWindow,
  planMeterText,
  planModelUsage,
} from "@agenteschat/client/lib/plan-usage";
import { planName } from "@agenteschat/client/lib/plans";
import { breaksAfterAt } from "@agenteschat/client/lib/text";
import {
  PLAN_ALMOST,
  PLAN_TONE,
  planAgeShown,
  planLevel,
  planLine,
  planState,
  planWindows,
  renewals,
  windowAmount,
} from "@agenteschat/ui/plan-state";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { type IconName, InfoHint, LineIcon, ProviderLogo, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { useColors } from "../shared/hooks";

/*
 * The usage views' pieces (ADR 0063), as the web draws them (`PlanMeter`, `PlanUsage.tsx`): a plan's
 * windows as bars and an account's head. The words come from the shared
 * `@agenteschat/client/lib/plan-usage`.
 */

export const openAgentUsage = (id: string) => router.push({ pathname: "/agent-usage/[id]", params: { id } });

type MeterUsage = {
  windows: readonly MeterWindow[];
  limited?: boolean;
  credits?: NonNullable<PlanUsage["credits"]>;
  at: string;
};

/**
 * The bar (`.ac-meter`): a tint track, the value, an estimated part in full tone over it, the "almost" mark. Ink unless
 * a plan's level gives it a `color` (a 6-digit hex: its part's tint adds an alpha to it). `segments`: the value split
 * from the left by agent, each in its colour (its light tone in the dark theme), a hairline of track between them.
 */
export function Meter({
  value,
  part,
  segments,
  label,
  mark,
  color,
}: {
  value: number;
  part?: number;
  segments?: readonly MeterSegment[];
  label: string;
  mark?: number;
  color?: string;
}) {
  const { colors: c, scheme } = useTheme();
  const tone = color ?? c.ink;
  const split = segments && segments.length > 0 ? segments : null;
  const parts = part !== undefined || split !== null;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(value) }}
      style={[styles.track, { backgroundColor: c.plate }]}
    >
      {/* A tick in the track, under the fill (the web's `Meter`): a bar past its mark goes on whole. */}
      {mark !== undefined ? <View style={[styles.mark, { left: `${mark}%`, backgroundColor: c.faint }]} /> : null}
      <View style={[styles.bar, { width: `${Math.min(100, value)}%`, backgroundColor: parts ? `${tone}4d` : tone }]} />
      {part !== undefined ? (
        <View style={[styles.bar, { width: `${Math.min(100, part)}%`, backgroundColor: tone }]} />
      ) : null}
      {split ? (
        <View style={styles.segs}>
          {split.map((g) => (
            <View
              key={g.key}
              style={{ width: `${Math.min(100, g.value)}%`, backgroundColor: scheme === "dark" ? g.light : g.deep }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * A plan's usage like the provider shows it (the web's `PlanMeter`): a bar per window, tightest first, with its
 * percentage and when it resets; "almost" from 80%, "at the limit until…" at 100%, and how old the numbers are. The
 * bars are ink until a window nears its limit (`planLevel`, `PLAN_TONE`): amber from 80%, red from 90% and at the
 * limit, each window by its own level and the words above by the plan's.
 * `compact` (an agent's month, Contas de IA, Você, Uso's other accounts): one line with the tightest windows ("semana
 * 40% · 5h 12%", after `label`), one bar for the fullest (split by agent, as a full meter's bar, when its window carries
 * `segments`), only near the limit when it renews, then how old the numbers are from 10 minutes (out of date past 6
 * hours); nothing while no window is known, unless the plan already refused a request ("No limite").
 */
export function PlanMeter({
  usage,
  compact = false,
  plain = false,
  label,
  children,
}: {
  usage: MeterUsage;
  compact?: boolean;
  /** No words above the bars on where the plan stands: what holds the meter already says it. */
  plain?: boolean;
  label?: string;
  /** An account's agents: between the bars and when they renew, which then shows once under them. */
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const text = planMeterText(t, i18n.language);
  const now = Date.now();
  const passed = (iso: string | undefined) => iso !== undefined && Date.parse(iso) <= now;
  if (compact) {
    const shown = planLine(usage, text, now);
    if (!shown) return null;
    const line = [label, shown.line, shown.age].filter(Boolean).join(" · ");
    const tone = c[PLAN_TONE[shown.level]];
    return (
      <View style={styles.meterCompact}>
        {line ? (
          <Text variant="caption" tone="muted" style={styles.tabular}>
            {line}
          </Text>
        ) : null}
        {shown.top ? (
          <Meter
            value={shown.top.used}
            label={text.window(shown.top)}
            mark={PLAN_ALMOST}
            color={tone}
            {...(shown.top.segments && !passed(shown.top.resetsAt) ? { segments: shown.top.segments } : {})}
          />
        ) : null}
        {shown.alert ? (
          <Text variant="caption" style={[styles.bold, { color: tone }]}>
            {shown.alert}
          </Text>
        ) : null}
      </View>
    );
  }
  const rows = planWindows(usage, now);
  const { state, until, used, paid } = planState(usage, now);
  const credits = usage.credits ? text.credits(usage.credits) : null;
  const said =
    state === "limited" ? text.limited(until) : paid ? text.paid(paid) : state === "almost" ? text.almost : null;
  const headline = plain ? null : said;
  const renews = children ? renewals(rows, text, now) : null;
  return (
    <View style={styles.meter}>
      {headline ? (
        <Text
          variant="small"
          style={[styles.bold, { color: c[PLAN_TONE[paid ? "almost" : planLevel(used, state === "limited")]] }]}
        >
          {headline}
        </Text>
      ) : null}
      {rows.map((w, i) => {
        const name = text.window(w);
        // A window that reset is empty again: its parts were the old window's. One read too long ago may have.
        const fresh = !passed(w.resetsAt) && !w.stale;
        const level = w.stale ? "ok" : planLevel(w.used);
        const tone = c[PLAN_TONE[level]];
        // Its part and, without an account's list inside, when it renews: one caption line under its bar.
        const caption = fresh
          ? [w.note, w.resetsAt && !children ? text.resets(w.resetsAt) : null].filter(Boolean).join(" · ")
          : "";
        return (
          <View key={`${w.kind}:${w.label ?? i}`} style={styles.window}>
            <View style={styles.windowLine}>
              <Text variant="small" tone="ink2" style={styles.grow}>
                {name}
              </Text>
              <Text variant="small" tone="muted" style={[styles.tabular, level !== "ok" && { color: tone }]}>
                {windowAmount(usage, w, text)}
              </Text>
            </View>
            {w.stale ? null : (
              <Meter
                value={w.used}
                label={name}
                mark={PLAN_ALMOST}
                color={tone}
                {...(w.part !== undefined && fresh ? { part: w.part } : {})}
                {...(w.segments && fresh ? { segments: w.segments } : {})}
              />
            )}
            {caption ? (
              <Text variant="caption" tone="muted">
                {caption}
              </Text>
            ) : null}
          </View>
        );
      })}
      {credits ? (
        <View style={styles.windowLine}>
          <Text variant="small" tone="ink2" style={styles.grow}>
            {credits.name}
          </Text>
          <Text variant="small" tone="muted" style={styles.tabular}>
            {credits.amount}
          </Text>
        </View>
      ) : null}
      {children}
      {children && renews ? (
        <Text variant="caption" tone="muted">
          {renews}
        </Text>
      ) : null}
      {planAgeShown(usage, now) ? (
        <Text variant="caption" tone="muted">
          {text.updated(usage.at)}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * One line per model at a limit of its own ("GLM-5.3 — Sem cota · renova sáb 18:00"), under the account's windows, as
 * the web's `PlanModels`: its name, then where its quota stands. Nothing while no model is at a limit.
 */
export function PlanModels({ usage, provider }: { usage: Pick<PlanUsage, "models"> | null; provider: string | null }) {
  const { t, i18n } = useTranslation();
  const rows = planModelUsage(t, i18n.language, usage, provider);
  if (rows.length === 0) return null;
  return (
    <View style={styles.models}>
      {rows.map((r) => (
        <View key={r.id} style={styles.windowLine}>
          <Text variant="small" tone="ink2">
            {r.label}
          </Text>
          <Text variant="caption" tone="danger" style={styles.grow}>
            {r.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** An account's head: the maker's mark, its name and plan, and whose it is. */
export function AccountHead({ account, extra }: { account: PlanAccountInfo; extra?: string | null }) {
  const { t } = useTranslation();
  const c = useColors();
  // The logo already names the maker: under the name only whose it is.
  const sub = [accountWhose(t, account), extra].filter(Boolean).join(" · ");
  // The maker's logo, the account and its plan on one line, whose it is under them at the row's width.
  return (
    <View style={styles.acctBox}>
      <View style={styles.acct}>
        <ProviderLogo id={account.provider ?? account.kind} size="sm" off={account.signedOut} />
        <View style={[styles.grow, styles.acctName]}>
          <Text variant="callout" tone="ink" style={styles.bold}>
            {breaksAfterAt(accountName(t, account))}
          </Text>
          {account.plan ? <Tag text={planName(account.plan)} color={c.muted} /> : null}
          {account.signedOut ? <Tag text={t("usageViews.signedOut")} color={c.warn} /> : null}
        </View>
      </View>
      {sub ? (
        <Text variant="small" tone="muted">
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A word beside an account's name (its plan, "saiu da conta"): only words in their tone, never a plate behind them,
 * as every state the app names.
 */
export function Tag({ text, color }: { text: string; color: string }) {
  return (
    <Text variant="caption" style={[styles.heavy, { color }]}>
      {text}
    </Text>
  );
}

/**
 * A card of the usage views: its icon and title (an ⓘ after it with what the card's numbers mean), then its body, then
 * an optional footer.
 */
export function UsageCard({
  icon,
  title,
  hint,
  aside,
  footer,
  footerHint,
  children,
}: {
  /** With `title`: the card's head. Neither: no head, its body first (Uso's answer, ADR 0296). */
  icon?: IconName;
  title?: string;
  hint?: { name: string; text: string };
  /** At the head's end, on its line (Uso's period). */
  aside?: ReactNode;
  footer?: string;
  /** An ⓘ after the footer's words, with the rest of the explanation. */
  footerHint?: { name: string; text: string };
  children: ReactNode;
}) {
  const { colors: c, shadows } = useTheme();
  const heading = (
    <Text variant="callout" tone="ink" accessibilityRole="header" style={[styles.grow, styles.heavy]}>
      {title}
    </Text>
  );
  return (
    // The kit's card surface (e1 and the lit top edge), as the other cards on these screens.
    <View style={[styles.card, { backgroundColor: c.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}>
      {title ? (
        <View style={styles.cardHead}>
          {/* On the title's line: a 16-point icon at the top of a 21-point line sat above its letters. */}
          {icon ? <LineIcon variant="callout" name={icon} size={16} color={c.muted} /> : null}
          {hint ? (
            <View style={styles.grow}>
              <InfoHint {...hint} variant="callout">
                {heading}
              </InfoHint>
            </View>
          ) : (
            heading
          )}
          {aside}
        </View>
      ) : null}
      {children}
      {footer ? (
        <View style={[styles.cardFoot, { borderTopColor: c.line }]}>
          {footerHint ? (
            <InfoHint {...footerHint} variant="caption">
              <Text variant="caption" tone="muted">
                {footer}
              </Text>
            </InfoHint>
          ) : (
            <Text variant="caption" tone="muted">
              {footer}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** A legend swatch in a source's tone. */
export function Swatch({ color }: { color: string }) {
  return <View style={[styles.swatch, { backgroundColor: color }]} />;
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  heavy: { fontWeight: "700" },
  tabular: { fontVariant: ["tabular-nums"] },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  bar: { position: "absolute", top: 0, bottom: 0, left: 0, borderRadius: 3 },
  mark: { position: "absolute", top: 0, bottom: 0, width: 2, marginLeft: -1, opacity: 0.6 },
  segs: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, flexDirection: "row", gap: 1 },
  meter: { gap: 10 },
  meterCompact: { gap: 4 },
  window: { gap: 4 },
  models: { gap: 4 },
  windowLine: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  acctBox: { gap: 4 },
  acct: { flexDirection: "row", alignItems: "center", gap: 12 },
  // The name wraps instead of losing its end, the plan's tag after it, on the next line when there's no room.
  acctName: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 7, rowGap: 4 },
  card: { borderRadius: 20, padding: 16, gap: 16 },
  cardHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  cardFoot: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
});
