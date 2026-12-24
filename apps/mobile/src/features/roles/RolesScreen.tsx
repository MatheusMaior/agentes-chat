import type { OrgRole } from "@agenteschat/client";
import { useReorderRoles } from "@agenteschat/client";
import { formatInt } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { isEveryone, peopleWith, roleName, sortRoles } from "@agenteschat/client/lib/roles";
import { matchesWords } from "@agenteschat/ui/search";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, rowFace, SearchField, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { SettingsPage } from "../settings/parts";
import { successHaptic } from "../shared/parts";
import { moveRole, OWNER_ROLE, orderChanged, orderSteps, ROLES_MAX, ROLES_SEARCH_FROM, reachLine } from "./logic";
import { CargoMark, rolesHref, useFail, useRolesData, Waiting } from "./parts";

/** How long "Salvo" stays where Ordenar was after the order is saved. */
const SAVED_MS = 1800;

/**
 * Configurações › Cargos, the web's list: Criar cargo, Todos pinned under Base with what it gives, then the owners
 * and the cargos top first, each with what it adds, its people as the value. Ordenar, in the header, gives each cargo
 * the viewer may move ▲ and ▼, and OK saves the order once.
 */
export function RolesScreen() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const fail = useFail();
  const { orgId, org, data, everyone, people, failed, error, retry } = useRolesData();
  const reorder = useReorderRoles(orgId);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<OrgRole[] | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), SAVED_MS);
    return () => clearTimeout(timer);
  }, [saved]);
  const title = t("settings.section.roles");
  if (!data || !people) return <Waiting title={title} failed={failed} error={error} retry={retry} />;

  const list = sortRoles(data.roles.filter((r) => !isEveryone(r)));
  const order = draft ?? list;
  const manages = can(org, "manage_roles");
  const movable = manages && list.filter((r) => r.editable).length > 1;
  const owners = people.filter((p) => p.role === "owner");
  const ownerName = t("roles.owner");
  const shown = query.trim() ? order.filter((r) => matchesWords(r.name, query)) : order;
  const showOwner = !query.trim() || matchesWords(ownerName, query);
  const full = list.length >= ROLES_MAX;
  const ordering = draft !== null;

  const save = () => {
    if (!draft) return;
    if (!orderChanged(draft, list)) return setDraft(null);
    reorder.mutate(
      draft.map((r) => r.id),
      {
        onSuccess: () => {
          successHaptic();
          setDraft(null);
          setSaved(true);
        },
        onError: (e) => {
          setDraft(null);
          // The rows go back (the cache is rolled back); a stale list says how to get the new one.
          if ((e as { code?: string }).code === "role.order_incomplete")
            toast({
              title: t("mobile.roles.orderChanged"),
              icon: "x",
              action: { label: t("common.reload"), onPress: retry },
            });
          else fail(e);
        },
      },
    );
  };

  // Ordenar, then OK, as the header's small word (the app's text button, its press and its 44-point target).
  const headerWord = !movable ? null : (
    <Button
      variant="text"
      size="sm"
      label={ordering ? t("mobile.roles.orderDone") : saved ? t("common.saved") : t("mobile.roles.order")}
      loading={reorder.isPending}
      disabled={saved && !ordering}
      onPress={() => {
        if (ordering) save();
        else {
          setQuery("");
          setDraft(list);
        }
      }}
    />
  );

  const row = (role: OrgRole) => {
    const steps = orderSteps(order, role.id);
    const name = roleName(t, role);
    return (
      <GroupedRow
        key={role.id}
        leading={<CargoMark role={role} size={rowFace(30)} />}
        label={name}
        labelLines={0}
        sub={reachLine(t, role, everyone, data.areas)}
        subLines={2}
        media
        {...(ordering
          ? {
              buttons: role.editable
                ? [
                    {
                      icon: "up" as const,
                      label: t("mobile.roles.up", { name }),
                      disabled: !steps.up,
                      onPress: () => setDraft((d) => moveRole(d ?? list, role.id, -1)),
                    },
                    {
                      icon: "down" as const,
                      label: t("mobile.roles.down", { name }),
                      disabled: !steps.down,
                      onPress: () => setDraft((d) => moveRole(d ?? list, role.id, 1)),
                    },
                  ]
                : [],
            }
          : {
              value: formatInt(i18n.language, peopleWith(role, people).length),
              // How many hold it, at the row's end: a bare number on its own line read as a broken one.
              figure: true,
              chevron: true,
              onPress: () => router.push(rolesHref.role(role.id)),
            })}
      />
    );
  };

  return (
    <SettingsPage
      title={title}
      locked={reorder.isPending}
      // Creating lives in the bar, as every list's "+".
      {...(manages
        ? {
            actions: [
              {
                icon: "plus" as const,
                sf: "plus" as const,
                label: t("rolesPage.create"),
                disabled: full || ordering,
                onPress: () => router.push(rolesHref.create),
              },
            ],
          }
        : {})}
    >
      {list.length > ROLES_SEARCH_FROM && !ordering ? (
        <View style={styles.search}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={t("mobile.roles.search")}
            accessibilityLabel={t("mobile.roles.search")}
            returnKeyType="search"
          />
        </View>
      ) : null}
      {everyone && !query.trim() ? (
        <>
          <GroupedHeader
            hint={{ name: t("common.about", { label: t("rolesPage.base") }), text: t("mobile.roles.baseHint") }}
          >
            {t("rolesPage.base")}
          </GroupedHeader>
          <GroupedList>
            <GroupedRow
              leading={<CargoMark role={everyone} size={rowFace(30)} />}
              label={roleName(t, everyone)}
              sub={reachLine(t, everyone, everyone, data.areas)}
              subLines={2}
              media
              value={formatInt(i18n.language, people.length)}
              figure
              chevron={!ordering}
              disabled={ordering}
              onPress={() => router.push(rolesHref.role(everyone.id))}
            />
          </GroupedList>
        </>
      ) : null}
      <GroupedHeader
        hint={{ name: t("common.about", { label: title }), text: t("mobile.roles.orderHint") }}
        aside={headerWord}
      >
        {`${title} · ${list.length + 1}`}
      </GroupedHeader>
      <GroupedList>
        {showOwner ? (
          <GroupedRow
            leading={<CargoMark role={OWNER_ROLE} size={rowFace(30)} />}
            label={ownerName}
            sub={t("mobile.roles.reach.owner")}
            subLines={2}
            media
            value={formatInt(i18n.language, owners.length)}
            figure
            chevron={!ordering}
            disabled={ordering}
            onPress={() => router.push(rolesHref.role(OWNER_ROLE))}
          />
        ) : null}
        {shown.map(row)}
      </GroupedList>
      {/* Why the bar's + is off, under the list it counts. */}
      {full && manages ? <GroupedFooter>{t("mobile.roles.tooMany")}</GroupedFooter> : null}
      {list.length === 0 ? <GroupedFooter>{t("mobile.roles.none")}</GroupedFooter> : null}
      {query.trim() && shown.length === 0 && !showOwner ? (
        <>
          <GroupedFooter>{t("common.noMatch", { q: query.trim() })}</GroupedFooter>
          <GroupedList>
            <GroupedRow icon="x" label={t("filters.clearSearch")} onPress={() => setQuery("")} />
          </GroupedList>
        </>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  search: { paddingTop: 10 },
});
