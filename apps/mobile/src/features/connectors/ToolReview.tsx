import {
  type ConnectorDef,
  type CustomServer,
  type MailAccount,
  type ToolDecision,
  useCustomServerAction,
  useCustomServers,
  useMailAction,
} from "@agenteschat/client";
import { levelOfUse, type ToolUse, toolGroups, toolUseOf, usesOf } from "@agenteschat/client/lib/connector-use";
import { instructionsView } from "@agenteschat/client/lib/custom-tools";
import { mailActionsChanged, mailActionsFrom, mailReviewTools } from "@agenteschat/client/lib/mail";
import { matchTool, type ReviewTool, reviewDecisions, reviewToolsOf } from "@agenteschat/client/lib/tool-review";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import {
  Button,
  Filters,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type IconName,
  InfoHint,
  Locked,
  RADIUS,
  SearchField,
  Segmented,
  Text,
  useToast,
} from "@/ui";
import { FoldedBody } from "../chat/FoldedBody";
import { RowBones } from "../roles/parts";
import { useColors, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { errorHaptic, successHaptic } from "../shared/parts";
import { Problem } from "./Problem";
import {
  catalogReviewTools,
  choicesOf,
  isNew,
  LEVEL_ORDER,
  levelCounts,
  reviewTarget,
  type ToolFilter,
  toolRows,
} from "./review";

/** Each tool level's mark in the choice of levels. */
const TOOL_LEVEL_ICON: Record<ToolDecision, IconName> = {
  read: "eye",
  write: "pen",
  approval: "shield",
  off: "eyeoff",
};

/**
 * A level's word in the color of what it means: what asks a person first in amber, what changes things on its own in
 * the label's ink; what only reads stays the quiet value, and an off tool's whole row is faint.
 */
const LEVEL_TONE: Partial<Record<ToolDecision, "amber" | "ink">> = { approval: "amber", write: "ink" };

/** Past this many tools the list gets its search field; fewer are read at a glance. */
const SEARCH_ABOVE = 15;

/** The segmented control holds this many segments on a phone's width; more become the list's sliding pills. */
const SEGMENTS_FIT = 4;

/** Segments carry their counts up to this many; past it the words alone fit. */
const COUNTS_FIT = 3;

const NONE: ReadonlySet<string> = new Set();

/**
 * A connection's tools (ADR 0016 addendum of 2026-12-10): grouped by how they work, what asks a person first on top
 * and what is off last, each group saying how many. A server's tool opens its three uses ("Usa sozinho", "Pede
 * aprovação", "Desligada"; a sensitive one only the last two) and the pick saves at once. Our catalog services' are
 * shown as their scopes class them, and so is a server's to who can't change it. `onInstructions`: a server's own
 * instructions are a row that opens their screen.
 */
export function ConnectionTools({
  connectionId,
  def,
  name,
  editable,
  onInstructions,
}: {
  connectionId: string;
  def: ConnectorDef | null;
  name: string;
  editable: boolean;
  onInstructions: () => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const servers = useCustomServers(orgId);
  const target = reviewTarget(
    connectionId,
    def,
    servers.data ?? (servers.isError ? [] : undefined),
    servers.isFetching,
  );
  if (target.kind === "server") {
    return (
      <ServerTools
        key={target.server.id}
        server={target.server}
        name={name}
        editable={editable}
        onInstructions={onInstructions}
      />
    );
  }
  // The rows' shape while the tools are read, never a bare spinner.
  if (target.kind === "loading")
    return (
      <GroupedList>
        <RowBones />
        <RowBones name={56} />
      </GroupedList>
    );
  const tools = target.kind === "catalog" ? catalogReviewTools(t, target.def) : [];
  return (
    <>
      {tools.length === 0 ? (
        <GroupedFooter>{t("toolReview.noTools")}</GroupedFooter>
      ) : (
        <ToolGroups tools={tools} levelOf={(x) => x.level} />
      )}
    </>
  );
}

/**
 * A server's tools, each use saved as it is picked: the tool moves to its new group at once, and goes back with the
 * failure said under the list if the save fails. A pick is a person's decision, so a "Nova" tool settles with it
 * (`confirmed`), its own level included. Under the tools: the server's instructions and asking it for new tools.
 */
function ServerTools({
  server,
  name,
  editable,
  onInstructions,
}: {
  server: CustomServer;
  name: string;
  editable: boolean;
  onInstructions: () => void;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const { save, refresh } = useCustomServerAction(orgId);
  const tools = useMemo(() => reviewToolsOf(t, server), [t, server]);
  // The picks on their way, each with its turn: only a tool's latest pick clears it, once its save is back.
  const [picks, setPicks] = useState<Record<string, { level: ToolDecision; turn: number }>>({});
  const turn = useRef(0);
  const [failed, setFailed] = useState<string | null>(null);
  const touched = useMemo(() => new Set(Object.keys(picks)), [picks]);
  const levelOf = (tool: ReviewTool) => picks[tool.name]?.level ?? tool.level;
  const settle = (tool: string, mine: number) =>
    setPicks((now) =>
      now[tool]?.turn === mine ? Object.fromEntries(Object.entries(now).filter(([key]) => key !== tool)) : now,
    );
  const setLevel = async (tool: ReviewTool, level: ToolDecision) => {
    const mine = ++turn.current;
    setFailed(null);
    setPicks((now) => ({ ...now, [tool.name]: { level, turn: mine } }));
    try {
      // The servers' list is read again before this returns (the mutation's own success): the row keeps its level.
      await save.mutateAsync({
        id: server.id,
        label: server.label,
        tools: reviewDecisions([tool], { [tool.name]: level }, new Set([tool.name])),
      });
    } catch {
      errorHaptic();
      setFailed(t("mobile.connectors.review.saveFailed", { name }));
    }
    settle(tool.name, mine);
  };
  const lookAgain = () => {
    setFailed(null);
    refresh.mutate(server.id, {
      onError: () => {
        errorHaptic();
        setFailed(t("mobile.connectors.review.refreshFailed"));
      },
    });
  };
  const instructionsOn = server.useInstructions ?? true;
  const instructions = instructionsView(t, i18n.language, server, instructionsOn);
  return (
    <>
      {server.toolsError ? <Problem text={t("toolReview.unreadable", { reason: server.toolsError })} /> : null}
      {tools.length === 0 ? (
        server.toolsError ? null : (
          <GroupedFooter>{t("toolReview.noTools")}</GroupedFooter>
        )
      ) : (
        <Locked when={refresh.isPending}>
          <ToolGroups
            tools={tools}
            levelOf={levelOf}
            {...(editable ? { onPick: (x: ReviewTool, level: ToolDecision) => void setLevel(x, level) } : {})}
            touched={touched}
          />
        </Locked>
      )}
      {failed ? <Problem key={failed} text={failed} /> : null}
      {/* What else the server has: its instructions (a screen of their own) and asking it again for its tools. */}
      {editable ? (
        <GroupedList>
          {instructions.kind === "shown" ? (
            <GroupedRow
              label={instructions.title}
              value={t(
                instructionsOn ? "mobile.connectors.review.instructionsOn" : "mobile.connectors.review.instructionsOff",
              )}
              chevron
              onPress={onInstructions}
            />
          ) : null}
          <GroupedRow
            label={
              refresh.isPending
                ? t("mobile.connectors.review.refreshing")
                : server.toolsError
                  ? t("common.retry")
                  : t("toolReview.refresh")
            }
            accent
            disabled={refresh.isPending}
            onPress={lookAgain}
          />
        </GroupedList>
      ) : null}
    </>
  );
}

/** "Ler de novo" alone, where a server's tools couldn't be read (its connection's screen): asks it again. */
export function RefreshToolsRow({ server }: { server: CustomServer }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { refresh } = useCustomServerAction(useOrgId());
  return (
    <GroupedRow
      label={refresh.isPending ? t("mobile.connectors.review.refreshing") : t("mobile.connectors.readAgain")}
      accent
      disabled={refresh.isPending}
      onPress={() =>
        refresh.mutate(server.id, {
          onError: () => {
            errorHaptic();
            toast({ title: t("mobile.connectors.review.refreshFailed"), icon: "x" });
          },
        })
      }
    />
  );
}

/**
 * A server by address's own instructions (the web's `ServerInstructions`, ADR 0016 addendum of 2026-11-22): the
 * setting (its title the switch's row, its ⓘ, its status) with the text in a well under it in the same card, as
 * written (outside words: nothing in them made a mention, a link or a chart), folded as a long text on a page is
 * (`FoldedBody`), faded while agents don't get it. The switch saves as it flips and goes back if the save fails. A
 * server that sends none says so in one row, no switch.
 */
export function ServerInstructions({ server, name }: { server: CustomServer; name: string }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const { save } = useCustomServerAction(orgId);
  // The switch while its save is on its way; the last flip wins.
  const [draft, setDraft] = useState<boolean | null>(null);
  const turn = useRef(0);
  const [failed, setFailed] = useState(false);
  // An older server leaves it out: on.
  const on = draft ?? server.useInstructions ?? true;
  const view = instructionsView(t, i18n.language, server, on);
  const flip = async () => {
    const next = !on;
    const mine = ++turn.current;
    setDraft(next);
    setFailed(false);
    try {
      await save.mutateAsync({ id: server.id, label: server.label, tools: [], useInstructions: next });
    } catch {
      if (mine === turn.current) {
        errorHaptic();
        setFailed(true);
      }
    }
    if (mine === turn.current) setDraft(null);
  };
  if (view.kind === "hidden") return null;
  if (view.kind === "none") {
    return (
      <GroupedList>
        <GroupedRow label={view.title} labelLines={0} sub={view.status} subLines={0} />
      </GroupedList>
    );
  }
  return (
    <View style={styles.stack}>
      <GroupedList>
        <GroupedRow
          label={view.title}
          labelLines={0}
          status={view.status}
          subLines={0}
          toggle={on}
          onPress={() => void flip()}
          hint={{ name: t("common.about", { label: view.title }), text: view.hint }}
        />
        <View style={styles.notesRoom}>
          <View style={[styles.notes, { backgroundColor: c.sunken }]}>
            <FoldedBody body={view.text} muted={view.faded} plain />
          </View>
        </View>
      </GroupedList>
      {failed ? <Problem text={t("mobile.connectors.review.saveFailed", { name })} /> : null}
    </View>
  );
}

/**
 * A mailbox's "O que faz", as on the web: each action at Consulta · Muda · Aprovação · Desligada (sending and
 * deleting only ask or are off), saved through the mailbox on Continuar (Salvar on its own).
 */
export function MailReview({
  account,
  onNext,
  onScreen = false,
}: {
  account: MailAccount;
  onNext: () => void;
  onScreen?: boolean;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { update } = useMailAction(orgId);
  const [levels, setLevels] = useState<Record<string, ToolDecision>>({});
  const [failed, setFailed] = useState(false);
  const tools = useMemo(() => mailReviewTools(t, account), [t, account]);
  const next = () => {
    const chosen = mailActionsFrom(tools, levels);
    if (!mailActionsChanged(account, chosen)) return onNext();
    setFailed(false);
    update.mutate(
      { accountId: account.id, ...chosen },
      {
        onSuccess: () => {
          successHaptic();
          onNext();
        },
        onError: () => {
          errorHaptic();
          setFailed(true);
        },
      },
    );
  };
  return (
    <>
      <InfoHint
        name={t("common.about", { label: account.address })}
        text={t("mail.toolsLead", { name: account.address })}
        variant="body"
      >
        <Text variant="body" tone="muted">
          {t("mail.toolsShort")}
        </Text>
      </InfoHint>
      <Locked when={update.isPending}>
        <ToolList
          tools={tools}
          levelOf={(x) => levels[x.name] ?? x.level}
          onPick={(x, level) => setLevels((now) => ({ ...now, [x.name]: level }))}
        />
      </Locked>
      {failed ? <Problem text={t("mail.actionsError")} /> : null}
      <Button
        variant="primary"
        wide
        label={onScreen ? t("common.save") : t("connectFlow.next")}
        loading={update.isPending}
        onPress={next}
      />
    </>
  );
}

/** Each use's mark in the choice of uses. */
const USE_ICON: Record<ToolUse, IconName> = { auto: "bolt", ask: "shield", off: "eyeoff" };

/**
 * The tools by how they work (`toolGroups`): "Pedem sua aprovação", "Mudam coisas sem perguntar", "Só consultam",
 * "Desligadas", each header with how many, a search over a long list. A tool no person decided yet says "Nova" under
 * its name, in amber; an off one is faint. A tap opens its uses in the app's choice, the one it has checked, and the
 * pick moves it to its group. Read-only (no `onPick`): the same groups without the choice.
 */
function ToolGroups({
  tools,
  levelOf,
  onPick,
  touched = NONE,
}: {
  tools: ReviewTool[];
  levelOf: (tool: ReviewTool) => ToolDecision;
  /** Absent: read-only. */
  onPick?: (tool: ReviewTool, level: ToolDecision) => void;
  /** Tools picked here whose save is on its way: no longer "Nova". */
  touched?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q).trim();
  const found = tools
    .map((tool) => ({ tool, match: matchTool(tool, query), level: levelOf(tool) }))
    .filter((x) => !query || x.match.ok);
  const groups = toolGroups(found);
  const anyNew = tools.some((x) => isNew(x, touched));
  const pick = (tool: ReviewTool) => {
    if (!onPick) return;
    const now = levelOf(tool);
    const uses = usesOf(tool);
    void pickOne({
      title: tool.label,
      note: tool.sensitive ? t("toolReview.sensitive") : undefined,
      value: toolUseOf(now),
      options: uses.map((use) => ({
        key: use,
        label: t(`connectorUse.use.${use}`),
        leading: { kind: "icon" as const, name: USE_ICON[use] },
      })),
    }).then((key) => {
      const use = uses.find((u) => u === key);
      if (!use) return;
      const level = levelOfUse({ level: now, suggested: tool.suggested }, use);
      // The level it has changes nothing, unless the tool is new: then it is the decision that settles it.
      if (level === now && !isNew(tool, touched)) return;
      onPick(tool, level);
    });
  };
  return (
    <View>
      {tools.length > SEARCH_ABOVE ? (
        <View style={styles.search}>
          <SearchField
            value={q}
            onChangeText={setQ}
            placeholder={t("toolReview.search")}
            accessibilityLabel={t("toolReview.search")}
          />
        </View>
      ) : null}
      {groups.map((g) => (
        <View key={g.level}>
          <GroupedHeader>{`${t(`connectorUse.group.${g.level}`)} · ${g.tools.length}`}</GroupedHeader>
          <GroupedList>
            {g.tools.map(({ tool, match }) => (
              <GroupedRow
                key={tool.name}
                label={tool.label}
                labelLines={2}
                faint={g.level === "off"}
                // "Nova" first; a tool found by its technical name shows that name under it.
                {...(isNew(tool, touched)
                  ? {
                      sub: t("toolReview.new"),
                      subTone: "amber" as const,
                      ...(match.tech ? { belowText: tool.name } : {}),
                    }
                  : match.tech
                    ? { sub: tool.name }
                    : {})}
                {...(onPick ? { menu: true, onPress: () => pick(tool) } : {})}
              />
            ))}
          </GroupedList>
        </View>
      ))}
      {groups.length === 0 && query ? (
        <GroupedFooter>{t("common.noMatch", { q: query })}</GroupedFooter>
      ) : anyNew ? (
        <GroupedFooter>{t("mobile.connectors.review.newHelp")}</GroupedFooter>
      ) : null}
    </View>
  );
}

/**
 * The tools as one list: a search over a long one, the levels they are at as a filter (Todas, then each level some
 * tool is at, with how many while they fit), then a row per tool, a subject's tools together. Each row says its level
 * on the right in that level's color; a tool no person decided yet says "Nova" under its name, in amber. A tap opens
 * the choice of levels, each with its mark and what it means, the one it has checked. Read-only (no `onPick`): the
 * same list without the choice.
 */
function ToolList({
  tools,
  levelOf,
  onPick,
  touched = NONE,
}: {
  tools: ReviewTool[];
  levelOf: (tool: ReviewTool) => ToolDecision;
  /** Absent: read-only. */
  onPick?: (tool: ReviewTool, level: ToolDecision) => void;
  /** Tools picked here whose save is on its way: no longer "Nova". */
  touched?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  const [filter, setFilter] = useState<ToolFilter>("all");
  // Changed while a level is filtered: they stay listed until the filter changes.
  const [stay, setStay] = useState<ReadonlySet<string>>(NONE);
  const counts = levelCounts(tools, levelOf);
  // The level being filtered keeps its segment while it only holds what moved away from it.
  const levels = LEVEL_ORDER.filter((level) => level === filter || counts.some((x) => x.level === level));
  const countOf = (level: ToolDecision) => counts.find((x) => x.level === level)?.count ?? 0;
  const segments = levels.length + 1;
  const withCounts = segments <= COUNTS_FIT;
  const rows = toolRows(t, tools, { query, filter, levelOf, stay });
  const searching = query.trim().length > 0;
  const anyNew = tools.some((x) => isNew(x, touched));
  const filterBy = (key: string) => {
    const next = key === "all" ? "all" : LEVEL_ORDER.find((level) => level === key);
    if (!next || next === filter) return;
    setFilter(next);
    setStay(NONE);
  };
  const items = [
    { key: "all", label: t("mobile.connectors.review.all"), ...(withCounts ? { count: tools.length } : {}) },
    ...levels.map((level) => ({
      key: level,
      label: t(`toolReview.short.${level}`),
      ...(withCounts ? { count: countOf(level) } : {}),
    })),
  ];
  // A tool's level in the app's choice: each level with its mark and what it means ("Só consulta" over "vê dados,
  // não muda nada"), the one it has checked; a sensitive tool says why it only asks or is off.
  const pick = (tool: ReviewTool) => {
    if (!onPick) return;
    const now = levelOf(tool);
    void pickOne({
      title: tool.label,
      note: tool.sensitive ? t("toolReview.sensitive") : undefined,
      value: now,
      options: choicesOf(tool).map((level) => {
        const [label, ...rest] = t(`toolReview.help.${level}`).split(": ");
        return {
          key: level,
          label: label ?? level,
          ...(rest.length ? { sub: rest.join(": ") } : {}),
          leading: { kind: "icon" as const, name: TOOL_LEVEL_ICON[level] },
        };
      }),
    }).then((key) => {
      const level = choicesOf(tool).find((l) => l === key);
      if (!level) return;
      // The level it has changes nothing, unless the tool is new: then it is the decision that settles it.
      if (level === now && !isNew(tool, touched)) return;
      if (filter !== "all") setStay((was) => new Set(was).add(tool.name));
      onPick(tool, level);
    });
  };
  const row = ({ tool, tech }: { tool: ReviewTool; tech: boolean }) => {
    const level = levelOf(tool);
    const tone = LEVEL_TONE[level];
    // "Nova" first; a tool found by its technical name shows that name under it.
    const under = isNew(tool, touched)
      ? { sub: t("toolReview.new"), subTone: "amber" as const, ...(tech ? { belowText: tool.name } : {}) }
      : tech
        ? { sub: tool.name }
        : {};
    return (
      <GroupedRow
        key={tool.name}
        label={tool.label}
        labelLines={2}
        faint={level === "off"}
        {...under}
        value={t(`toolReview.short.${level}`)}
        {...(tone ? { valueTone: tone } : {})}
        {...(onPick ? { menu: true, onPress: () => pick(tool) } : {})}
      />
    );
  };
  return (
    <View style={styles.stack}>
      {tools.length > SEARCH_ABOVE ? (
        <SearchField
          value={q}
          onChangeText={setQ}
          placeholder={t("toolReview.search")}
          accessibilityLabel={t("toolReview.search")}
        />
      ) : null}
      {/* A filter only where it splits something: tools at two levels at least. */}
      {levels.length < 2 ? null : segments <= SEGMENTS_FIT ? (
        <Segmented wide={withCounts ? true : "fit"} items={items} value={filter} onChange={filterBy} />
      ) : (
        <Filters items={items} value={filter} onChange={filterBy} />
      )}
      {/* The list and what is said under it, one block: the gap goes around them, never between. */}
      <View>
        {rows.length > 0 ? <GroupedList>{rows.map(row)}</GroupedList> : null}
        {rows.length === 0 && searching ? (
          <GroupedFooter>{t("common.noMatch", { q: query.trim() })}</GroupedFooter>
        ) : anyNew ? (
          <GroupedFooter>{t("mobile.connectors.review.newHelp")}</GroupedFooter>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // A sheet's rhythm between what stacks here (search, filter, list; a card and what went wrong with it).
  stack: { gap: 12 },
  search: { paddingTop: 16 },
  // The well sits a row's side room inside the card, its corners the card's less that room.
  notesRoom: { padding: GROUPED_ROW.padX },
  notes: { paddingVertical: 12, paddingHorizontal: 16, borderRadius: RADIUS.md, borderCurve: "continuous" },
});
