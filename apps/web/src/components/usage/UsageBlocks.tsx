import type { UsageOverview } from "@agenteschat/client";
import { hourLabel } from "@agenteschat/client/lib/calendar";
import { formatTokensShort } from "@agenteschat/client/lib/format";
import {
  hourTip,
  type UsageCut,
  usageFacts,
  usageHours,
  usageKinds,
  weekdayName,
} from "@agenteschat/client/lib/usage-parts";
import { ChartTip, useElementWidth } from "@agenteschat/ui";
import { HOUR_STEPS, hourStep, WEEK_ROWS } from "@agenteschat/ui/usage/days";
import { type CSSProperties, type PointerEvent, type ReactNode, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

/*
 * Under the period's chart (ADR 0296, addendum of 2026-12-23): its numbers, the week by hour and what the tokens were,
 * of everything or of the one alone on the page. Their ink is `--tone`, the page's.
 */

interface PartProps {
  view: UsageOverview;
  /** The one alone on the page. */
  cut: UsageCut | null;
}

/** A heading and its sentence beside what they tell of. */
export function UsageBlock({
  title,
  text,
  aside,
  children,
}: {
  title: string;
  text?: ReactNode;
  /** Under the sentence. */
  aside?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section className="uso-block" aria-labelledby={id}>
      <div className="uso-block__head">
        <h3 id={id}>{title}</h3>
        {text && <p>{text}</p>}
        {aside}
      </div>
      {children && <div className="uso-block__body">{children}</div>}
    </section>
  );
}

export function UsageFacts({ view, cut }: PartProps) {
  const { t, i18n } = useTranslation();
  const facts = usageFacts(t, i18n.language, view, cut);
  if (facts.length === 0) return null;
  return (
    <dl className="uso-facts" aria-label={t("usageOverview.facts.label")}>
      {facts.map((f) => (
        <div key={f.key}>
          <dt>{f.label}</dt>
          <dd className="tabular">{f.value}</dd>
          {f.more && <dd className="uso-facts__more tabular">{f.more}</dd>}
        </div>
      ))}
    </dl>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** The week by hour, Monday first: how many answers left at each. */
export function WeekHours({ view, cut }: PartProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [box, width] = useElementWidth<HTMLDivElement>();
  const [on, setOn] = useState<{ at: number; x: number; y: number } | null>(null);
  const words = usageHours(t, locale, view, cut);
  const hours = cut ? cut.hours : view.hours;
  const max = words?.max ?? 0;
  const cells = useMemo(
    () =>
      WEEK_ROWS.map((start) => (
        <div key={start} className="uso-week__row">
          <span className="uso-week__day">{weekdayName(locale, start)}</span>
          {HOURS.map((h) => (
            <i
              key={h}
              data-at={start + h}
              style={{ "--k": HOUR_STEPS[hourStep(hours?.[start + h] ?? 0, max)] } as CSSProperties}
            />
          ))}
        </div>
      )),
    [locale, hours, max],
  );
  if (!words || !hours) return null;
  const over = (e: PointerEvent<HTMLElement>) => {
    const cell = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-at]") : null;
    if (!cell) return setOn(null);
    const at = Number(cell.dataset.at);
    if (on?.at !== at) setOn({ at, x: cell.offsetLeft + cell.offsetWidth / 2, y: cell.offsetTop });
  };
  return (
    <UsageBlock title={words.title} text={words.line}>
      <div
        className="uso-week"
        ref={box}
        role="img"
        aria-label={t("usageOverview.when.label")}
        onPointerMove={over}
        onPointerDown={over}
        onPointerLeave={() => setOn(null)}
      >
        {cells}
        <div className="uso-week__row uso-week__hours" aria-hidden="true">
          <span />
          {[0, 6, 12, 18].map((h) => (
            <span key={h}>{hourLabel(locale, h)}</span>
          ))}
        </div>
        <ChartTip above width={width} tip={on && { ...on, text: hourTip(t, locale, on.at, hours[on.at] ?? 0) }} />
      </div>
    </UsageBlock>
  );
}

/** From the lightest, what the tokens were. */
const KIND_STEPS = [0.3, 0.55, 0.78, 1];

export function TokenKinds({ view, cut }: PartProps) {
  const { t, i18n } = useTranslation();
  const kinds = usageKinds(t, i18n.language, view, cut);
  if (!kinds) return null;
  return (
    <UsageBlock title={t("usageOverview.inside.title")} text={kinds.line}>
      <div className="uso-kinds__bar" aria-hidden="true">
        {kinds.list.map((k, i) => (
          <i key={k.key} style={{ flexGrow: k.tokens, "--k": KIND_STEPS[i] } as CSSProperties} />
        ))}
      </div>
      <dl className="uso-kinds" aria-label={t("usageOverview.kinds.label")}>
        {kinds.list.map((k, i) => (
          <div key={k.key}>
            <dt>
              <i style={{ "--k": KIND_STEPS[i] } as CSSProperties} aria-hidden="true" />
              {k.label}
            </dt>
            <dd className="tabular">{formatTokensShort(t, i18n.language, k.tokens)}</dd>
          </div>
        ))}
      </dl>
    </UsageBlock>
  );
}
