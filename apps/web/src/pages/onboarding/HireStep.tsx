import { type PlanDiscount, type PlanOffer, planLine } from "@agenteschat/client/lib/billing";
import { type FirstArea, nextAreas } from "@agenteschat/client/lib/first-areas";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  Button,
  Chip,
  Dialog,
  DialogFooter,
  HintLine,
  Icon,
  PixelSky,
  Spinner,
  teamGround,
  teamSky,
} from "@agenteschat/ui";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOpenBilling } from "@/components/BillingLinkButton";
import { analytics } from "@/lib/analytics";
import { AREA_ICON } from "./areas";
import { Box, type ShellFace, WayOut } from "./Shell";
import "./hire-step.css";

/*
 * The plan step (ADR 0162, amended by ADR 0264's addendum of 2026-11-27) of a workspace waiting for its first plan
 * (agentes.chat Cloud, ADR 0079): the first agent asleep at night in the middle of the places the next ones can take,
 * one line of what it delivers today (the plan's own line says agents have no limit), then the plan picked before
 * signing up, on its period, else the one the billing service recommends: its name and price on one line, what a year
 * is billed when it is yearly, what the billing service takes off it for this workspace (the plan's own price struck
 * before the lowered one, a green chip after the name says how much off and for how long, and the fine line that
 * Checkout applies it, as the site and the billing service's own pages show it), what it includes, and the way to every
 * plan. "Not now" asks first (without a plan the agent
 * doesn't start), then leaves the plan for later; the button, there and on the step, opens the plan's Checkout. Back
 * from paying (`confirming`), the payment said as received until the hold lifts. The plan's facts are the billing
 * service's list, never this server's.
 */

/**
 * The plan's band: the night sky, the first agent asleep in the middle, and four empty places around it in the kit's
 * empty-slot look (the outer two smaller and fainter), each with another area's icon, joined to it by dotted pixels.
 * Decorative: no words on the sky.
 */
function HireBand({ who, next }: { who: ShellFace; next: readonly FirstArea[] }) {
  const options = useMemo(() => teamSky(0), []);
  const place = (area: FirstArea | undefined, far: boolean) =>
    area && (
      <span className="team-scene__mark team-scene__mark--slot onb-place" data-far={far ? "" : undefined}>
        <Icon name={AREA_ICON[area]} size={far ? 14 : 16} />
      </span>
    );
  const dots = <span className="onb-dots" />;
  return (
    <div className="onb-pass" aria-hidden="true">
      <div className="team-scene onb-pass__sky">
        <PixelSky options={options} />
        <div className="team-scene__row onb-grow">
          {place(next[0], true)}
          {next[0] && dots}
          {place(next[1], false)}
          {next[1] && dots}
          <span className="team-scene__agent" data-lead="" style={{ "--i": 0 } as CSSProperties}>
            <AgentAvatar
              name={who.name}
              appearance={who.look}
              size="lg"
              framed={false}
              ground={teamGround(0)}
              state="sleeping"
            />
          </span>
          {next[2] && dots}
          {place(next[2], false)}
          {next[3] && dots}
          {place(next[3], true)}
        </div>
      </div>
    </div>
  );
}

export function HireTeam({
  orgId,
  org,
  agent,
  area,
  offer,
  discount,
  personal,
  confirming,
  skipping,
  onSkip,
  eyebrow,
}: {
  orgId: string;
  /** The workspace's name. */
  org: string;
  /** The first agent. */
  agent: ShellFace;
  /** The work it was made for, when it was made from one: the next places on the sky follow it. */
  area: FirstArea | null;
  offer: PlanOffer | null;
  /** What the billing service takes off that plan for this workspace: its price then follows the plan's own, struck. */
  discount: PlanDiscount | null;
  personal: boolean;
  /** Back from paying: the payment is being confirmed. */
  confirming: boolean;
  /** "Not now" is opening the workspace. */
  skipping: boolean;
  onSkip: () => void;
  eyebrow?: ReactNode;
}) {
  const { t } = useTranslation();
  const hire = useOpenBilling(orgId, "onboarding", offer?.key, offer?.period);
  const allPlans = useOpenBilling(orgId, "onboarding");
  const checkout = () => {
    analytics.track("onboarding_checkout_opened", { plan: offer?.key ?? "any" });
    hire.mutate();
  };
  // "Not now" asks first: without a plan the agent doesn't start, and its first delivery waits.
  const [skipAsk, setSkipAsk] = useState(false);
  const subscribe = offer ? t("onboarding.hire.subscribe", { name: offer.name }) : t("onboarding.hire.subscribeAny");
  const who = agentGrammar(agent.name);
  const the = t("onboarding.hire.the", who);
  const next = nextAreas(personal, area);
  const title = personal
    ? t("onboarding.hire.titlePersonal", { agent: the })
    : t("onboarding.hire.title", { org, agent: the });
  // The people it includes only where people are invited: a personal workspace is its owner's alone.
  const fine = personal
    ? t("onboarding.hire.finePersonal")
    : offer?.people
      ? t("onboarding.hire.fine", { count: offer.people })
      : t("onboarding.hire.fineAny");
  // Only beside the plan's own price, which it strikes.
  const cut = offer?.price ? discount : null;

  return (
    <Box
      cover={<HireBand who={agent} next={next} />}
      eyebrow={eyebrow}
      title={title}
      note={
        confirming ? (
          // Back from paying: the billing service lifts the hold on its next pass, and the next step opens then.
          <span className="onbx__note ac-iconline" role="status">
            <Spinner size={14} />
            <span>{t("standing.billing.paid")}</span>
          </span>
        ) : undefined
      }
      wayOut={
        confirming ? undefined : <WayOut disabled={skipping || hire.isPending} onClick={() => setSkipAsk(true)} />
      }
      acts={
        !confirming && (
          <Button
            variant="primary"
            kbd={["↵"]}
            data-enter=""
            loading={hire.isPending}
            disabled={skipping}
            onClick={checkout}
          >
            {subscribe}
          </Button>
        )
      }
    >
      <Dialog
        open={skipAsk}
        onOpenChange={setSkipAsk}
        title={t("onboarding.flow.plan.skipTitle")}
        description={t("onboarding.flow.plan.skipText", { agent: the })}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button
            loading={skipping}
            disabled={skipping || hire.isPending}
            onClick={() => {
              setSkipAsk(false);
              onSkip();
            }}
          >
            {t("onboarding.flow.plan.skipGo")}
          </Button>
          <Button variant="primary" loading={hire.isPending} disabled={skipping} onClick={checkout}>
            {subscribe}
          </Button>
        </DialogFooter>
      </Dialog>
      <div className="onb-offer">
        <div className="onb-offer__head">
          <span className="onb-offer__name">
            {/* Why the Cloud costs, beside the plan's name: one's own server is free, said here and nowhere louder. */}
            <HintLine name={t("hosting.whyPaid")} hint={t("hosting.whyPaidText")}>
              <b>
                {offer?.period
                  ? planLine(t, offer.name, offer.period)
                  : offer
                    ? t("onboarding.hire.plan", { name: offer.name })
                    : t("onboarding.flow.plan.generic")}
              </b>
            </HintLine>
            {cut && (
              <Chip tone="saving">{t("onboarding.hire.discount", { percent: cut.percent, count: cut.months })}</Chip>
            )}
          </span>
          {offer?.price && (
            <span className="onb-offer__price">
              {cut && (
                <s>
                  <span className="ac-visually-hidden">{t("onboarding.hire.discountWas")} </span>
                  {offer.price}
                </s>
              )}
              <span className="onb-offer__now">
                <b>{cut?.price ?? offer.price}</b>
                <span>{t("onboarding.hire.perMonth")}</span>
              </span>
            </span>
          )}
        </div>
        {offer?.billed && <p className="onb-offer__fine">{offer.billed}</p>}
        {/* In the fine line, not a row of its own: the step keeps its height on a phone. */}
        <p className="onb-offer__fine">
          {cut ? t("common.joinSentences", { a: fine, b: t("onboarding.hire.discountAtCheckout") }) : fine}
        </p>
        {/* The plan is not the AI: a key or an AI plan comes on the next step. */}
        <p className="onb-offer__fine">{t("onboarding.hire.ai")}</p>
        {offer && (
          <button
            type="button"
            className="ac-link onb__link onb-offer__all"
            disabled={allPlans.isPending || skipping}
            onClick={() => {
              analytics.track("onboarding_checkout_opened", { plan: "all" });
              allPlans.mutate();
            }}
          >
            {t("onboarding.flow.plan.all")}
          </button>
        )}
      </div>
    </Box>
  );
}
