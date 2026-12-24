import { useVault, useVaultBulk, type VaultConnection, type VaultItem, type VaultOverview } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinNames, relativeTime } from "@agenteschat/client/lib/format";
import { webSettingsUrl } from "@agenteschat/client/lib/server";
import { vaultNoAgents } from "@agenteschat/client/lib/vault";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { serverUrl } from "@/lib/server";
import {
  Button,
  Chip,
  Filters,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type HeaderMenuItem,
  type IconName,
  IconTile,
  SearchField,
  Segmented,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { ROW_TILE } from "@/ui/IconTile";
import { router } from "@/ui/navigation";
import { openPage } from "../ai/parts";
import { chooseAction, Gap, SettingsPage } from "../settings/parts";
import { FirstUse, LoadFailed, NoResults } from "../shared/FirstUse";
import { useColors, useNow, useOrgId } from "../shared/hooks";
import { Loaded, MONO, successHaptic } from "../shared/parts";
import { SiteIcon } from "../shared/SiteIcon";
import {
  agentsSummary,
  connectionLine,
  connectionState,
  firstTab,
  hostOf,
  itemLine,
  KIND_ICON,
  kindsIn,
  type VaultKindFilter,
  type VaultTab,
  vaultCounts,
  vaultHref,
  vaultList,
} from "./logic";
import { useVaultNames } from "./parts";
import { openBulkAccess } from "./VaultAccessScreen";

/** Above this many items a tab gets its search (a few rows read faster than a search box). */
const SEARCH_FROM = 6;

/**
 * Settings › Vault (ADR 0144), as the web's: the team's items, the person's own and the password managers connected,
 * one view at a time. Each row says what it is, which agents use it and when it was last used, and opens its page.
 * New items start here; importing a passwords file happens on a computer (the web), and a row says so. "Select"
 * turns a tab's rows into choices, to change who has access to many items at once or delete them.
 */
export function VaultScreen() {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const vault = useVault(orgId);
  const bulk = useVaultBulk(orgId);
  const [tab, setTab] = useState<VaultTab | null>(null);
  // Choosing items to change or delete at once: null while the rows open their pages.
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const title = t("settings.section.vault");
  const data = vault.data;
  if (!data) {
    return (
      <SettingsPage title={title}>
        {vault.isError ? <LoadFailed onRetry={() => void vault.refetch()} size="page" /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  }
  const current = tab ?? firstTab(data);
  const counts = vaultCounts(data);
  // A new item starts where the person is: the team's tab adds to the team when they may, the person's own always.
  const adds = current === "personal" || (current === "team" && data.canManageTeam);
  const create = () => router.push(vaultHref.create(current === "team" ? "team" : "personal") as never);
  const inTab = current === "connections" ? [] : data.items.filter((i) => i.scope === current);
  // Only who edits a tab's items chooses them: their own, or the team's with the permission.
  const choosable = inTab.length > 0 && (current === "personal" || data.canManageTeam);
  const chosen = picked ? inTab.filter((i) => picked.has(i.id)) : [];
  const toggle = (id: string) =>
    setPicked((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const failed = (err: unknown) => toast({ title: errorText(t, err, i18n.language), icon: "x" });
  const remove = () =>
    Alert.alert(t("vault.bulk.deleteTitle", { count: chosen.length }), t("vault.bulk.deleteText"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("vault.bulk.deleteGo", { count: chosen.length }),
        style: "destructive",
        onPress: () =>
          bulk.mutate(
            { type: "delete", ids: chosen.map((i) => i.id) },
            {
              onSuccess: (r) => {
                successHaptic();
                toast({
                  title: [
                    t("vault.bulk.deleted", { count: r.count }),
                    r.kept ? t("vault.bulk.kept", { count: r.kept }) : "",
                  ]
                    .filter(Boolean)
                    .join(" "),
                });
                setPicked(null);
              },
              onError: failed,
            },
          ),
      },
    ]);
  const changeAccess = () => {
    const first = chosen[0];
    if (!first || current === "connections") return;
    openBulkAccess({ ids: chosen.map((i) => i.id), scope: current, access: first.access });
    setPicked(null);
  };
  const addChoices: HeaderMenuItem[] =
    current === "connections"
      ? []
      : [
          ...(adds
            ? [
                {
                  label: t("mobile.vault.newItem"),
                  icon: "plus",
                  sf: "plus",
                  onPress: create,
                } satisfies HeaderMenuItem,
                {
                  label: t("vault.env.open"),
                  icon: "paste",
                  sf: "doc.on.clipboard",
                  onPress: () => router.push(vaultHref.env(current === "team" ? "team" : "personal") as never),
                } satisfies HeaderMenuItem,
              ]
            : []),
          {
            label: t("mobile.vault.import.title"),
            icon: "laptop",
            sf: "laptopcomputer",
            onPress: () => openPage(webSettingsUrl(serverUrl(), orgId, "vault")),
          },
        ];
  const header = picked
    ? { action: { label: t("common.cancel"), onPress: () => setPicked(null) } }
    : {
        actions: [
          ...(choosable
            ? [
                {
                  icon: "checkc" as const,
                  sf: "checkmark.circle" as const,
                  label: t("vault.bulk.select"),
                  onPress: () => setPicked(new Set()),
                },
              ]
            : []),
          // Adding is one "+": a new item, keys pasted or read from a file, or a computer's import (on the web, open to
          // everyone as before). Its choices in the app's sheet too, where a pane's bar calls onPress (pane.tsx).
          ...(addChoices.length > 0
            ? [
                {
                  icon: "plus" as const,
                  sf: "plus" as const,
                  label: t("mobile.vault.newItem"),
                  onPress: () => chooseAction(t("mobile.vault.newItem"), addChoices, t("common.cancel")),
                  menu: addChoices,
                },
              ]
            : []),
        ],
      };
  return (
    // "+" in the bar, as every list that adds: the tabs keep their place whichever tab is shown. Choosing items, the
    // bar's word ends the choice and what to do with them is docked at the foot.
    <SettingsPage
      title={title}
      {...header}
      locked={bulk.isPending}
      {...(picked
        ? {
            bottom: (
              <View style={styles.bulk}>
                <Button
                  variant="secondary"
                  label={t("vault.bulk.access")}
                  disabled={chosen.length === 0 || bulk.isPending}
                  onPress={changeAccess}
                />
                <View style={styles.grow}>
                  <Button
                    variant="primary"
                    wide
                    label={chosen.length ? t("vault.bulk.deleteGo", { count: chosen.length }) : t("vault.bulk.delete")}
                    loading={bulk.isPending}
                    disabled={chosen.length === 0 || bulk.isPending}
                    onPress={remove}
                  />
                </View>
              </View>
            ),
          }
        : {})}
    >
      <Loaded>
        {/* Each tab says what it holds under it: no line for the whole page over the tabs. */}
        <View style={styles.tabs}>
          <Segmented
            wide="fit"
            size="page"
            items={[
              { key: "team", label: t("mobile.vault.tab.team"), count: counts.team },
              { key: "personal", label: t("mobile.vault.tab.personal"), count: counts.personal },
              { key: "connections", label: t("mobile.vault.tab.connections"), count: counts.connections },
            ]}
            value={current}
            onChange={(key) => {
              setTab(key as VaultTab);
              setPicked(null);
            }}
          />
        </View>
        {/* Another tab's rows fade in where the last one's were. */}
        <Loaded key={current}>
          {current === "connections" ? (
            <Connections data={data} />
          ) : (
            <Items
              data={data}
              tab={current}
              onNew={create}
              {...(picked ? { picking: { picked, toggle, all: (ids: string[]) => setPicked(new Set(ids)) } } : {})}
            />
          )}
        </Loaded>
      </Loaded>
    </SettingsPage>
  );
}

/** Items being chosen: which, one chosen or let go, and all of those shown at once. */
interface Picking {
  picked: ReadonlySet<string>;
  toggle: (id: string) => void;
  all: (ids: string[]) => void;
}

/** One tab of items: what it is for, a search and a kind filter when it holds enough, the rows. */
function Items({
  data,
  tab,
  onNew,
  picking,
}: {
  data: VaultOverview;
  tab: "team" | "personal";
  onNew: () => void;
  picking?: Picking;
}) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const [kind, setKind] = useState<VaultKindFilter>("all");
  const [q, setQ] = useState("");
  const all = data.items.filter((i) => i.scope === tab);
  const kinds = kindsIn(data.items, tab);
  const shown = vaultList(data.items, tab, kinds.length > 1 ? kind : "all", q);
  const mayAdd = tab === "personal" || data.canManageTeam;
  return (
    <>
      {all.length === 0 ? (
        <FirstUse
          place={tab === "personal" ? "vaultPersonal" : "vaultTeam"}
          size="panel"
          acts={mayAdd}
          label={t("mobile.vault.newItem")}
          onPress={onNew}
        />
      ) : (
        <>
          {all.length > SEARCH_FROM ? (
            <View style={styles.search}>
              <SearchField
                value={q}
                onChangeText={setQ}
                placeholder={t("mobile.vault.search")}
                accessibilityLabel={t("mobile.vault.search")}
              />
            </View>
          ) : null}
          {/* A short list reads faster than its filters: they come with the search. */}
          {kinds.length > 1 && all.length > SEARCH_FROM ? (
            <View style={styles.filters}>
              <Filters
                items={[
                  { key: "all", label: t("mobile.vault.kinds.all") },
                  ...kinds.map((k) => ({ key: k, label: t(`mobile.vault.kinds.${k}`) })),
                ]}
                value={kind}
                onChange={(k) => setKind(k as VaultKindFilter)}
              />
            </View>
          ) : (
            <Gap />
          )}
          {shown.length === 0 ? (
            <NoResults
              icon="filter"
              title={q.trim() ? t("common.noMatch", { q: q.trim() }) : t("vault.list.noMatch")}
              label={t("filters.clearAll")}
              onPress={() => {
                setQ("");
                setKind("all");
              }}
            />
          ) : (
            <>
              {picking && shown.some((i) => !picking.picked.has(i.id)) && shown.length > 1 ? (
                <>
                  <GroupedList>
                    <GroupedRow
                      icon="checkc"
                      label={t("vault.bulk.selectAll", { count: shown.length })}
                      onPress={() => picking.all(shown.map((i) => i.id))}
                    />
                  </GroupedList>
                  <Gap />
                </>
              ) : null}
              <GroupedList>
                {shown.map((item) => (
                  <ItemRow
                    key={item.id}
                    icon={KIND_ICON[item.kind]}
                    item={item}
                    now={now}
                    {...(picking ? { pick: { on: picking.picked.has(item.id), toggle: picking.toggle } } : {})}
                  />
                ))}
              </GroupedList>
            </>
          )}
        </>
      )}
    </>
  );
}

/**
 * An item's row: what it is, its source and state, which agents use it and its last use. `icon` is a prop of the row
 * itself so the list insets the line between rows past the icon, as it does for its own rows.
 */
function ItemRow({
  icon,
  item,
  now,
  pick,
}: {
  icon: IconName;
  item: VaultItem;
  now: number;
  /** Choosing items: a tap chooses this one or lets it go, instead of opening its page. */
  pick?: { on: boolean; toggle: (id: string) => void };
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const names = useVaultNames();
  const line = itemLine(item);
  const facts = [
    agentsSummary(t, item.access, names),
    item.lastUsedAt
      ? t("mobile.vault.usedAt", { when: relativeTime(t, i18n.language, item.lastUsedAt, new Date(now)) })
      : t("mobile.vault.neverUsed"),
  ].join(" · ");
  const chips = item.sourceName !== null || item.missing;
  const host = item.kind === "login" ? hostOf(item.website) : null;
  return (
    <GroupedRow
      {...(host
        ? { leading: <SiteIcon host={host} size={ROW_TILE} tile fallback={<IconTile icon={icon} />} /> }
        : { icon })}
      label={item.title}
      {...(line ? { sub: line } : {})}
      belowText={facts}
      media
      below={
        <>
          {item.kind === "key" && item.keyName ? (
            <Text numberOfLines={1} style={[styles.code, { color: c.ink2 }]}>
              {item.keyName}
            </Text>
          ) : null}
          {chips ? (
            <View style={styles.chips}>
              {item.sourceName ? <Chip icon="bolt" label={item.sourceName} /> : null}
              {item.missing ? <Chip icon="wait" label={t("mobile.vault.missing")} /> : null}
            </View>
          ) : null}
        </>
      }
      {...(pick
        ? { checked: pick.on, onPress: () => pick.toggle(item.id) }
        : { chevron: true, onPress: () => router.push(vaultHref.item(item.id) as never) })}
    />
  );
}

/** The password managers this person sees connected, then one row per source to connect. */
function Connections({ data }: { data: VaultOverview }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  return (
    <>
      {data.connections.length > 0 ? (
        <>
          <GroupedHeader>{t("mobile.vault.connections.connected")}</GroupedHeader>
          <GroupedList>
            {data.connections.map((conn) => (
              <ConnectionRow key={conn.id} icon="bolt" conn={conn} now={now} />
            ))}
          </GroupedList>
        </>
      ) : null}
      <GroupedHeader
        hint={{
          name: t("common.about", { label: t("mobile.vault.connections.add") }),
          text: t("mobile.vault.connections.help"),
        }}
      >
        {t("mobile.vault.connections.add")}
      </GroupedHeader>
      {data.sources.length === 0 ? (
        <GroupedFooter>{t("mobile.vault.connections.none")}</GroupedFooter>
      ) : (
        <GroupedList>
          {data.sources.map((s) => (
            <GroupedRow
              key={s.kind}
              icon="bolt"
              label={t("mobile.vault.connect.title", { name: s.name })}
              sub={joinNames(
                s.kinds.map((k) => t(`mobile.vault.kinds.${k}`)),
                t,
              )}
              chevron
              onPress={() => router.push(vaultHref.connect(s.kind) as never)}
            />
          ))}
        </GroupedList>
      )}
    </>
  );
}

function ConnectionRow({ icon, conn, now }: { icon: IconName; conn: VaultConnection; now: number }) {
  const { t, i18n } = useTranslation();
  const state = connectionState(conn);
  return (
    <GroupedRow
      icon={icon}
      label={conn.name}
      sub={connectionLine(t, i18n.language, conn, new Date(now))}
      subLines={2}
      media
      below={
        <>
          <View style={styles.chips}>
            <Chip icon={state.icon} label={t(state.key)} />
            <Chip
              icon={conn.scope === "personal" ? "lock" : "members"}
              label={conn.scope === "personal" ? t("mobile.vault.tab.personal") : t("mobile.vault.tab.team")}
            />
          </View>
          {vaultNoAgents(conn.access) ? (
            <Text variant="small" tone="muted">
              {t("vault.connections.noAgents")}
            </Text>
          ) : null}
        </>
      }
      chevron
      onPress={() => router.push(vaultHref.connection(conn.id) as never)}
    />
  );
}

const styles = StyleSheet.create({
  bulk: { flexDirection: "row", gap: 10 },
  grow: { flex: 1, minWidth: 0 },
  // On the page's edge, where the cards under them start.
  tabs: { paddingTop: 8, paddingBottom: 4 },
  search: { paddingTop: 12, paddingBottom: 4 },
  // The pills scroll to the screen's edges; their row has its own inset.
  filters: { marginHorizontal: -16, paddingTop: 10, paddingBottom: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 },
  code: { fontFamily: MONO, fontSize: 12, lineHeight: 17, paddingTop: 2 },
});
