import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InvitationPreview } from "@agenteschat/client";
import {
  endInviteFlow,
  type InviteFlow,
  inviteFlowNow,
  setInviteFlow,
  updateEmailInvite,
  updateLinkInvite,
} from "../../src/features/auth/invite-flow";
import { createScanAccess, type ScanAccess, scanAddressRoute } from "../../src/features/auth/scan-access";
import {
  endSignInFlow,
  newSignInFlowId,
  SIGN_IN_STEP_PATH,
  setSignInFlow,
  signInFlowNow,
  signInStepHref,
  stepDepth,
} from "../../src/features/auth/sign-in-flow";

/*
 * The screens before the app (signing in, an invitation's link, a new password's, a connect link, the server and the
 * QR scanner) on real navigation: each step a screen pushed on the native stack, the system's back (the bar's button,
 * the edge swipe) going to the one before, never a back drawn on the sky. The one exception is the sign-in's own
 * stages (the e-mail, the password, the name), which come in place on one screen with the keyboard up, its bar's back
 * (and Android's) going one stage back. What those screens do is drawn in `before-the-app.test.tsx`.
 */

const ROOT = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const flat = (path: string) => read(path).replace(/\s+/g, " ");
const AUTH = "src/features/auth";
const PAGES = "app/(auth)/(pages)";

describe("signing in: the e-mail, the password and the name on one screen, each rarer step on a screen of its own", () => {
  test("every pushed step has its route, pushed with what the e-mail found out under the flow's id", () => {
    expect(existsSync(join(ROOT, PAGES, "sign-in.tsx"))).toBe(false);
    expect(existsSync(join(ROOT, PAGES, "sign-in/index.tsx"))).toBe(true);
    for (const path of Object.values(SIGN_IN_STEP_PATH)) {
      const file = join(ROOT, PAGES, `${path.slice(1)}.tsx`);
      expect({ path, exists: existsSync(file) }).toEqual({ path, exists: true });
    }
    // The e-mail, the password and the name are the sign-in's own screen, never routes of their own.
    for (const step of ["email", "password", "name"])
      expect({ step, exists: existsSync(join(ROOT, PAGES, `sign-in/${step}.tsx`)) }).toEqual({ step, exists: false });
    expect(signInStepHref("social", "f1", 1)).toEqual({
      pathname: "/sign-in/social",
      params: { flow: "f1", depth: "1" },
    });
    expect(signInStepHref("forgot", "f1", 2, "password")).toEqual({
      pathname: "/sign-in/forgot",
      params: { flow: "f1", depth: "2", from: "password" },
    });
    expect([stepDepth("3"), stepDepth(undefined), stepDepth("x"), stepDepth(["2"]), stepDepth("0")]).toEqual([
      3, 1, 1, 2, 1,
    ]);
  });

  test("what the steps share lives while the e-mail's screen is open, and goes with it", () => {
    const id = newSignInFlowId();
    expect(newSignInFlowId()).not.toBe(id);
    expect(signInFlowNow(id)).toBeNull();
    setSignInFlow(id, { start: "in", email: "ana@example.com", options: null });
    expect(signInFlowNow(id)?.email).toBe("ana@example.com");
    endSignInFlow(id);
    expect(signInFlowNow(id)).toBeNull();
    const screen = flat(`${AUTH}/SignInScreen.tsx`);
    expect(screen).toContain("useEffect(() => () => endSignInFlow(flow), [flow]);");
    expect(screen).toContain(
      'router.push(signInStepHref(step, flow, 1, from === "password" ? "password" : undefined) as never);',
    );
  });
});

describe("an invitation's link: its first screen, and each step pushed over it", () => {
  test("what the steps share is kept under the token while the first screen is open, each kind its own", () => {
    const preview = { email: "ana@example.com", orgName: "Acme" } as InvitationPreview;
    const email: InviteFlow = {
      kind: "email",
      preview,
      name: "",
      nameError: null,
      joinOnSession: false,
      onSigningIn: () => {},
    };
    setInviteFlow("t1", email);
    updateEmailInvite("t1", { name: "Ana" });
    // A link's patch never lands on an email invitation's flow.
    updateLinkInvite("t1", { email: "other@example.com" });
    expect(inviteFlowNow("t1")).toMatchObject({ kind: "email", name: "Ana" });
    expect(inviteFlowNow("t1")).not.toHaveProperty("email");
    endInviteFlow("t1");
    expect(inviteFlowNow("t1")).toBeNull();
    for (const file of ["EmailSteps.tsx", "LinkSteps.tsx"])
      expect({ file, ends: read(`${AUTH}/${file}`).includes("return () => endInviteFlow(token);") }).toEqual({
        file,
        ends: true,
      });
  });
});

describe("the server's address and the QR scanner", () => {
  test("manual entry goes to the right address form even when the scanner opened directly", () => {
    expect(scanAddressRoute("/scan")).toBe("/server");
    expect(scanAddressRoute("/me/scan")).toBe("/me/team-server");
  });

  test("the camera needs a real grant and a failed read can be retried without a system prompt", async () => {
    const states: ScanAccess[] = [];
    const answers = [
      { granted: false, canAskAgain: true },
      { granted: false, canAskAgain: false },
      { granted: true, canAskAgain: false },
    ];
    const access = createScanAccess(
      {
        getCameraPermissionsAsync: async () => {
          const answer = answers.shift();
          if (!answer) throw new Error("unavailable");
          return answer;
        },
        requestCameraPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
      },
      (value) => states.push(value),
    );
    for (let n = 0; n < 4; n++) {
      access.check();
      await Promise.resolve();
    }
    expect(states).toEqual(["allow", "settings", "camera", "retry"]);
    answers.push({ granted: false, canAskAgain: true });
    access.check("retry");
    await Promise.resolve();
    expect(states.at(-1)).toBe("allow");
  });

  test("a stalled check offers another way in and a late result only counts for the current check", async () => {
    const states: ScanAccess[] = [];
    const pending = Promise.withResolvers<{ granted: boolean; canAskAgain: boolean }>();
    const access = createScanAccess(
      { getCameraPermissionsAsync: () => pending.promise, requestCameraPermissionsAsync: () => pending.promise },
      (value) => states.push(value),
      0,
    );
    access.check();
    await Bun.sleep(10);
    expect(states).toEqual(["retry"]);
    access.cancel();
    access.check();
    await Bun.sleep(10);
    pending.resolve({ granted: true, canAskAgain: false });
    await pending.promise;
    expect(states).toEqual(["retry", "retry", "camera"]);
  });

  test("resuming from the Android prompt waits for the denial, then resuming from Settings reads again", async () => {
    const states: ScanAccess[] = [];
    const prompt = Promise.withResolvers<{ granted: boolean; canAskAgain: boolean }>();
    let reads = 0;
    const access = createScanAccess(
      {
        getCameraPermissionsAsync: async () => {
          reads++;
          return { granted: true, canAskAgain: false };
        },
        requestCameraPermissionsAsync: () => prompt.promise,
      },
      (value) => states.push(value),
      0,
    );
    access.check("ask");
    await Bun.sleep(10);
    access.check();
    expect(reads).toBe(0);
    prompt.resolve({ granted: false, canAskAgain: false });
    await prompt.promise;
    expect(states).toEqual(["retry", "settings"]);
    access.check();
    await Promise.resolve();
    expect(reads).toBe(1);
    expect(states.at(-1)).toBe("camera");
  });

  test("an explicit retry can replace a stalled prompt and ignore its late answer", async () => {
    const states: ScanAccess[] = [];
    const prompt = Promise.withResolvers<{ granted: boolean; canAskAgain: boolean }>();
    const access = createScanAccess(
      {
        getCameraPermissionsAsync: async () => ({ granted: false, canAskAgain: false }),
        requestCameraPermissionsAsync: () => prompt.promise,
      },
      (value) => states.push(value),
    );
    access.check("ask");
    access.check("retry");
    await Promise.resolve();
    prompt.resolve({ granted: true, canAskAgain: true });
    await prompt.promise;
    expect(states).toEqual(["settings"]);
  });
});
