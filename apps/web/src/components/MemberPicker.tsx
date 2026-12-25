import type { Agent } from "@agenteschat/client";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { listsAgent, managesAgent } from "@agenteschat/client/lib/audience";
import { isRightHand, joinsChannels } from "@agenteschat/client/lib/right-hand";
import { Checkbox, Icon, InfoHint, ScrollArea, SearchField, Token, TokenList } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useDirectory } from "@/hooks/useDirectory";
import { useOrg } from "./org-context";

export type PickKey = `person:${string}` | `agent:${string}`;

export interface PickRow {
  key: PickKey;
  kind: "person" | "agent";
  id: string;
  name: string;
  sub: string;
}

/**
 * People and agents of the org as pickable rows, minus `exclude`, filtered by `query`. Agents only as far as my lists
 * show them (`listsAgent`), plus the ones in `keep` (already picked), so they can still be taken out. For a channel
 * (`channel`), only the agents that join channels (`joinsChannels`) and that I may place there: mine, or one I manage
 * (the server's `requirePlacesAgent`, ADR 0085 addendum of 2026-11-17). I am left out, as a channel adds who creates
 * it by itself; `me` lists me too, first (a task's assignees); `agents: false` lists people only.
 */
export function useMemberRows(
  query: string,
  exclude: Set<PickKey> = new Set(),
  keep?: Set<PickKey>,
  { channel = false, me: withMe = false, agents = true }: { channel?: boolean; me?: boolean; agents?: boolean } = {},
) {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const q = query.trim().toLowerCase();
  // Into a channel: the agents I answer for (myself or through a role, ADR 0085, addendum of 2026-11-21) or manage.
  const offered = (a: Agent) =>
    channel ? ownsAgentAs(a, me.user.id, dir.rolesOf(me.user.id)) || managesAgent(a) : listsAgent(org, a);
  const rows: PickRow[] = [
    ...dir.members
      .filter((m) => withMe || m.userId !== me.user.id)
      .sort((a, b) => Number(b.userId === me.user.id) - Number(a.userId === me.user.id))
      .map((m) => ({
        key: `person:${m.userId}` as PickKey,
        kind: "person" as const,
        id: m.userId,
        name: m.name,
        sub: m.email,
      })),
    ...(agents ? dir.agents : [])
      .filter((a) => (!channel || joinsChannels(a)) && (offered(a) || keep?.has(`agent:${a.id}`)))
      .map((a) => ({
        key: `agent:${a.id}` as PickKey,
        kind: "agent" as const,
        id: a.id,
        name: a.name,
        sub: `@${a.handle}`,
      })),
  ];
  return rows.filter((r) => !exclude.has(r.key) && (!q || `${r.name} ${r.sub}`.toLowerCase().includes(q)));
}

/** Searchable list rows with our checkbox (used inside a DialogSearchList). */
export function MemberPickerRows({
  rows,
  selected,
  onToggle,
}: {
  rows: PickRow[];
  selected: Set<PickKey>;
  onToggle: (key: PickKey, on: boolean) => void;
}) {
  return (
    <>
      {rows.map((r) => {
        const id = `pick-${r.key.replace(/[^a-zA-Z0-9]/g, "-")}`;
        return (
          <label key={r.key} htmlFor={id} className="scope-row">
            <Checkbox id={id} checked={selected.has(r.key)} onCheckedChange={(on) => onToggle(r.key, on)} />
            <ActorAvatar actor={{ type: r.kind, id: r.id }} size="sm" name={r.name} />
            {/* An agent's face already says it is one: its line is its handle, a person's their email. */}
            <span className="scope-row__text">
              <span>{r.name}</span>
              <span className="small muted">{r.sub}</span>
            </span>
          </label>
        );
      })}
    </>
  );
}

/**
 * The right hand atop a channel's add list (ADR 0137 §4): it is never a member, so its row has no box to tick, and
 * its line says a mention reaches it here and that it acts for whoever asked. Shown while the search is empty or
 * names it.
 */
export function RightHandPickRow({ query }: { query: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const right = dir.agents.find(isRightHand);
  const q = query.trim().toLowerCase();
  if (!right || !listsAgent(org, right)) return null;
  if (q && !`${right.name} @${right.handle}`.toLowerCase().includes(q)) return null;
  return (
    <div className="scope-row--fixed ac-iconline">
      <Icon name="at" size={18} className="scope-row__lead" />
      <ActorAvatar actor={{ type: "agent", id: right.id }} size="sm" name={right.name} />
      <span className="scope-row__text">
        <span>{right.name}</span>
        <span className="small muted">{t("channelMembers.rightHand", { handle: right.handle })}</span>
      </span>
    </div>
  );
}

/** "person:u1" → { userId: "u1" }; "agent:a1" → { agentId: "a1" }. */
export const memberOf = (key: PickKey) =>
  key.startsWith("agent:") ? { agentId: key.slice(6) } : { userId: key.slice(7) };

/**
 * Pick people and agents inside a form: the label (with an optional ⓘ hint), the picked ones as tokens (with
 * remove), then the search box, then the matching rows right under it in their own short scroll area.
 */
export function PeoplePicker({
  label,
  searchLabel,
  hint,
  emptyText,
  selected,
  onChange,
  channel = false,
  me = false,
  agents = true,
}: {
  label: string;
  searchLabel: string;
  hint?: string;
  /** Under the search when nothing matches what was typed. */
  emptyText: (query: string) => string;
  selected: Set<PickKey>;
  onChange: (next: Set<PickKey>) => void;
  /** Picking a channel's members: `useMemberRows`'s `channel`. */
  channel?: boolean;
  /** I am one of the rows too: `useMemberRows`'s `me`. */
  me?: boolean;
  /** Agents are rows too: `useMemberRows`'s `agents`. */
  agents?: boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const rows = useMemberRows(query, undefined, selected, { channel, me, agents });
  const all = useMemberRows("", undefined, selected, { channel, me, agents });
  const picked = all.filter((r) => selected.has(r.key));
  const toggle = (key: PickKey, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(key);
    else next.delete(key);
    onChange(next);
  };
  const hintId = `${searchLabel.replace(/\W+/g, "-")}-hint`;
  return (
    <div className="people-picker">
      {hint ? (
        <span className="ac-hintline">
          <span className="ac-field__label">{label}</span>
          <InfoHint name={t("common.about", { label })} id={hintId}>
            {hint}
          </InfoHint>
        </span>
      ) : (
        <span className="ac-field__label">{label}</span>
      )}
      {picked.length > 0 && (
        <TokenList label={label}>
          {picked.map((r) => (
            <li key={r.key}>
              <Token
                leading={<ActorAvatar actor={{ type: r.kind, id: r.id }} size="xs" name={r.name} />}
                removeLabel={t("common.removeName", { name: r.name })}
                onRemove={() => toggle(r.key, false)}
              >
                {r.name}
              </Token>
            </li>
          ))}
        </TokenList>
      )}
      <SearchField
        size="sm"
        aria-label={searchLabel}
        placeholder={searchLabel}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-describedby={hint ? hintId : undefined}
        onClear={() => setQuery("")}
        clearLabel={t("filters.clearSearch")}
      />
      <ScrollArea className="people-picker__results" role="region" aria-label={searchLabel}>
        {rows.length === 0 ? (
          <p className="small muted">{query.trim() ? emptyText(query) : t("aiHub.detail.nobody")}</p>
        ) : (
          <MemberPickerRows rows={rows} selected={selected} onToggle={toggle} />
        )}
      </ScrollArea>
    </div>
  );
}
