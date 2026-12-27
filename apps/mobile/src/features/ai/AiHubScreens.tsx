import type { AccountAudienceMode, AccountOrderGroup, AiHub, AiHubAccount } from "@agenteschat/client";
import {
  aiLists,
  useAccountOrder,
  useAiAccounts,
  useApi,
  useMembers,
  useMoveAccountInOrder,
  usePlanUsage,
  useRoles,
  useSetAccountPermissions,
} from "@agenteschat/client";
import { accountMark, orderAcrossMakers, orderDrop, orderStep, signInNote } from "@agenteschat/client/lib/ai-accounts";
import { accountFacts } from "@agenteschat/client/lib/ai-choice";
import { accountAgentIds } from "@agenteschat/client/lib/ai-hub";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import { groupUsageAccounts, holderOf, notSharedText } from "@agenteschat/client/lib/plan-usage";
import { planOf } from "@agenteschat/client/lib/plans";
import { isEveryone, roleName } from "@agenteschat/client/lib/roles";
import { PLAN_TONE } from "@agenteschat/ui/plan-state";
import { useQueryClient } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  FacePile,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  ProviderLogo,
  rowFace,
  SkeletonList,
  Text,
  type TextTone,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { ReorderList } from "@/ui/ReorderList";
import { SCREEN_X, SPACE } from "@/ui/rhythm";
import { useAiAccountsOnScreen } from "../island/island";
import { CargoMark } from "../roles/parts";
import { chooseAction, SettingsPage } from "../settings/parts";
import { AgentFace, Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useEndOnce } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { errorHaptic, successHaptic } from "../shared/parts";
import { PlanMeter } from "../usage/parts";
import { openUsageAccount } from "../usage/UsageAccountScreen";
import { useAccountActions } from "./AiAccounts";
import {
  AUDIENCE_MODES,
  audienceLabel,
  audienceOf,
  hubState,
  hubTitle,
  mayChange,
  type OrderRow,
  orderDropOf,
  orderRows,
  PERMISSIONS,
  type Permission,
  type StateTone,
} from "./hub";
import { CreditsRow } from "./parts";
import { openWhoUses } from "./WhoUses";

/*
 * An AI account's own screens on the phone, from its row on IA e uso › Contas (`AccountsTab`): its detail (Limites,
 * Permissões, ⋯), the roles or people of a permission, and the order of use, dragged by its handles or moved up and
 * down.
 */

export const openAiAccount = (accountId: string) => router.push(`/ai-account/${accountId}` as never);
export const openAccountOrder = () => router.push("/ai-account-order" as never);
const openAudience = (accountId: string, permission: Permission, mode: "roles" | "people") =>
  router.push(`/ai-account-audience/${accountId}?permission=${permission}&mode=${mode}` as never);

const loginsOf = (hub: Pick<AiHub, "accounts">, a: Pick<AiHubAccount, "id" | "sameAs">) =>
  hub.accounts.filter((l) => (l.sameAs ?? l.id) === (a.sameAs ?? a.id));

const TONE: Record<StateTone, TextTone | null> = { danger: null, amber: null, muted: "muted" };

/** An account's state on its own line, in the color its level has (red at a limit, amber close to it or signed out). */
export function StateLine({ text, tone }: { text: string; tone: StateTone }) {
  const c = useColors();
  const color = tone === "danger" ? c[PLAN_TONE.limited] : tone === "amber" ? c[PLAN_TONE.almost] : undefined;
  return (
    <Text variant="footnote" tone={TONE[tone] ?? "muted"} style={color ? { color } : null}>
      {text}
    </Text>
  );
}

const FACE = 22;
const FACES = 3;

/** The first of the agents that use an AI, their faces over one another. */
function AgentFaces({ ids }: { ids: readonly string[] }) {
  const c = useColors();
  return (
    <FacePile size={FACE} ground={c.raised}>
      {ids.slice(0, FACES).map((id) => (
        <AgentFace key={id} agentId={id} size={FACE} live={false} />
      ))}
    </FacePile>
  );
}

/** Reads the hub once for the screens under it; null while it loads or on an older server. */
function useHub() {
  const { orgId } = useOrg();
  const ai = useAiAccounts(orgId);
  return { ai, hub: ai.data?.hub ?? null };
}

/**
 * An account's detail, from its row: who it is (maker, plan, owner), the agents that use it (opened to change them), its
 * limits, its three permissions each with its ⓘ, and the ⋯ with Renomear, Entrar de novo and Desconectar for whoever may.
 */
export function AiAccountScreen({ accountId }: { accountId: string }) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const { ai, hub } = useHub();
  const dir = useDirectory();
  const roles = useRoles(orgId);
  const set = useSetAccountPermissions(orgId);
  const planUsage = usePlanUsage(orgId);
  useAiAccountsOnScreen();
  const a = hub?.accounts.find((x) => x.id === accountId || x.sameAs === accountId);
  const logins = hub && a ? loginsOf(hub, a) : [];
  const { remove, rename, signInAgain } = useAccountActions((x) => ({
    logins: logins.length > 0 ? logins : [x],
    signedOut: logins.filter((l) => l.status === "signed_out"),
    unknown: [],
  }));
  if (!hub || !a)
    return (
      <SettingsPage title={t("aiAccounts.page.title")}>
        {ai.isPending ? <SkeletonList rows={3} /> : <LoadFailed onRetry={() => void ai.refetch()} />}
      </SettingsPage>
    );
  const plan = planOf(a.provider);
  const signedOut = a.status !== "active";
  const agentIds = accountAgentIds(logins);
  // Its agents' parts of its windows: the usage views' row of this account, on a screen of its own.
  const used = groupUsageAccounts(
    (planUsage.data?.accounts ?? []).filter((u) => u.accountId !== null && logins.some((l) => l.id === u.accountId)),
    ai.data,
  )[0];
  const owner = a.mine ? null : firstName(a.ownerName ?? "");
  const names = {
    role: (id: string) => {
      const r = roles.data?.roles.find((x) => x.id === id);
      return r ? roleName(t, r) : undefined;
    },
    person: (id: string) => dir.memberById.get(id)?.name,
  };
  const modeLabel = (mode: AccountAudienceMode, permission: Permission) =>
    mode === "roles" || mode === "people"
      ? t(`mobile.aiHub.audience.${mode}`)
      : audienceLabel(t, permission, { mode, userIds: [], roleIds: [] }, owner, names);
  const choose = async (permission: Permission) => {
    const now = a.permissions[permission];
    const picked = await pickOne({
      title: t(`mobile.aiHub.${permission}`),
      options: AUDIENCE_MODES.map((mode) => ({ key: mode, label: modeLabel(mode, permission) })),
      value: now.mode,
      lit: true,
    });
    if (picked === null) return;
    const mode = picked as AccountAudienceMode;
    if (mode === "roles" || mode === "people") return openAudience(a.id, permission, mode);
    if (mode === now.mode) return;
    set.mutate(
      { accountId: a.id, permissions: { [permission]: audienceOf(mode, now) } },
      {
        onSuccess: () => successHaptic(),
        onError: (e) => {
          errorHaptic();
          toast({ title: errorText(t, e), icon: "x" });
        },
      },
    );
  };
  const menu = [
    ...(a.rights.canManage
      ? [{ label: t("aiAccounts.page.rename"), icon: "pen" as const, sf: "pencil" as const, onPress: () => rename(a) }]
      : []),
    ...(a.mine && (a.status === "signed_out" || plan)
      ? [
          {
            label: plan ? t("aiAccounts.page.newKey") : t("aiAccounts.page.signInAgain"),
            icon: "replay" as const,
            sf: "arrow.clockwise" as const,
            onPress: () => signInAgain(a),
          },
        ]
      : []),
    ...(a.rights.canManage
      ? [
          {
            label: t("aiAccounts.page.disconnect"),
            icon: "trash" as const,
            sf: "trash" as const,
            destructive: true,
            onPress: () => remove(a),
          },
        ]
      : []),
  ];
  return (
    <SettingsPage
      title={hubTitle(t, a)}
      subtitle={accountFacts(t, a, true)}
      {...(menu.length > 0
        ? {
            actions: [
              {
                icon: "more",
                sf: "ellipsis",
                label: t("mobile.chat.options"),
                onPress: () => chooseAction(hubTitle(t, a), menu, t("common.cancel")),
                menu,
              },
            ],
          }
        : {})}
      locked={set.isPending}
    >
      {a.hold ? <HeldRows account={a} /> : null}
      {signedOut && !a.hold ? (
        // Signed out, it thinks for nobody: the way back in leads, and its last limits stay out.
        <View style={styles.out}>
          <Text variant="subhead">
            {signInNote(
              t,
              { logins, signedOut: logins.filter((l) => l.status !== "active"), unknown: [] },
              Boolean(plan),
              i18n.language,
            )?.text ?? t("aiAccounts.page.signedOut")}
          </Text>
          {a.mine ? (
            <Button
              variant="primary"
              wide
              label={plan ? t("aiAccounts.page.newKey") : t("aiAccounts.page.signInAgain")}
              onPress={() => signInAgain(a)}
            />
          ) : null}
        </View>
      ) : null}
      {agentIds.length > 0 || (!signedOut && !a.hold && a.rights.canUse) ? (
        <GroupedList>
          <GroupedRow
            label={t("aiHub.detail.agents")}
            value={agentIds.length > 0 ? String(agentIds.length) : t("aiHub.detail.agentsNone")}
            valueLeading={<AgentFaces ids={agentIds} />}
            chevron
            onPress={() => openWhoUses({ account: a.id })}
          />
        </GroupedList>
      ) : null}
      {signedOut ? null : (
        <>
          <GroupedHeader>{t("mobile.aiHub.limits")}</GroupedHeader>
          <GroupedList>
            <View style={styles.meter}>
              {a.usage ? (
                <PlanMeter usage={a.usage} />
              ) : (
                <Text variant="footnote" tone="muted">
                  {notSharedText(t, a) ??
                    t("aiAccounts.usage.notShared", { maker: plan?.maker ?? t(`aiAccounts.connect.${a.kind}`) })}
                </Text>
              )}
            </View>
            {used ? (
              <GroupedRow label={t("mobile.aiHub.usage")} chevron onPress={() => openUsageAccount(used.key)} />
            ) : null}
          </GroupedList>
        </>
      )}
      <GroupedHeader>{t("mobile.aiHub.permissions")}</GroupedHeader>
      <GroupedList>
        {PERMISSIONS.map((p) => (
          <GroupedRow
            key={p}
            label={t(`mobile.aiHub.${p}`)}
            hint={{ name: t("common.about", { label: t(`mobile.aiHub.${p}`) }), text: t(`mobile.aiHub.${p}Hint`) }}
            value={audienceLabel(t, p, a.permissions[p], owner, names)}
            menu
            disabled={!mayChange(a, p) || set.isPending}
            onPress={() => void choose(p)}
          />
        ))}
      </GroupedList>
      {a.kind === "codex" && !a.provider ? (
        <>
          <GroupedHeader> </GroupedHeader>
          <CreditsRow target={{ accountId: a.id }} on={a.creditsOn === true} mine={a.mine} />
        </>
      ) : null}
    </SettingsPage>
  );
}

/**
 * As the web's `HeldNote`: its provider put the account on hold. Its appeal link opens in the browser, and "Try again"
 * (whoever manages it) lifts the hold so the next turn tries it.
 */
function HeldRows({ account }: { account: AiHubAccount }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const appealUrl = account.hold?.appealUrl ?? null;
  const retry = async () => {
    setBusy(true);
    try {
      await api.machines.retryAccount(orgId, account.machineId, account.id);
      for (const key of aiLists(orgId)) void qc.invalidateQueries({ queryKey: key });
      successHaptic();
      toast({ title: t("aiAccounts.held.retried"), icon: "check" });
    } catch (e) {
      errorHaptic();
      toast({ title: errorText(t, e), icon: "x" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <GroupedList>
      <GroupedRow icon="pause" label={t("aiAccounts.held.note", { maker: holderOf(account) })} labelLines={4} />
      {appealUrl ? (
        <GroupedRow
          label={t("aiAccounts.held.appeal")}
          accent
          chevron
          onPress={() => void WebBrowser.openBrowserAsync(appealUrl)}
        />
      ) : null}
      {account.rights.canManage ? (
        <GroupedRow label={t("aiAccounts.held.retry")} accent disabled={busy} onPress={() => void retry()} />
      ) : null}
    </GroupedList>
  );
}

/**
 * The roles or the people of a permission (Cargos, Pessoas), each checked or not; Salvar keeps them, at least one.
 */
export function AccountAudienceScreen({
  accountId,
  permission,
  mode,
}: {
  accountId: string;
  permission: Permission;
  mode: "roles" | "people";
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const { ai, hub } = useHub();
  const roles = useRoles(orgId);
  const members = useMembers(orgId);
  const set = useSetAccountPermissions(orgId);
  const { ending, end } = useEndOnce();
  const a = hub?.accounts.find((x) => x.id === accountId || x.sameAs === accountId);
  const now = a?.permissions[permission];
  const saved = now?.mode === mode ? (mode === "roles" ? now.roleIds : now.userIds) : [];
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const chosen = picked ?? new Set(saved);
  // Each with its mark: a role's own, a person's small face (a list of people shows who they are).
  const options =
    mode === "roles"
      ? (roles.data?.roles ?? [])
          .filter((r) => !isEveryone(r))
          .map((r) => ({ id: r.id, label: roleName(t, r), lead: <CargoMark role={r} size={rowFace(30)} /> }))
      : (members.data ?? [])
          .filter((m) => m.userId !== a?.ownerId)
          .map((m) => ({
            id: m.userId,
            label: m.name,
            lead: <Face who={{ type: "person", id: m.userId }} size={rowFace(30)} live={false} />,
          }));
  const loading = ai.isPending || (mode === "roles" ? roles.isPending : members.isPending);
  const save = async () => {
    if (!a || chosen.size === 0) return false;
    const ids = [...chosen];
    try {
      await set.mutateAsync({
        accountId: a.id,
        permissions: {
          [permission]: { mode, userIds: mode === "people" ? ids : [], roleIds: mode === "roles" ? ids : [] },
        },
      });
      successHaptic();
      return true;
    } catch (e) {
      errorHaptic();
      toast({ title: errorText(t, e), icon: "x" });
      return false;
    }
  };
  return (
    <SettingsPage
      title={t(mode === "roles" ? "mobile.aiHub.pickRoles" : "mobile.aiHub.pickPeople")}
      subtitle={t(`mobile.aiHub.${permission}`)}
      action={{
        label: t("common.save"),
        disabled: chosen.size === 0 || !a,
        onPress: () => void end(save, () => router.back()),
      }}
      busy={ending}
    >
      {loading ? (
        <SkeletonList rows={4} />
      ) : !a ? (
        <LoadFailed onRetry={() => void ai.refetch()} />
      ) : (
        <>
          <GroupedList>
            {options.map((o) => (
              <GroupedRow
                key={o.id}
                leading={o.lead}
                label={o.label}
                labelLines={0}
                checked={chosen.has(o.id)}
                many
                onPress={() =>
                  setPicked(() => {
                    const next = new Set(chosen);
                    if (next.has(o.id)) next.delete(o.id);
                    else next.add(o.id);
                    return next;
                  })
                }
              />
            ))}
          </GroupedList>
          {chosen.size === 0 ? <GroupedFooter>{t("mobile.aiHub.pickNone")}</GroupedFooter> : null}
        </>
      )}
    </SettingsPage>
  );
}

/**
 * Ordem de uso: the accounts on each computer, numbered whatever their AI, in the order agents go through them at a limit;
 * each held by its handle and dragged, or moved up and down from its menu (and VoiceOver's actions). A signed-out
 * account is at the end, skipped. Across makers, each row is led by its maker's mark.
 */
export function AccountOrderScreen() {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const order = useAccountOrder(orgId);
  const move = useMoveAccountInOrder(orgId);
  // A drop shows at once, before the server answers: the group's rows as the person left them.
  const [draft, setDraft] = useState<{ group: string; rows: OrderRow[] } | null>(null);
  const failed = (e: unknown) => {
    errorHaptic();
    toast({ title: errorText(t, e), icon: "x" });
  };
  const put = (g: AccountOrderGroup, id: string, index: number | null, rows?: OrderRow[]) => {
    if (index === null) return;
    if (rows) setDraft({ group: groupKey(g), rows });
    move.mutate(
      { accountId: id, index },
      {
        onSuccess: () => successHaptic(),
        onError: failed,
        onSettled: () => setDraft(null),
      },
    );
  };
  const groups = order.data?.groups ?? [];
  return (
    <SettingsPage title={t("mobile.aiHub.order")} onRefresh={() => order.refetch()}>
      <GroupedFooter>{t("mobile.aiHub.orderSub")}</GroupedFooter>
      {order.isPending ? <SkeletonList rows={3} /> : null}
      {order.isError && !order.data ? <LoadFailed onRetry={() => void order.refetch()} /> : null}
      {order.isSuccess && groups.length === 0 ? <GroupedFooter>{t("mobile.aiHub.noOrder")}</GroupedFooter> : null}
      {groups.map((g) => {
        const rows = draft?.group === groupKey(g) ? draft.rows : orderRows(g);
        const placed = rows.filter((r) => r.place !== null).length;
        const makers = orderAcrossMakers(g);
        const plan = makers ? t("aiHub.order.allMakers") : t(`aiAccounts.connect.${g.kind}`);
        return (
          <View key={groupKey(g)}>
            <GroupedHeader
              hint={
                makers
                  ? { name: t("common.about", { label: plan }), text: t("aiHub.order.allMakersHint") }
                  : {
                      name: t("common.about", { label: t("usageViews.order.termsLabel", { plan }) }),
                      text: t("common.joinSentences", {
                        a: t("usageViews.order.hint"),
                        b: t("usageViews.order.termsHint", { plan }),
                      }),
                    }
              }
            >
              {t("mobile.aiHub.orderGroup", { plan, computer: g.computer })}
            </GroupedHeader>
            <GroupedList>
              <ReorderList
                items={rows}
                keyOf={(r) => r.account.id}
                movable={placed}
                canMove={(r) => r.account.canMove}
                disabled={move.isPending}
                handleLabel={(r) => t("usageViews.order.move", { name: hubTitle(t, r.account), n: r.place ?? "" })}
                onMove={(from, to) => {
                  const drop = orderDropOf(rows, from, to);
                  if (!drop) return;
                  const next = [...rows];
                  const [moved] = next.splice(from, 1);
                  if (moved) next.splice(to, 0, moved);
                  put(
                    g,
                    drop.id,
                    orderDrop(g.accounts, drop.id, drop.onto, drop.where),
                    next.map((r, i) => (r.place === null ? r : { ...r, place: i + 1 })),
                  );
                }}
                renderItem={(r) => (
                  <OrderAccountRow
                    row={r}
                    numbered={placed > 0}
                    maker={makers}
                    locale={i18n.language}
                    disabled={move.isPending}
                    steps={
                      r.account.canMove && r.place !== null
                        ? ([-1, 1] as const).flatMap((step) => {
                            const to = orderStep(g.accounts, r.account.id, step);
                            return to === null
                              ? []
                              : [
                                  {
                                    label: t(step < 0 ? "contextMenu.moveUp" : "contextMenu.moveDown"),
                                    onPress: () => put(g, r.account.id, to),
                                  },
                                ];
                          })
                        : []
                    }
                  />
                )}
              />
            </GroupedList>
          </View>
        );
      })}
    </SettingsPage>
  );
}

const groupKey = (g: Pick<AccountOrderGroup, "machineId" | "kind">) => `${g.machineId}:${g.kind}`;

/** One account of an order: its number, name, plan and owner, its state; its menu moves it up or down. */
function OrderAccountRow({
  row,
  numbered,
  maker,
  locale,
  steps,
  disabled,
}: {
  row: OrderRow;
  /** Some account of its group has a place: the numbers' column stands in every row, so the names line up. */
  numbered: boolean;
  /** The order goes across makers: the row's maker's mark after its number. */
  maker: boolean;
  locale: string;
  steps: { label: string; onPress: () => void }[];
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const a = row.account;
  const state = hubState(t, locale, a);
  const skipped = row.place === null;
  const stateText = skipped
    ? [state?.text ?? t("usageViews.signedOut"), t("mobile.aiHub.skipped")].join(" · ")
    : state?.text;
  const place = (
    <Text variant="callout" tone="muted" style={styles.place}>
      {row.place ?? ""}
    </Text>
  );
  const mark = <ProviderLogo id={accountMark(a)} size="row" off={a.status !== "active"} />;
  return (
    <GroupedRow
      {...(numbered || maker
        ? {
            leading: maker ? (
              <View style={styles.lead}>
                {numbered ? place : null}
                {mark}
              </View>
            ) : (
              place
            ),
          }
        : {})}
      leadingSaid={row.place?.toString()}
      label={hubTitle(t, a)}
      labelLines={0}
      faint={skipped}
      sub={accountFacts(t, a, false)}
      subLines={0}
      {...(stateText ? { below: <StateLine text={stateText} tone={state?.tone ?? "amber"} /> } : {})}
      disabled={disabled || steps.length === 0}
      {...(steps.length > 0 ? { onPress: () => void pickSteps(hubTitle(t, a), steps) } : {})}
    />
  );
}

const pickSteps = async (title: string, steps: { label: string; onPress: () => void }[]) => {
  const picked = await pickOne({ title, options: steps.map((s, i) => ({ key: String(i), label: s.label })) });
  if (picked !== null) steps[Number(picked)]?.onPress();
};

const styles = StyleSheet.create({
  meter: { paddingHorizontal: 16, paddingVertical: 12 },
  out: { paddingHorizontal: SCREEN_X, paddingVertical: SPACE[3], gap: SPACE[3] },
  place: { minWidth: 24, textAlign: "center", fontVariant: ["tabular-nums"], fontWeight: "600" },
  lead: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
});
