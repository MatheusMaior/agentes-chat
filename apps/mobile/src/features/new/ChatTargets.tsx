import { writesDm } from "@agenteschat/client/lib/audience";
import { markTerms } from "@agenteschat/client/lib/search-filters";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useOrg } from "@/providers/org";
import { GROUPED_ROW, GroupedHeader, GroupedList, GroupedRow } from "@/ui";
import { router } from "@/ui/navigation";
import type { ConversationRow } from "../chats/logic";
import { AgentFace, Face } from "../shared/Face";
import { FirstUse, NoResults } from "../shared/FirstUse";
import { useDirectory, useMeId } from "../shared/hooks";
import { askTargets, chatDirectory, mayCreate, recipientPage } from "./logic";

/**
 * Who a conversation can start with, for the words typed: "Agents" and "People", each a grouped list under its
 * header in New's own rows (the face in the rows' 36 column, the name with the words found in it, the role, a
 * chevron), or a way to clear the search when nobody matches. Used by "Chat with…"; the parent lays it
 * out in a column with a gap.
 */
export function ChatTargets({
  q,
  recent,
  busy,
  invite = false,
  onAgent,
  onPerson,
  onClear,
}: {
  q: string;
  /** In New, show recent agents first and leave the create actions in charge of the empty state. */
  recent?: readonly ConversationRow[];
  busy?: ReadonlySet<string>;
  invite?: boolean;
  onAgent: (agentId: string) => void;
  onPerson: (userId: string) => void;
  /** Empties the search (a search that found nobody offers it). */
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const meId = useMeId();
  const { org } = useOrg();
  const typed = q.trim();
  // Only the agents my roles write to in DMs (ADR 0085 addendum of 2026-12-02).
  const dmAgents = useMemo(() => dir.agents.filter((a) => writesDm(org, a)), [dir.agents, org]);
  const find = useMemo(() => chatDirectory(dmAgents, dir.memberById.values(), meId), [dmAgents, dir.memberById, meId]);
  const found = useMemo(() => find(typed), [find, typed]);
  const byRecency = useMemo(() => recent && askTargets(dmAgents, recent), [dmAgents, recent]);
  const agents = !typed && byRecency ? byRecency : found.agents;
  if (!agents.length && !found.people.length && !invite && !dir.loading) {
    if (typed)
      return <NoResults title={t("common.noMatch", { q: typed })} label={t("filters.clearSearch")} onPress={onClear} />;
    if (recent) return null;
    return (
      <FirstUse
        place="people"
        size="panel"
        acts={mayCreate(org, "invite")}
        label={t("members.inviteTitle")}
        onPress={() => router.push("/invite-people")}
      />
    );
  }
  return (
    <>
      <Recipients
        query={typed}
        title={t("mobile.find.agents")}
        rows={agents}
        renderRow={(a) => {
          const working = busy?.has(a.id);
          return (
            <GroupedRow
              key={a.id}
              leading={
                <AgentFace agentId={a.id} size={GROUPED_ROW.lead} mode={working ? "run" : "idle"} live={false} />
              }
              label={a.name}
              {...(typed ? { labelParts: markTerms(a.name, [typed]) } : {})}
              {...(a.role?.trim() ? { sub: a.role.trim() } : {})}
              {...(working ? { value: t("taskManager.state.working") } : {})}
              chevron
              onPress={() => onAgent(a.id)}
            />
          );
        }}
      />
      <Recipients
        query={typed}
        title={t("mobile.new.people")}
        rows={found.people}
        renderRow={(p) => (
          <GroupedRow
            key={p.userId}
            leading={<Face who={{ type: "person", id: p.userId }} size={GROUPED_ROW.lead} />}
            label={p.name}
            {...(typed ? { labelParts: markTerms(p.name, [typed]) } : {})}
            chevron
            onPress={() => onPerson(p.userId)}
          />
        )}
      >
        {invite ? (
          <GroupedRow
            icon="members"
            label={t("members.inviteTitle")}
            sub={t("mobile.new.inviteHint")}
            chevron
            onPress={() => router.push("/invite-people")}
          />
        ) : null}
      </Recipients>
    </>
  );
}

/** Independent limits let a person reach the other group without paging through the whole workspace. */
function Recipients<T>({
  query,
  title,
  rows,
  renderRow,
  children,
}: {
  query: string;
  title: string;
  rows: readonly T[];
  renderRow: (row: T) => ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  // Reset only the page limit. Keying the whole group by query remounts every matching face on each keystroke.
  const [expanded, setExpanded] = useState<{ query: string; pages: number } | null>(null);
  if (expanded && expanded.query !== query) {
    setExpanded(null);
    return null;
  }
  if (!rows.length && !children) return null;
  const pages = expanded?.pages ?? 1;
  const { shown, remaining } = recipientPage(rows, pages);
  return (
    <View>
      <GroupedHeader>{title}</GroupedHeader>
      <GroupedList>
        {shown.map(renderRow)}
        {remaining > 0 ? (
          <GroupedRow
            label={t("mobile.activity.more")}
            value={String(remaining)}
            accent
            onPress={() => setExpanded({ query, pages: pages + 1 })}
          />
        ) : null}
        {children}
      </GroupedList>
    </View>
  );
}
