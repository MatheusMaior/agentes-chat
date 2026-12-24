import { describe, expect, test } from "bun:test";
import { phoneRail } from "@agenteschat/client/lib/onboarding";
import {
  endOnboarding,
  firstRunReturn,
  isPushedStep,
  isRootPage,
  nextStep,
  ONBOARDING_ROUTE,
  onboardingNow,
  openOnboarding,
  stepHref,
  stepsBetween,
  updateOnboarding,
} from "../../src/features/onboarding/draft";

/*
 * The first run is real navigation (ADR 0162): each step a screen of its own pushed on the native stack, the system's
 * back (its button and the edge swipe) going to the step before, the answers the steps share in a small store.
 */
describe("the first run's steps are screens on the stack", () => {
  test("each step has its own address, and only the phone's steps are pushed", () => {
    expect(stepHref("area")).toBe(`${ONBOARDING_ROUTE}/area`);
    expect(["name", "area", "agent", "plan"].every(isPushedStep)).toBe(true);
    for (const other of ["purpose", "business", "team", "ai", "people", "", undefined, ["agent"]])
      expect({ other, pushed: isPushedStep(other) }).toEqual({ other, pushed: false });
    // The app's start has nothing under it to go back to: only its own param says so.
    expect(isRootPage({ root: "1" })).toBe(true);
    expect(isRootPage({})).toBe(false);
    expect(isRootPage(undefined)).toBe(false);
  });

  test("a visit picked up again has the steps before it under it; Continue pushes the next one", () => {
    const rail = (f: { held: boolean; personal?: boolean }) =>
      phoneRail({
        orgId: "o1",
        standing: f.held ? { state: "hold", reason: "payment" } : undefined,
        billingUrl: null,
        agent: false,
        personal: f.personal ?? false,
      }).steps;
    const team = rail({ held: true });
    expect(team).toEqual(["name", "area", "agent", "plan"]);
    // Left at the agent's step: the work goes over the name, then the agent, so back walks them.
    expect(stepsBetween(team, "name", "agent")).toEqual(["area", "agent"]);
    expect(stepsBetween(team, "name", "plan")).toEqual(["area", "agent", "plan"]);
    // A personal workspace has no name: its first page is the work, the rest over it.
    const personal = rail({ held: true, personal: true });
    expect(personal).toEqual(["area", "agent", "plan"]);
    expect(stepsBetween(personal, "area", "plan")).toEqual(["agent", "plan"]);
    // Nothing to push when it is at its first page, or opens now.
    expect(stepsBetween(team, "name", "name")).toEqual([]);
    expect(stepsBetween(team, "name", "open")).toEqual([]);
    expect(nextStep(team, "name")).toBe("area");
    expect(nextStep(team, "agent")).toBe("plan");
    // No plan to wait for: after the agent, the workspace opens instead of another step.
    expect(nextStep(rail({ held: false }), "agent")).toBeNull();
  });

  test("a sign-in coming back to the first run opens no screen of its own", () => {
    // The mailbox's return has no screen: the browser session hands it to the step, always.
    expect(firstRunReturn("agenteschat://first-run/return?mail=connected&account=a1", false)).toBe(true);
    expect(firstRunReturn("/first-run/return?mail=failed", true)).toBe(true);
    // An app's sign-in is the workspace's screen: swallowed only while a first run is open.
    expect(firstRunReturn("agenteschat://connectors/oauth?state=s&code=c", true)).toBe(true);
    expect(firstRunReturn("agenteschat://connectors/oauth?state=s&code=c", false)).toBe(false);
    // Anything else goes where it goes.
    for (const path of ["agenteschat://chat/c1", "/connectors", "agenteschat://first-run", "/connectors/oauthx"])
      expect({ path, swallowed: firstRunReturn(path, true) }).toEqual({ path, swallowed: false });
  });

  test("the answers live while the flow does: a page ends only its own, and says how it ended", () => {
    const leave = () => {};
    const first = openOnboarding({ another: null, leave });
    updateOnboarding({ name: "Acme", purpose: "team" });
    expect(onboardingNow()).toMatchObject({ id: first.id, name: "Acme", purpose: "team", finishing: false });
    // A flow opened meanwhile (back from one and in again before its page slid away) isn't ended by the old page.
    const second = openOnboarding({ another: "Old", leave: null });
    expect(endOnboarding(first.id)).toBeNull();
    expect(onboardingNow()?.id).toBe(second.id);
    updateOnboarding({ finishing: true });
    expect(endOnboarding(second.id)).toMatchObject({ id: second.id, finishing: true });
    expect(onboardingNow()).toBeNull();
    // Nothing changes once it has ended.
    updateOnboarding({ name: "Late" });
    expect(onboardingNow()).toBeNull();
  });
});
