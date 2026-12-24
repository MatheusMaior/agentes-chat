import type { ToolDecision } from "@agenteschat/client";
import { formatInt } from "@agenteschat/client/lib/format";
import {
  bySubject,
  countLevels,
  levelSummary,
  matchTool,
  REVIEW_LEVELS,
  type ReviewTool,
  SENSITIVE_LEVELS,
} from "@agenteschat/client/lib/tool-review";
import {
  HappyAgent,
  Icon,
  SearchField,
  Segmented,
  ToolLevelBar,
  type ToolLevelKind,
  ToolLevelStrip,
  ToolLevelSwatch,
} from "@agenteschat/ui";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * The connector tool review: the levels the tools already work at (they come
 * in with one, ADR 0016 addendum of 2026-12-09), then every subject with its
 * pixel strip and a short summary; expanding shows the tools with one control
 * each (Consulta · Muda · Aprovação · Desligada; sensitive tools only
 * Aprovação · Desligada). A tool whose level was a guess says "Nova" until a
 * person picks one. One search across subjects. Read-only (the agent page)
 * shows each level instead of the control.
 */

/** A level as a small pixel swatch and its short name (read-only rows). */
export function LevelTag({ level }: { level: ToolLevelKind }) {
  const { t } = useTranslation();
  return (
    <span className="tr-tag" title={t(`toolReview.help.${level}`)}>
      <ToolLevelSwatch level={level} />
      {t(`toolReview.choice.${level}`)}
    </span>
  );
}

function LevelControl({
  tool,
  value,
  onChange,
}: {
  tool: ReviewTool;
  value: ToolDecision;
  onChange: (level: ToolDecision) => void;
}) {
  const { t } = useTranslation();
  const opts = tool.levels ?? (tool.sensitive ? SENSITIVE_LEVELS : REVIEW_LEVELS);
  return (
    <Segmented
      size="sm"
      className="tr-seg"
      label={t("toolReview.levelOf", { name: tool.label })}
      value={value}
      onValueChange={onChange}
      options={opts.map((l) => ({
        value: l,
        label: t(`toolReview.short.${l}`),
        title: t(`toolReview.help.${l}`),
        mark: <ToolLevelSwatch level={l} />,
      }))}
    />
  );
}

function ToolRow({
  tool,
  level,
  showTech,
  isNew,
  onLevel,
}: {
  tool: ReviewTool;
  level: ToolDecision;
  showTech: boolean;
  /** Its level was a guess and no one picked one yet: "Nova", with why on hover. */
  isNew?: boolean;
  /** Absent: read-only. */
  onLevel?: (level: ToolDecision) => void;
}) {
  const { t } = useTranslation();
  const title = [tool.description, tool.name, tool.sensitive ? t("toolReview.sensitive") : ""]
    .filter(Boolean)
    .join("\n");
  return (
    <div className="tr-row" data-row={tool.name} data-off={level === "off" || undefined} title={title}>
      <span className="tr-row__t">
        <span className="tr-row__line">
          <span className="tr-row__nm">{tool.label}</span>
          {isNew && (
            <span
              className="tr-new"
              title={t(`toolReview.reason.${tool.reason ?? "unknown"}`, {
                defaultValue: t("toolReview.reason.unknown"),
              })}
            >
              {t("toolReview.new")}
            </span>
          )}
        </span>
        {showTech && <span className="tr-row__tech">{tool.name}</span>}
      </span>
      <span className="tr-row__ctl">
        {onLevel ? <LevelControl tool={tool} value={level} onChange={onLevel} /> : <LevelTag level={level} />}
      </span>
    </div>
  );
}

/** One subject: name, how many tools, the pixel strip and the summary; open shows its tools. */
function Subject({
  label,
  tools,
  all,
  levelOf,
  isNew,
  open,
  onToggle,
  query,
  onLevel,
}: {
  label: string;
  /** The tools shown (search hits). */
  tools: { tool: ReviewTool; tech: boolean }[];
  /** Every tool of the subject (strip and summary). */
  all: ReviewTool[];
  levelOf: (tool: ReviewTool) => ToolDecision;
  isNew?: (tool: ReviewTool) => boolean;
  open: boolean;
  onToggle: () => void;
  query: string;
  onLevel?: (tool: ReviewTool, level: ToolDecision) => void;
}) {
  const { t } = useTranslation();
  const levels = all.map(levelOf);
  const summary = levelSummary(t, countLevels(levels.map((level) => ({ level }))));
  const fresh = isNew ? all.filter(isNew).length : 0;
  return (
    <section className="tr-subj" data-open={open || undefined} aria-label={label}>
      <button type="button" className="tr-subj__h" aria-expanded={open} onClick={onToggle}>
        <span>
          <b>{label}</b>
          <small>
            {query
              ? t("toolReview.subjectHits", { hits: tools.length, count: all.length })
              : t("toolReview.subjectCount", { count: all.length })}
            {summary && ` · ${summary}`}
            {fresh > 0 && (
              <>
                {" · "}
                <span className="tr-new">{t("toolReview.newCount", { count: fresh })}</span>
              </>
            )}
          </small>
        </span>
        <ToolLevelStrip levels={levels} label={summary} className="tr-subj__strip" />
        <Icon name="chevronRight" className="tr-subj__chev" />
      </button>
      {open && (
        <div className="tr-subj__b">
          {tools.map(({ tool, tech }) => (
            <ToolRow
              key={tool.name}
              tool={tool}
              level={levelOf(tool)}
              showTech={tech}
              isNew={isNew?.(tool)}
              onLevel={onLevel ? (l) => onLevel(tool, l) : undefined}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** Subjects of tools, searchable; with `onLevel` each row has the control, without it shows the level. */
export function ToolSubjects({
  tools,
  levelOf,
  isNew,
  onLevel,
  query,
  emptyText,
}: {
  tools: ReviewTool[];
  levelOf: (tool: ReviewTool) => ToolDecision;
  /** A tool marked "Nova" (its level was a guess and no one picked one). */
  isNew?: (tool: ReviewTool) => boolean;
  onLevel?: (tool: ReviewTool, level: ToolDecision) => void;
  query: string;
  emptyText?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const groups = bySubject(t, tools)
    .map((g) => ({
      ...g,
      hits: g.tools.map((tool) => ({ tool, ...matchTool(tool, query) })).filter((m) => m.ok),
    }))
    .filter((g) => g.hits.length > 0);
  if (groups.length === 0) {
    return <div className="tr-empty">{emptyText ?? t("common.noMatch", { q: query.trim() })}</div>;
  }
  return (
    <div className="tr-subjects">
      {groups.map((g) => (
        <Subject
          key={g.subject}
          label={g.label}
          tools={g.hits}
          all={g.tools}
          levelOf={levelOf}
          isNew={isNew}
          open={query.trim() ? true : open.has(g.subject)}
          onToggle={() => {
            if (query.trim()) return;
            setOpen((s) => {
              const next = new Set(s);
              if (next.has(g.subject)) next.delete(g.subject);
              else next.add(g.subject);
              return next;
            });
          }}
          query={query.trim()}
          onLevel={onLevel}
        />
      ))}
    </div>
  );
}

/** The search field over the subjects. */
export function ToolSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <SearchField
      className="tr-search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onClear={() => onChange("")}
      clearLabel={t("toolReview.clearSearch")}
      placeholder={t("toolReview.search")}
      aria-label={t("toolReview.search")}
    />
  );
}

/** The done card: the agent, happy; the proportion bar of the levels the tools work at and its legend. */
function DoneCard({ name, counts }: { name: string; counts: Record<ToolLevelKind, number> }) {
  const { t, i18n } = useTranslation();
  return (
    <section className="tr-done" aria-label={t("toolReview.doneTitle")}>
      <HappyAgent className="tr-done__agent" />
      <div>
        <h4 className="tr-done__title">{t("toolReview.doneTitle")}</h4>
        <p className="tr-done__sub">{t("toolReview.doneSub", { name })}</p>
      </div>
      <ToolLevelBar counts={counts} label={levelSummary(t, counts)} className="tr-done__bar" />
      <div className="tr-legend">
        {REVIEW_LEVELS.filter((l) => l !== "off" || counts.off > 0).map((l) => (
          <span key={l} data-level={l}>
            <ToolLevelSwatch level={l} />
            <b>{formatInt(i18n.language, counts[l])}</b> {t(`toolReview.legend.${l}`, { count: counts[l] })}
          </span>
        ))}
      </div>
    </section>
  );
}

export interface ToolReviewState {
  levels: Record<string, ToolDecision>;
  /** "Nova" tools the person picked a level for here: saved as set by a person. */
  decided: Set<string>;
}

/**
 * The review's body: the done card (the levels the tools work at), then every
 * tool by subject. The parent owns the state (it saves on Continuar).
 */
export function ToolReview({
  name,
  tools,
  state,
  onChange,
}: {
  /** The connector's name. */
  name: string;
  tools: ReviewTool[];
  state: ToolReviewState;
  onChange: (state: ToolReviewState) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  const levelOf = (tool: ReviewTool) => state.levels[tool.name] ?? tool.level;
  const isNew = (tool: ReviewTool) => tool.pending && !state.decided.has(tool.name);
  const setLevel = (tool: ReviewTool, level: ToolDecision) =>
    onChange({
      levels: { ...state.levels, [tool.name]: level },
      decided: tool.pending ? new Set([...state.decided, tool.name]) : state.decided,
    });
  const counts = countLevels(tools.map((x) => ({ level: levelOf(x) })));
  return (
    <div className="tr">
      {tools.length > 0 && <DoneCard name={name} counts={counts} />}
      <section className="tr-all" aria-labelledby="tr-all-h">
        <h3 id="tr-all-h" className="tr-all__h">
          {t("toolReview.all", { count: tools.length })}
        </h3>
        <ToolSearch value={q} onChange={setQ} />
        <ToolSubjects tools={tools} levelOf={levelOf} isNew={isNew} onLevel={setLevel} query={query} />
      </section>
    </div>
  );
}

/** A read-only view by subject (the agent page's "Ver"): levels shown, searchable. */
export function ToolLevelsView({ tools }: { tools: ReviewTool[] }) {
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  return (
    <div className="tr">
      <ToolSearch value={q} onChange={setQ} />
      <ToolSubjects tools={tools} levelOf={(x) => x.level} query={query} />
    </div>
  );
}
