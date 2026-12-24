import type { WorkspaceMode } from "@agenteschat/client";
import { FIRST_AREAS, type FirstArea } from "@agenteschat/client/lib/first-areas";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import type { TFunction } from "i18next";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AgentLookInput } from "@/agent/looks";
import type { AgentMode } from "@/agent/poses";
import { FocusLive } from "@/features/shared/parts";
import type { PhotoSource } from "@/lib/photo";
import { AuthScaffold } from "@/ui/auth/AuthScaffold";
import {
  AgentView,
  AreaCrew,
  AreaView,
  MeetHero,
  MeetScene,
  NameView,
  NightCrew,
  NightScene,
  PlanView,
  PurposeView,
  StepAction,
  type StepAgent,
  StepNote,
} from "./steps";

/*
 * The first run's steps as whole screens (ADR 0162, ADR 0264's addendum): each its sky, its question and its answer on
 * `AuthScaffold`, from data and callbacks only. The flow (`OnboardingFlow`) gives them what it read and does; the
 * measuring builds' preview screens (`app/preview/onboarding`) the same screens with stand-in data, so a picture of
 * one is a picture of the step. `children` go under the answer: an error, a note, the bar's options.
 */

/**
 * A step of the first run: its sky and agents hold still while a later step covers it (`FocusLive`). The steps stack
 * up to five deep, and every sky under the one in view kept moving.
 */
function StepScaffold(props: ComponentProps<typeof AuthScaffold>) {
  return (
    <FocusLive>
      <AuthScaffold {...props} />
    </FocusLive>
  );
}

/** What every step's scaffold takes from the flow. */
interface Frame {
  /** "Passo 3 de 5", over the title. */
  progress?: string | undefined;
  footer?: ReactNode;
  children?: ReactNode;
}

/** What the workspace is for (ADR 0159), the approved B: two tiles one over the other, then Continue. */
export function PurposeScreen({
  title,
  subtitle,
  agent,
  agentMode,
  purpose,
  onPick,
  you,
  answered,
  pending,
  onContinue,
  footer,
  children,
}: Frame & {
  title: string;
  subtitle: string;
  agent: AgentLookInput;
  agentMode: AgentMode;
  purpose: WorkspaceMode | null;
  onPick: (mode: WorkspaceMode) => void;
  you: { name: string; photo: PhotoSource | null };
  answered: boolean;
  pending: boolean;
  onContinue: () => void;
}) {
  const { t } = useTranslation();
  return (
    <StepScaffold
      sky="low"
      title={title}
      subtitle={subtitle}
      stepKey="purpose"
      agent={agent}
      agentMode={agentMode}
      footer={footer}
    >
      <PurposeView purpose={purpose} onPick={onPick} you={you} answered={answered} />
      <StepAction
        spaced
        label={t("onboarding.actions.continue")}
        loading={pending}
        disabled={!purpose}
        onPress={onContinue}
      />
      {children}
    </StepScaffold>
  );
}

/** The workspace's name: its logo beside the field, the time zone, where the name came from, then Continue. */
export function NameScreen({
  progress,
  title,
  subtitle,
  agent,
  agentMode,
  onContinue,
  footer,
  children,
  ...name
}: Frame &
  ComponentProps<typeof NameView> & {
    title: string;
    subtitle?: string;
    agent: AgentLookInput;
    agentMode: AgentMode;
    onContinue: () => void;
  }) {
  const { t } = useTranslation();
  return (
    <StepScaffold
      sky="low"
      progress={progress}
      title={title}
      subtitle={subtitle}
      stepKey="name"
      agent={agent}
      agentMode={agentMode}
      footer={footer}
    >
      <NameView {...name} />
      <StepAction
        spaced
        label={t("onboarding.actions.continue")}
        loading={name.pending}
        disabled={!name.name.trim()}
        onPress={onContinue}
      />
      {children}
    </StepScaffold>
  );
}

/** The work the first agent does: the areas' agents on the sky, "Ask your AI", the areas and "Other". */
export function AreaScreen({
  progress,
  working,
  footer,
  children,
  ...area
}: Frame & ComponentProps<typeof AreaView> & { working: FirstArea | null }) {
  const { t } = useTranslation();
  return (
    // The usual sky: the crew stands the screen's width, and on the low one its first face met the bar's back.
    <StepScaffold
      progress={progress}
      title={t("onboarding.areas.title")}
      stepKey="area"
      hero={<AreaCrew areas={area.areas} working={working} />}
      footer={footer}
    >
      <AreaView {...area} />
      {children}
    </StepScaffold>
  );
}

/** What meeting the first agent says: its title and line, and what its apps' list asks. */
export function agentWords(
  t: TFunction,
  f: {
    /** The work it was made for; null for "Other" or one the person's AI proposed. */
    area: FirstArea | null;
    name: string;
    org: string;
    /** "Other" before its agent exists. */
    making: boolean;
    /** What it does, for one not made for an area: the AI's first task, its role, or what "Other" said. */
    does: string | null;
  },
): { title: string; lead: string | null; label: string } {
  const def = f.area ? FIRST_AREAS[f.area] : null;
  const who = agentGrammar(f.name);
  if (def)
    return {
      title: t(`onboarding.areas.list.${def.id}.heading`, { name: f.name, org: f.org }),
      lead: t(`onboarding.areas.list.${def.id}.does`, { org: f.org, ...who }),
      label: t(`onboarding.areas.list.${def.id}.connect`, who),
    };
  return {
    title: f.making ? t("onboarding.meet.customTitle") : f.name,
    lead: f.making ? null : f.does,
    label: t("onboarding.meet.apps", who),
  };
}

/**
 * Meeting the first agent: its portrait on its own sky (a wall of faint faces behind it), what it does, its apps with
 * Connect, and Continue at the bottom.
 */
export function AgentScreen({
  progress,
  agent,
  mode,
  title,
  lead,
  making,
  ready,
  pending,
  onContinue,
  children,
  ...view
}: Frame &
  Omit<ComponentProps<typeof AgentView>, "agentColor" | "busy"> & {
    agent: StepAgent;
    mode: AgentMode;
    title: string;
    lead: string | null;
    making: boolean;
    /** Continue may go: "Other" named and said. */
    ready: boolean;
    pending: boolean;
    onContinue: () => void;
  }) {
  const { t } = useTranslation();
  return (
    <StepScaffold
      sky="tall"
      scene={<MeetScene color={agent.look.color} />}
      hero={<MeetHero agent={agent} mode={mode} />}
      progress={progress}
      title={title}
      {...(lead ? { subtitle: lead } : {})}
      stepKey={making ? "agent-new" : "agent"}
      toolbar={making}
      footer={
        <StepAction
          label={t("onboarding.actions.continue")}
          loading={pending && view.connecting === null}
          disabled={!ready || view.connecting !== null}
          onPress={onContinue}
        />
      }
    >
      <AgentView {...view} agentColor={agent.look.color} busy={pending} />
      {children}
    </StepScaffold>
  );
}

/** What the plan step says: who the team starts with, and why the agent sleeps meanwhile. */
export function planWords(
  t: TFunction,
  f: { area: FirstArea | null; name: string; org: string; personal: boolean; mayPay: boolean },
) {
  const who = agentGrammar(f.name);
  const the = t("onboarding.hire.the", who);
  const wakes = t("mobile.onb.wakes", who);
  const paid = t("common.joinSentences", { a: wakes, b: t("connectAi.billingWeb") });
  return {
    title: f.personal
      ? t("onboarding.hire.titlePersonal", { agent: the })
      : t("onboarding.hire.title", { org: f.org, agent: the }),
    agentTitle: f.area ? t(`onboarding.areas.list.${f.area}.heading`, { name: f.name, org: f.org }) : f.name,
    sleepLine: t("mobile.onb.sleepingLine", who),
    // Where the person may pay, the plan is said apart from the AI, as on the web's plan step.
    note: f.mayPay ? t("common.joinSentences", { a: paid, b: t("onboarding.hire.ai") }) : wakes,
  };
}

/**
 * The plan, in words only (App Store 3.1.1): the team's night with its first agent asleep among the places the next
 * ones take, the agent with its apps, and the way in, with when it wakes (and, where the person may pay, where).
 */
export function PlanScreen({
  progress,
  agent,
  places,
  words,
  appsLine,
  pending,
  onEnter,
  children,
}: Frame & {
  agent: StepAgent;
  places: readonly FirstArea[];
  words: ReturnType<typeof planWords>;
  appsLine: string;
  pending: boolean;
  onEnter: () => void;
}) {
  const { t } = useTranslation();
  return (
    <StepScaffold
      sky="tall"
      scene={<NightScene />}
      hero={<NightCrew agent={agent} places={places} />}
      progress={progress}
      title={words.title}
      stepKey="plan"
      footer={
        <>
          <StepAction label={t("mobile.onb.enter")} loading={pending} onPress={onEnter} />
          <StepNote>{words.note}</StepNote>
        </>
      }
    >
      <PlanView agent={agent} agentTitle={words.agentTitle} appsLine={appsLine} sleepLine={words.sleepLine} />
      {children}
    </StepScaffold>
  );
}
