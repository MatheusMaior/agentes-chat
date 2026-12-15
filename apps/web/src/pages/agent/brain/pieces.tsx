import type { BrainSpeed } from "@agenteschat/client";
import { SPEEDS } from "@agenteschat/client/lib/brain-advanced";
import { autoContextLine, contextSize, isContextLimit } from "@agenteschat/client/lib/context-limits";
import { AUTO } from "@agenteschat/client/lib/providers";
import { cx, Icon, InfoHint, prefersReducedMotion, Radio, RadioGroup, Segmented, Switch } from "@agenteschat/ui";
import { Fragment, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * A setting on one line, as a settings list draws it: its name at the start, its value at the end before the way in (a
 * chevron to its screen, or down for what opens under it). Without `onOpen` it only says the value; without a value it
 * is a way on (another AI, back to the workspace's), in the same row and on the same edges.
 */
export function BrainLine({
  label,
  mark,
  inner = false,
  value,
  lead,
  onOpen,
  folds = false,
  opensDialog = false,
  open = false,
  controls,
  disabled = false,
}: {
  label: string;
  /** Before the name: what the line stands for (an AI's mark in "Add account"). */
  mark?: ReactNode;
  /** Under a line that folds open: its name starts past that line's mark. */
  inner?: boolean;
  /** Said at the line's end, before its chevron; none for a line that only leads somewhere. */
  value?: ReactNode;
  lead?: ReactNode;
  onOpen?: () => void;
  /** It opens under itself (`Fold`), not a screen of its own. */
  folds?: boolean;
  /** It opens a dialog of its own over this one; else it goes on to another screen of the same dialog. */
  opensDialog?: boolean;
  open?: boolean;
  /** The fold it opens. */
  controls?: string;
  /** Out of reach while something it changes is being saved. */
  disabled?: boolean;
}) {
  const body = (
    <>
      {mark ? (
        <span className="bd-line__k bd-line__k--mark">
          <span className="bd-line__mark" aria-hidden="true">
            {mark}
          </span>
          <span>{label}</span>
        </span>
      ) : (
        <span className="bd-line__k">{label}</span>
      )}
      <span className="bd-line__v">
        {lead}
        <span className="bd-line__text">{value}</span>
      </span>
    </>
  );
  if (!onOpen) return <div className="bd-line bd-line--still">{body}</div>;
  return (
    <button
      type="button"
      className={cx("bd-line", inner && "bd-line--inner")}
      disabled={disabled}
      onClick={onOpen}
      {...(folds
        ? { "aria-expanded": open, "aria-controls": controls }
        : opensDialog
          ? { "aria-haspopup": "dialog" as const }
          : {})}
    >
      {body}
      <Icon name={folds ? "chevronDown" : "chevronRight"} size={16} className="bd-line__chev" />
    </button>
  );
}

/** What a line opens under itself: it grows open and closes back, out of reach while closed. */
export function Fold({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return (
    <div className="bd-fold" id={id} data-open={open || undefined}>
      <div className="bd-fold__clip" inert={!open}>
        <div className="bd-fold__in">{children}</div>
      </div>
    </div>
  );
}

/** Velocidade: Padrão or Rápida, and what Rápida costs. */
export function SpeedField({ value, onChange }: { value: BrainSpeed; onChange: (value: BrainSpeed) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Segmented
        block
        label={t("agentPage.work.brain.speed")}
        value={value}
        onValueChange={onChange}
        options={SPEEDS.map((s) => ({ value: s, label: t(`agentPage.work.brain.speeds.${s}`) }))}
      />
      <p className="bd-fold__hint">{t("agentPage.work.brain.speedText")}</p>
    </>
  );
}

/** The context limit: Automático, then the sizes under the model's window, with what the chosen one means. */
export function ContextField({
  value,
  options,
  kind,
  onChange,
}: {
  value: number | null;
  options: readonly number[];
  /** The agent's program: "Automático" says where it summarises. */
  kind: string;
  onChange: (value: number | null) => void;
}) {
  const { t } = useTranslation();
  const shown = value !== null && options.includes(value) ? value : null;
  return (
    <>
      <Segmented
        block
        label={t("agentPage.work.brain.context")}
        value={shown === null ? AUTO : String(shown)}
        onValueChange={(v) => onChange(v === AUTO ? null : (options.find((n) => String(n) === v) ?? null))}
        options={[
          { value: AUTO, label: t("brain.auto.label") },
          ...options.map((n) => ({ value: String(n), label: contextSize(n) })),
        ]}
      />
      <p className="bd-fold__hint">
        {shown === null
          ? autoContextLine(t, kind)
          : isContextLimit(shown)
            ? t(`agentPage.work.brain.contextText.${shown}`)
            : t("agentPage.work.brain.advanced.context", { size: contextSize(shown) })}
      </p>
    </>
  );
}

/** One choice of a list of choices (the models, the computers): its name, its line, what it needs. */
export interface PickOption {
  value: string;
  label: string;
  description?: string;
  /** A third line, quieter: what it needs from the plan's account. */
  hint?: string;
  group?: string;
  disabled?: boolean;
  /** More words a search finds it by. */
  keywords?: string;
}

/** Past this many choices the list scrolls under a search. */
const PICKS_SEARCHED = 10;

/**
 * Choices as rows, the same rows as the accounts' without a mark (the border marks the one picked, no radio dot):
 * grouped under their maker where there are several, a long list under a search.
 */
export function PickList({
  options,
  value,
  onChange,
  label,
  searchLabel,
}: {
  options: readonly PickOption[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** The search's words, for a long list. */
  searchLabel?: string;
}) {
  const { t } = useTranslation();
  const dom = useId();
  const [query, setQuery] = useState("");
  const long = options.length > PICKS_SEARCHED && searchLabel !== undefined;
  // Each word on its own, so a maker's name and the model's ("nvidia free") find it in any order.
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length
    ? options.filter((o) => {
        const text = `${o.label} ${o.group ?? ""} ${o.keywords ?? ""}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
    : options;
  const grouped = new Set(options.map((o) => o.group ?? "")).size > 1;
  const row = (o: PickOption) => (
    <label
      key={o.value}
      htmlFor={`${dom}-${o.value}`}
      className="arrival-have__row bd-pick"
      data-state={o.value === value ? "checked" : "unchecked"}
      data-disabled={o.disabled ? "" : undefined}
    >
      <Radio value={o.value} id={`${dom}-${o.value}`} disabled={o.disabled} />
      <span className="arrival-have__text">
        <span className="arrival-have__title">{o.label}</span>
        {o.description && <span className="arrival-have__line">{o.description}</span>}
        {o.hint && <span className="arrival-have__line bd-pick__hint">{o.hint}</span>}
      </span>
    </label>
  );
  const groups: { name: string; rows: PickOption[] }[] = [];
  for (const o of shown) {
    const name = o.group ?? "";
    const group = groups.find((x) => x.name === name);
    if (group) group.rows.push(o);
    else groups.push({ name, rows: [o] });
  }
  const list =
    shown.length === 0 ? (
      <p className="arrival-have__none">{t("models.noResults")}</p>
    ) : (
      groups.map((x) => (
        <Fragment key={x.name || "-"}>
          {grouped && x.name && words.length === 0 && <p className="arrival-opts__label">{x.name}</p>}
          {x.rows.map(row)}
        </Fragment>
      ))
    );
  return (
    <RadioGroup className="arrival-have" aria-label={label} value={value} onValueChange={onChange}>
      {long ? (
        <>
          <label className="arrival-have__search">
            <Icon name="search" size={16} />
            <input
              type="search"
              value={query}
              placeholder={searchLabel}
              aria-label={searchLabel}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="arrival-have__scroll">{list}</div>
        </>
      ) : (
        list
      )}
    </RadioGroup>
  );
}

/**
 * The dialog's height glides from one screen to the next (`key` changes) instead of jumping: the box keeps its old
 * height for a frame, then eases to the new one. Nothing moves with reduced motion.
 */
export function useGlide<T extends HTMLElement>(key: unknown) {
  const ref = useRef<T>(null);
  const last = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new screen (`key`) glides from the last height
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = last.current;
    el.style.height = "";
    el.style.transition = "";
    const to = el.getBoundingClientRect().height;
    last.current = to;
    if (from === null || Math.abs(from - to) < 2 || prefersReducedMotion()) return;
    el.style.height = `${from}px`;
    void el.offsetHeight;
    el.style.transition = "height 280ms cubic-bezier(0.2, 0.8, 0.2, 1)";
    el.style.height = `${to}px`;
    const settle = () => {
      el.style.height = "";
      el.style.transition = "";
    };
    const timer = setTimeout(settle, 340);
    el.addEventListener("transitionend", settle, { once: true });
    return () => {
      clearTimeout(timer);
      el.removeEventListener("transitionend", settle);
    };
  }, [key]);
  // What changes inside one screen (a line opening, a note) moves where the next glide starts from.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      if (!el.style.height) last.current = el.getBoundingClientRect().height;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return ref;
}

/** "Só esta conta" (ADR 0041 §6): at a limit the agent waits for its own account instead of going on with the next. */
export function PinAccount({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="plan-replies">
      <span className="ac-hintline">
        <label htmlFor={id}>{t("agentPage.work.brain.pinned")}</label>
        <InfoHint name={t("common.about", { label: t("agentPage.work.brain.pinned") })}>
          {t("agentPage.work.brain.pinnedHint")}
        </InfoHint>
      </span>
      <Switch id={id} checked={on} onCheckedChange={onChange} />
    </div>
  );
}
