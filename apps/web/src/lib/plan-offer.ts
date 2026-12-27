import { useApi, useAuthConfig } from "@agenteschat/client";
import { openingOfferOf, type PlanChoice, planOfferOf } from "@agenteschat/client/lib/billing";
import { useQuery } from "@tanstack/react-query";

/** How long the plan list may take: past it the onboarding names no plan rather than wait. */
const PLANS_WAIT_MS = 4000;

/** The billing service's answer at `url`, or null when it has none or can't give it in time. */
async function readBilling(url: string, init?: RequestInit) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(PLANS_WAIT_MS) });
  return res.ok ? ((await res.json()) as unknown) : null;
}

/**
 * The plan the onboarding offers (or the one `key` names, a paid return's), read by the browser from the billing service's public plan list in the person's
 * language: this server never names a plan nor a price (ADR 0079 §6). `offer` is null without a billing service, and
 * when the list can't be read in time: the onboarding then names no plan. `loading` while the list is on its way.
 * `alone`: a personal workspace, offered the plan for one person. `choice`: the plan picked before signing up, which the
 * onboarding opens on (`openingOfferOf`).
 */
export function usePlanOffer(
  locale: string,
  {
    key,
    alone = false,
    choice = null,
    enabled = true,
  }: { key?: string; alone?: boolean; choice?: PlanChoice | null; enabled?: boolean } = {},
) {
  const billingUrl = useAuthConfig().data?.billingUrl ?? null;
  const plans = useQuery({
    queryKey: ["planOffer", billingUrl, locale],
    queryFn: () => readBilling(`${billingUrl?.replace(/\/+$/, "")}/plans.json?locale=${encodeURIComponent(locale)}`),
    select: (json: unknown) => (key ? planOfferOf(json, key) : openingOfferOf(json, choice, alone)),
    enabled: billingUrl !== null && enabled,
    retry: 0,
    staleTime: 10 * 60_000,
  });
  // Not asked for: no plan, even from the list another caller already read.
  return { offer: enabled ? (plans.data ?? null) : null, loading: plans.isLoading };
}

/**
 * What the billing service answers for this workspace and person, in the person's language: what it takes off each plan
 * (`planDiscountOf`), the decision Checkout's coupon follows, and the plan picked before signing up (`planChoiceOf`).
 * Read at the address this server seals for the workspace (`orgs.billingOffer`, ADR 0079), with the browser's cookies:
 * before its first billing link, the workspace is nobody's referral yet, and only the billing service's own cookies know
 * the link the person came by and the plan they picked. Null without a billing service and for whoever doesn't manage
 * billing (`enabled` false).
 */
export function useBillingAnswer(orgId: string | null, locale: string, enabled: boolean) {
  const api = useApi();
  const billingUrl = useAuthConfig().data?.billingUrl ?? null;
  const offer = useQuery({
    queryKey: ["planDiscount", billingUrl, orgId, locale],
    queryFn: async () => {
      const url = new URL((await api.orgs.billingOffer(orgId as string)).url);
      url.searchParams.set("locale", locale);
      return readBilling(url.href, { credentials: "include" });
    },
    enabled: billingUrl !== null && orgId !== null && enabled,
    retry: 0,
    staleTime: 10 * 60_000,
  });
  return { answer: offer.data ?? null, loading: offer.isLoading };
}
