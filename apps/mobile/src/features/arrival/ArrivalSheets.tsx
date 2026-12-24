import type { Agent } from "@agenteschat/client";
import { useAiStatus, useCatalog, useComputerSetup, useMachines, useMe } from "@agenteschat/client";
import { billingHoldOf, paidComputerLine } from "@agenteschat/client/lib/billing";
import { setupView, workspaceComputerOn } from "@agenteschat/client/lib/computer";
import { type FirstArea, PERSONAL_AREAS, TEAM_AREAS } from "@agenteschat/client/lib/first-areas";
import { firstName, joinNames } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { mayConnectAi, planLabel, teamThinks } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand, rightHandOf } from "@agenteschat/client/lib/right-hand";
import { connectorName } from "@agenteschat/client/lib/scopes";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openConnectAi } from "@/features/ai/NoAiCard";
import { useChangePhoto } from "@/features/me/parts";
import { useFirstRun } from "@/features/right-hand/FirstRun";
import { useDirectory, useMeId } from "@/features/shared/hooks";
import { agentLook } from "@/features/shared/logic";
import { usePersonPhoto } from "@/features/shared/photo";
import { useOrg } from "@/providers/org";
import { SheetScreen } from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { SheetSurface } from "@/ui/SheetSurface";
import { AiAskView } from "./AiAskView";
import { currentRun, leaveWith, pickPlan, useRun, useStepGone } from "./flow";
import type { ArrivalStep } from "./logic";
import { PermissionsView } from "./PermissionsView";
import type { ArrivalAgent } from "./parts";
import { askPermission, markPermissionShown } from "./permissions";
import { TourView } from "./TourView";
import { type WelcomeRow, WelcomeView } from "./WelcomeView";

/*
 * The welcome's sheets as the app opens them (ADR 0264's addendum), each a route sheet of `app/(app)` the coordinator
 * (`useArrival`) pushes in turn: they read the workspace and the run under way, hand the views (`AiAskView`,
 * `WelcomeView`, `PermissionsView`, `TourView`) what they show, and say they are gone as they unmount, whichever way they
 * were closed.
 */

/** An agent as the welcome draws it. */
export const arrivalAgent = (a: Pick<Agent, "id" | "name" | "appearance">): ArrivalAgent => ({
  id: a.id,
  name: a.name,
  look: { ...agentLook(a), id: a.id },
});

/**
 * Who the welcome is about: the first agent the first run made (else the person's own first agent, else the right
 * hand) and the right hand that greets them (else that same agent).
 */
function useCast(): { lead: Agent | undefined; hand: Agent | undefined } {
  const dir = useDirectory();
  const meId = useMeId();
  const run = useRun();
  const hand = rightHandOf(dir.agents);
  const named = run?.mark?.agentId ? dir.agentById.get(run.mark.agentId) : undefined;
  const own = dir.agents.find((a) => !isRightHand(a) && a.ownerUserId === meId);
  const lead = named ?? own ?? dir.agents.find((a) => !isRightHand(a)) ?? hand;
  return { lead, hand: hand ?? lead };
}

/** Whether the team thinks now, and whether this person may connect an AI for it. */
function useThinking() {
  const { org, orgId } = useOrg();
  const dir = useDirectory();
  const meId = useMeId();
  const status = useAiStatus(orgId);
  const thinks = teamThinks(
    dir.agents.map((a) => a.id),
    status.data,
  );
  const lead = rightHandOf(dir.agents);
  const mayConnect = can(org, "create_agents") || mayConnectAi(lead, meId, org);
  return { thinks, mayConnect, status: status.data };
}

/** The plan over the AI sheet's title and on the photo's first row: known only when the first run or the paid moment says so. */
function planText(t: TFunction, run: { kind: string; mark?: { plan?: string } | null } | null): string | null {
  const plan = run?.kind === "paid" ? "" : run?.mark?.plan;
  if (plan === undefined) return null;
  return plan ? t("onboarding.celebrate.plan", { name: plan }) : t("onboarding.celebrate.planAny");
}

/* ---------- the AI ---------- */

export function ArrivalAiSheet() {
  const { t } = useTranslation();
  const run = useRun();
  const { lead } = useCast();
  useStepGone("ai");
  if (!lead) return <SheetScreen fit />;
  // A plan or "More options": the sheet goes, then Connect an AI opens; the photo waits until the person is back.
  const connect = (ask: Parameters<typeof openConnectAi>[0]) => {
    leaveWith(() => openConnectAi(ask));
    goBack();
  };
  return (
    <SheetScreen fit>
      <AiAskView
        agent={arrivalAgent(lead)}
        plan={planText(t, run)}
        onPick={(choice) => {
          pickPlan(choice);
          connect({ plan: choice });
        }}
        onMore={() => connect({})}
        onLater={goBack}
      />
    </SheetScreen>
  );
}

/* ---------- the photo ---------- */

export function ArrivalPhotoSheet() {
  const { t } = useTranslation();
  const { org, orgId } = useOrg();
  const run = useRun();
  const { lead } = useCast();
  const me = useMe().data?.user;
  const meId = useMeId();
  const dir = useDirectory();
  const photo = usePersonPhoto((meId ? dir.memberById.get(meId)?.avatarUrl : null) ?? me?.image ?? null);
  const { changePhoto, uploading } = useChangePhoto();
  const { thinks, mayConnect } = useThinking();
  const setup = useComputerSetup(orgId);
  const view = setupView(setup.data, setup.dataUpdatedAt);
  const machines = useMachines(orgId, run?.kind === "paid" && view?.phase === "ready");
  useStepGone("photo");
  const name = org?.name ?? "";
  const personal = isPersonal(org);
  const first = firstName(me?.name ?? "");
  const rows: WelcomeRow[] = [];
  const plan = planText(t, run);
  if (plan) rows.push({ key: "plan", state: "done", text: plan });
  const invited = run?.kind === "arrival" && run.mark?.from === "invited";
  if (!invited) {
    rows.push(
      thinks
        ? {
            key: "ai",
            state: "done",
            text: run?.picked
              ? t("onboarding.celebrate.aiDone", { label: planLabel(t, run.picked) })
              : t("onboarding.celebrate.aiDoneAny"),
          }
        : {
            key: "ai",
            state: "todo",
            text: t("connectAi.title.any"),
            ...(mayConnect
              ? {
                  action: {
                    label: t("arrival.welcome.ready.rows.aiAction"),
                    onPress: () => {
                      leaveWith(() => openConnectAi({}));
                      goBack();
                    },
                  },
                }
              : {}),
          },
    );
    if (run?.kind === "paid") {
      const on = workspaceComputerOn(view, machines.data);
      if (on !== null)
        rows.push({
          key: "computer",
          state: on ? "done" : "working",
          text: paidComputerLine(t, on, org?.role === "owner"),
        });
    } else if (lead) {
      const who = agentGrammar(lead.name);
      const area = areaOf(run?.mark?.area);
      rows.push(
        thinks
          ? {
              key: "delivery",
              state: "working",
              text: area
                ? t(`onboarding.areas.list.${area}.working`, { ...who, org: name })
                : t("onboarding.celebrate.working", who),
              sub: t("onboarding.celebrate.workingLine"),
            }
          : { key: "delivery", state: "waiting", text: t("onboarding.celebrate.waiting", who) },
      );
    }
  }
  return (
    <SheetScreen fit>
      <WelcomeView
        agent={lead ? arrivalAgent(lead) : null}
        person={{ name: me?.name ?? "", photo }}
        say={first ? t("onboarding.celebrate.say", { first }) : t("onboarding.celebrate.sayAny")}
        title={personal ? t("onboarding.celebrate.titlePersonal") : t("onboarding.celebrate.title", { org: name })}
        rows={rows}
        onEnter={goBack}
        onPhoto={changePhoto}
        photoBusy={uploading}
      />
    </SheetScreen>
  );
}

/** The first run's area, when it is one the words know. */
const areaOf = (area: string | undefined): FirstArea | undefined =>
  [...TEAM_AREAS, ...PERSONAL_AREAS].find((a) => a === area);

/* ---------- the system's questions ---------- */

export function ArrivalPermissionsSheet() {
  const run = useRun();
  const { lead, hand } = useCast();
  const [kinds] = useState(() => currentRun()?.permissions ?? []);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  useStepGone("permissions");
  const kind = kinds[index];
  // A page shown is a question dealt with on this phone, answered or put away.
  useEffect(() => {
    if (kind) markPermissionShown(kind);
  }, [kind]);
  const agent = hand ?? lead;
  if (!kind || !agent || !run) return <SheetSurface fit>{null}</SheetSurface>;
  const go = async () => {
    if (busy) return;
    setBusy(true);
    await askPermission(kind);
    setBusy(false);
    if (index + 1 < kinds.length) setIndex(index + 1);
    else goBack();
  };
  return (
    <SheetSurface fit>
      <PermissionsView
        kind={kind}
        index={index}
        total={kinds.length}
        agent={arrivalAgent(agent)}
        busy={busy}
        onContinue={() => void go()}
      />
    </SheetSurface>
  );
}

/* ---------- the tour ---------- */

export function ArrivalTourSheet() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const run = useRun();
  const me = useMe().data?.user;
  const { lead, hand } = useCast();
  const [page, setPage] = useState(0);
  const ready = useReadyRows(hand, run);
  useStepGone("tour");
  if (!lead || !hand) return <SheetSurface fit>{null}</SheetSurface>;
  return (
    <SheetSurface fit>
      <TourView
        words={{
          org: org?.name ?? "",
          first: firstName(me?.name ?? ""),
          personal: isPersonal(org),
          lead: arrivalAgent(lead),
          hand: arrivalAgent(hand),
        }}
        ready={ready(t)}
        page={page}
        onPage={setPage}
        onClose={goBack}
        onDone={goBack}
      />
    </SheetSurface>
  );
}

/**
 * The tour's last page: what the team still lacks to start, from the same facts as the right hand's first-run card
 * (`useFirstRun`, ADR 0162), so both say the same. Its rows are those the card gives this person (a workspace's owners
 * get them; anyone else none). No way to pay from the phone (App Store 3.1.1): the plan row has no button. Each other
 * row's button closes the tour, then opens its way there.
 */
function useReadyRows(hand: Agent | undefined, run: ReturnType<typeof useRun>) {
  const { org } = useOrg();
  const first = useFirstRun(hand);
  const catalog = useCatalog();
  const { thinks } = useThinking();
  const held = billingHoldOf(org?.standing) !== null;
  return (t: TFunction): WelcomeRow[] => {
    const rows: WelcomeRow[] = [];
    const leave = (then: () => void) => () => {
      leaveWith(then);
      goBack();
    };
    const plan = planText(t, run);
    if (plan) rows.push({ key: "plan", state: "done", text: plan });
    else if (first.steps.includes("plan") && held)
      rows.push({ key: "plan", state: "todo", text: t(modeKey(org, "arrival.welcome.ready.rows.planTodo")) });
    if (first.steps.includes("ai"))
      rows.push(
        thinks && first.facts.ai
          ? {
              key: "ai",
              state: "done",
              text: run?.picked
                ? t("arrival.welcome.ready.rows.ai", { label: planLabel(t, run.picked) })
                : t("arrival.welcome.ready.rows.aiAny"),
            }
          : {
              key: "ai",
              state: "todo",
              text: t("arrival.welcome.ready.rows.aiTodo"),
              action: { label: t("arrival.welcome.ready.rows.aiAction"), onPress: leave(() => openConnectAi({})) },
            },
      );
    if (first.steps.includes("people"))
      rows.push(
        first.facts.people
          ? {
              key: "people",
              state: "done",
              text:
                first.members > 1
                  ? t("arrival.welcome.ready.rows.people", { count: first.members })
                  : t("arrival.welcome.ready.rows.invited", { count: first.invited.length }),
            }
          : {
              key: "people",
              state: "todo",
              text: t("arrival.welcome.ready.rows.peopleTodo"),
              action: {
                label: t("arrival.welcome.ready.rows.peopleAction"),
                onPress: leave(() => router.push("/invite-people")),
              },
            },
      );
    if (first.steps.includes("apps")) {
      const names = first.connections.flatMap((c) => {
        const def = catalog.data?.connectors.find((d) => d.id === c.connector);
        return def ? [connectorName(t, def)] : [];
      });
      rows.push(
        first.facts.apps
          ? {
              key: "apps",
              state: "done",
              text: names.length
                ? t("arrival.welcome.ready.rows.apps", { apps: joinNames(names, t), count: names.length })
                : t("arrival.welcome.ready.rows.appsNone"),
            }
          : {
              key: "apps",
              state: "todo",
              text: t(modeKey(org, "arrival.welcome.ready.rows.appsTodo")),
              action: {
                label: t("arrival.welcome.ready.rows.appsAction"),
                onPress: leave(() => router.push("/connectors/store")),
              },
            },
      );
    }
    return rows;
  };
}

/** Which sheet a route is, for the coordinator's map of them. */
export const ARRIVAL_ROUTES: Record<ArrivalStep, string> = {
  ai: "/arrival-ai",
  photo: "/arrival-photo",
  permissions: "/arrival-permissions",
  tour: "/arrival-tour",
};
