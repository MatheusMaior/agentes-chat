import { type Agent, type AgentAccess, useQuickLevels } from "@agenteschat/client";
import type { Level } from "@agenteschat/client/lib/access-levels";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { addsConnectors } from "@agenteschat/client/lib/permissions";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { pickLevel } from "../connectors/pick-level";
import { useConnectedById } from "../settings/hooks";
import { useErrorToast, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { freeAppsOf, lineAsked, type UseLine } from "./logic";

/** The store's option in "Add an app", apart from the apps' keys (`connector:…`). */
const STORE = "store";

/**
 * The web overview's quick edits in the profile's "Can use", for who manages the agent (access is their call, ADR 0085
 * addendum of 2026-11-17): a tap on an app or a built-in area picks its level in the app's picker, saved at once, and
 * the toast says what it has now with Undo. "Add an app" gives it one more of the workspace's at its first level, or
 * opens the store for one the workspace hasn't connected. Anyone else reads the rows.
 */
export function useAppLevels(agent: Agent | undefined, access: AgentAccess | undefined) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const toast = useToast();
  const failed = useErrorToast();
  const connected = useConnectedById();
  const quick = useQuickLevels(orgId, agent?.id ?? "");
  const editable = Boolean(agent && managesAgent(agent));
  const asked = quick.set.isPending ? quick.set.variables : undefined;
  const name = agent?.name ?? "";

  // An app's toast says what it has now; a built-in area's says it was saved, as the web's built-in tools do (running
  // code's "Files only" is no reading).
  const save = (line: Pick<UseLine, "key" | "label">, next: Level, label: string) => {
    if (!agent || quick.busy) return;
    quick.set.mutate(
      { [line.key]: next },
      {
        onSuccess: ({ before }) =>
          toast({
            title:
              "area" in line.label
                ? t("agentPage.overview.builtinSaved", agentGrammar(name))
                : t(`agentPage.overview.appsNow.${next}`, { agent: name, name: label }),
            agentId: agent.id,
            action: { label: t("agentPage.undo"), onPress: () => quick.undo.mutate(before, { onError: failed }) },
          }),
        onError: failed,
      },
    );
  };

  const pick = async (line: UseLine, label: string) => {
    if (quick.busy) return;
    const area = "area" in line.label ? line.label.area : null;
    const next = await pickLevel(t, label, line.level === "some" ? null : line.level, line.levels, area);
    if (next && next !== line.level) save(line, next, label);
  };

  const free = freeAppsOf(access);
  const store = addsConnectors(org);
  // With none of the workspace's left to give, the store at once: a sheet with its one option would be a tap for nothing.
  const add = async () => {
    if (free.length === 0) {
      router.push("/connectors/store");
      return;
    }
    const key = await pickOne({
      title: t("connectors.add"),
      search: free.length > 8,
      options: [
        ...free.map((app) => {
          const item = app.connectionId ? connected.get(app.connectionId) : undefined;
          return {
            key: app.key,
            label: app.name,
            section: t("agentPage.overview.addFromWorkspace"),
            leading: {
              kind: "node" as const,
              node: <ConnectorIcon def={item?.def ?? null} image={item?.image} label={app.name} size={28} />,
            },
          };
        }),
        ...(store
          ? [
              {
                key: STORE,
                label: t("newAgent.connectOther"),
                section: t("appStore.title"),
                leading: { kind: "icon" as const, name: "apps" as const },
              },
            ]
          : []),
      ],
    });
    if (key === STORE) router.push("/connectors/store");
    const app = free.find((f) => f.key === key);
    if (app) save({ key: app.key, label: { text: app.name } }, app.first, app.name);
  };

  return {
    /** A row's line as it shows (the level asked for while it saves), and the picker on it for who may change it. */
    row: (line: UseLine, label: string) => ({
      line: lineAsked(line, asked),
      press: editable ? { menu: true, onPress: () => void pick(line, label) } : {},
    }),
    /** "Add an app" for who may change levels, when there is something to add or a store to open; else null. */
    add: editable && (free.length > 0 || store) ? () => void add() : null,
  };
}
