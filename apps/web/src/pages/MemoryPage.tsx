import type { Agent, Memory, MemoryKind } from "@agenteschat/client";
import { useMemory, useMemoryAction } from "@agenteschat/client";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { daysBetween, relativeTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { memoryLine } from "@agenteschat/client/lib/proposals";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Icon,
  type IconName,
  List,
  MenuItem,
  MoreMenu,
  overLimit,
  PageHeader,
  SearchField,
  Tabs,
  Textarea,
  Toolbar,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AskAgentButton } from "@/components/AskAgentButton";
import { HelpLink } from "@/components/HelpLink";
import { ErrorState, LoadingPage } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useTextLimit } from "@/hooks/useTextLimit";
import { useLandOn } from "@/lib/land-on";
import { lookOf } from "@/lib/look";
import { usePageTitle } from "@/lib/page-title";
import { AgentNotFound } from "./agent/pieces";
import "./memory.css";

export type MemoryTab = "known" | "lessons" | "archived";

/** Where a memory came from, in the app's language ("Escrito por Walter em #eng · 12 out"); else the server's text. */
export function memorySource(t: TFunction, language: string, m: Memory) {
  const o = m.origin;
  if (!o) return m.source;
  const tt = t as unknown as (key: string, options: Record<string, string>) => string;
  const how = tt(`memory.origin.${o.by}`, {
    name: o.name ?? tt("memory.origin.someone", { defaultValue: "a person" }),
    defaultValue: "",
  });
  if (!how) return m.source;
  // A memory from a code session names the session, never its conversation's channel (ADR 0215 §19).
  const where = o.session
    ? tt("memory.origin.inSession", { title: o.session, defaultValue: "" })
    : o.channel
      ? tt("memory.origin.inChannel", { channel: o.channel, defaultValue: ` in #${o.channel}` })
      : "";
  const date = new Date(o.at)
    .toLocaleDateString(language, { day: "numeric", month: "short", timeZone: "UTC" })
    .replace(".", "");
  return `${how}${where} · ${date}`;
}

export function inMemoryTab(m: Memory, tab: MemoryTab) {
  if (tab === "archived") return m.archived;
  if (m.archived) return false;
  return tab === "lessons"
    ? m.kind === "lesson" || m.kind === "preference"
    : m.kind === "fact" || m.kind === "decision";
}

/** The tab that lists a memory; none for a rule in force (rules have their own card on the agent's page). */
export const memoryTabOf = (m: Memory): MemoryTab | null =>
  (["archived", "lessons", "known"] as const).find((tab) => inMemoryTab(m, tab)) ?? null;

export function filterMemories(list: Memory[], tab: MemoryTab, query: string) {
  const q = query.trim().toLowerCase();
  return list.filter((m) => inMemoryTab(m, tab) && (!q || `${m.text} ${m.source}`.toLowerCase().includes(q)));
}

export const KIND_ICON: Record<MemoryKind, IconName> = {
  decision: "check",
  fact: "info",
  preference: "preference",
  lesson: "agent",
  rule: "flag",
};

/** A state in a memory's quiet line: its mark and its word, no pill. */
export function MemoryState({ icon, waiting, children }: { icon: IconName; waiting?: boolean; children: ReactNode }) {
  return (
    <span className="agp-mem__state" data-tone={waiting ? "waiting" : undefined}>
      <Icon name={icon} size={14} />
      {children}
    </span>
  );
}

/** A memory's trust, only where it is a state: from outside, or verified (a person or an outcome). */
export function MemoryTrust({ m }: { m: Memory }) {
  const { t } = useTranslation();
  if (m.lowTrust)
    return (
      <MemoryState icon="alert" waiting>
        {t("memory.lowTrust")}
      </MemoryState>
    );
  return m.verified ? <MemoryState icon="check">{t("memory.verified")}</MemoryState> : null;
}

/** "usado 9 vezes", "nunca usado", "sem uso há 40 dias" (archived and stale). */
export function usageLabel(t: TFunction, m: Memory, now = new Date()) {
  if (m.archived && m.lastUsedAt) return t("memory.unusedFor", { days: daysBetween(m.lastUsedAt, now) });
  return m.uses === 0 ? t("memory.used_zero") : t("memory.used", { count: m.uses });
}

/** An agent's memory: "O que a Ada sabe". `item`: the memory a link opened it at. */
export function MemoryPage({ agentId, item }: { agentId: string; item?: string }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(agentId);
  if (dir.loading) {
    return (
      <div className="page page--mid">
        <LoadingPage rows={5} />
      </div>
    );
  }
  if (!agent) {
    return (
      <div className="page page--mid">
        <AgentNotFound />
      </div>
    );
  }
  return <MemoryView agent={agent} item={item} />;
}

/**
 * Nothing to show of an agent's memory: its own face and a way to teach it when it holds `none` at all, a way out of
 * the search, or one line for a tab with nothing in it while the others have.
 */
export function NoMemories({
  agent,
  q,
  none,
  onClear,
}: {
  agent: Agent;
  q: string;
  none: boolean;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  if (q.trim())
    return (
      <EmptyState
        size="inline"
        actions={
          <Button size="sm" onClick={onClear}>
            {t("filters.clearSearch")}
          </Button>
        }
      >
        {t("memory.emptySearch", { q })}
      </EmptyState>
    );
  if (!none) return <EmptyState size="inline">{t("memory.emptyTab")}</EmptyState>;
  return (
    <EmptyState
      size="panel"
      agent={lookOf(agent) ?? true}
      title={t("memory.emptyTitle", { name: agent.name })}
      actions={<AskAgentButton agent={agent} variant="primary" />}
    >
      {/* What the right hand keeps is one person's alone, in any workspace. */}
      {t(isRightHand(agent) ? "memory.emptyTextPersonal" : modeKey(org, "memory.emptyText"))}
    </EmptyState>
  );
}

function MemoryView({ agent, item }: { agent: Agent; item?: string }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const memory = useMemory(org.id, agent.id);
  const action = useMemoryAction(org.id, agent.id);
  const g = agentGrammar(agent.name);
  usePageTitle([t("memory.title", g)]);
  const [picked, setTab] = useState<MemoryTab | null>(null);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Memory | null>(null);
  const all = memory.data ?? [];
  // The memory a link named: its tab shows until the person picks one, and it is landed on.
  const linked = all.find((m) => m.id === item);
  const tab = picked ?? (linked && memoryTabOf(linked)) ?? "known";
  const page = useRef<HTMLDivElement>(null);
  useLandOn(page, item, Boolean(linked));
  const items = filterMemories(all, tab, q);
  // A tab with nothing in it says no number.
  const count = (x: MemoryTab) => all.filter((m) => inMemoryTab(m, x)).length || undefined;

  return (
    <div className="page page--full" ref={page}>
      <Link to="/org/$orgId/agents/$agentId" params={{ orgId: org.id, agentId: agent.id }} className="ac-back">
        <Icon name="chevronLeft" />
        {t("memory.back", g)}
      </Link>
      <PageHeader title={t("memory.title", g)} meta={t(modeKey(org, "memory.subtitle"), g)} />

      <div className="tabs-bar">
        <Tabs
          value={tab}
          onValueChange={setTab}
          label={t("memory.tabsLabel")}
          items={[
            { value: "known", label: t("memory.tabs.known"), count: count("known") },
            { value: "lessons", label: t("memory.tabs.lessons"), count: count("lessons") },
            { value: "archived", label: t("memory.tabs.archived"), count: count("archived") },
          ]}
        >
          {null}
        </Tabs>
        {/* Nothing remembered yet: nothing to search (while it loads the field stays, so nothing jumps in). */}
        {!(memory.isSuccess && all.length === 0) && (
          <Toolbar
            search={
              <SearchField
                aria-label={t("memory.search")}
                placeholder={t("memory.searchPlaceholder", g)}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onClear={() => setQ("")}
                clearLabel={t("filters.clearSearch")}
              />
            }
          />
        )}
      </div>

      <List role="tabpanel" aria-label={t(`memory.tabs.${tab}`)}>
        {items.map((m) => (
          <article
            key={m.id}
            className="memory-item"
            data-item-id={m.id}
            aria-label={`${t(`memory.kinds.${m.kind}`)}: ${memoryLine(t, m)}`}
          >
            {/* One pill, its kind; the states quiet marks beside it; the ⋯ last. How it is used is its foot's. */}
            <div className="memory-item__top">
              <div className="row memory-item__marks">
                <Chip icon={KIND_ICON[m.kind]}>{t(`memory.kinds.${m.kind}`)}</Chip>
                <MemoryTrust m={m} />
                {m.pinned && <MemoryState icon="pin">{t("memory.pinned")}</MemoryState>}
              </div>
              <MoreMenu label={t(`memory.actions.${m.kind}`)}>
                <MenuItem icon="edit" onSelect={() => setEditing(m)}>
                  {t("memory.edit")}
                </MenuItem>
                <MenuItem icon="pin" onSelect={() => action.mutate({ type: "pin", id: m.id, pinned: !m.pinned })}>
                  {m.pinned ? t("memory.unpin") : t("memory.pin")}
                </MenuItem>
                <MenuItem
                  icon={m.archived ? "unarchive" : "archiveBox"}
                  onSelect={() => action.mutate({ type: "archive", id: m.id, archived: !m.archived })}
                >
                  {m.archived ? t("memory.restore") : t("memory.archive")}
                </MenuItem>
              </MoreMenu>
            </div>
            <p className="memory-item__text">{memoryLine(t, m)}</p>
            {m.supersedes && (
              <p className="small muted" style={{ margin: 0 }}>
                {t("memory.supersedes")} <span className="struck">{m.supersedes}</span>
              </p>
            )}
            <div className="row">
              <span className="memory-item__source small muted">
                {m.editedByUserId === me.user.id
                  ? t("memory.editedByYou", { when: relativeTime(t, i18n.language, m.updatedAt) })
                  : memorySource(t, i18n.language, m)}
              </span>
              <span className="memory-item__used">{usageLabel(t, m)}</span>
            </div>
          </article>
        ))}
        {memory.isError && !memory.data && <ErrorState error={memory.error} onRetry={() => void memory.refetch()} />}
        {memory.isSuccess && items.length === 0 && (
          <NoMemories agent={agent} q={q} none={all.length === 0} onClear={() => setQ("")} />
        )}
      </List>
      <p className="page__note">
        <HelpLink slug="memory">{t("memory.how")}</HelpLink>
      </p>

      <EditMemoryDialog
        memory={editing}
        onClose={() => setEditing(null)}
        onSave={(text) => {
          if (editing) action.mutate({ type: "edit", id: editing.id, text }, { onSuccess: () => setEditing(null) });
        }}
      />
    </div>
  );
}

function EditMemoryDialog({
  memory,
  onClose,
  onSave,
}: {
  memory: Memory | null;
  onClose: () => void;
  onSave: (text: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState("");
  const limit = useTextLimit(FIELD_LIMITS.memory);
  useEffect(() => setText(memory?.text ?? ""), [memory]);
  return (
    <Dialog
      open={memory !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t("memory.editTitle", { kind: memory ? t(`memory.kindsLower.${memory.kind}`) : "" })}
      closeLabel={t("common.close")}
      unsaved={memory !== null && text !== memory.text}
    >
      <DialogBody>
        <Field
          label={t("memory.text")}
          id="edit-text"
          hint={{
            name: t("common.about", { label: t("memory.text") }),
            text: t("memory.editHelp", { source: memory ? `${memorySource(t, i18n.language, memory)}.` : "" }),
          }}
        >
          <Textarea rows={3} limit={limit} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={!text.trim() || overLimit(text, limit)} onClick={() => onSave(text.trim())}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
