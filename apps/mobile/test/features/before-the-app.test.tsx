import { describe, expect, test } from "bun:test";
import type { AuthConfig, InvitationPreview, SignInOptions } from "@agenteschat/client";
import {
  asked,
  controls,
  field,
  phone,
  press,
  pressable,
  Stacked,
  seedState,
  session,
  settle,
  show,
  swipeBack,
  type,
  words,
} from "../render";

const { SignInScreen } = await import("../../src/features/auth/SignInScreen");
const { NoPasswordStep, SocialStep, EmailCodeStep } = await import("../../src/features/auth/SignInSteps");
const { ResetPasswordScreen } = await import("../../src/features/auth/ResetPasswordScreen");
const { default: InviteRoute } = await import("../../app/invite/[token]/index");
const { inviteFlowNow, updateEmailInvite } = await import("../../src/features/auth/invite-flow");
const { InviteCode, InviteNewPassword, InviteYou } = await import("../../src/features/auth/InviteSteps");

const ADDRESS = "ana@example.com";
const ANA = { id: "u-ana", name: "Ana", email: ADDRESS };
const NETWORK = "No connection. Check the internet and try again.";

/** Nobody signed in, on a server with these ways in. */
const signedOut = (authConfig: Partial<AuthConfig> = {}) => {
  const state = seedState();
  state.me = null;
  state.authConfig = { passwordReset: true, ...authConfig };
  return state;
};

describe("a new password's link", () => {
  const PASSWORD = "Create a password";
  const reset = async (answer: typeof session.answer = null, state = signedOut()) => {
    await show(<ResetPasswordScreen token="t1" />, { state });
    session.answer = answer;
    await type(PASSWORD, "brand-new-secret");
    await press("Save and sign in");
  };

  test.each(["INVALID_TOKEN", "USER_NOT_FOUND"])("refused with %s, it expired: how to get another", async (code) => {
    await reset(() => ({ status: 400, code }));
    expect(words()).toContain("This link expired.");
    expect(words()).toContain("sign in and choose Forgot my password");
    expect(controls()).toEqual(["Go to sign in"]);
    await press("Go to sign in");
    expect(phone.opened).toEqual(["/sign-in"]);
  });

  test.each([
    ["the server failing", () => ({ status: 500 }), "Something went wrong. Try again."],
    ["too many tries", () => ({ status: 429 }), "Too many tries. Wait a few minutes and try again."],
    ["no answer", () => ({ status: 0 }), NETWORK],
    ["no connection", () => Promise.reject(new TypeError("Network request failed")), NETWORK],
    ["a fault in the app", () => Promise.reject(new Error("broken")), "Something went wrong. Try again."],
  ])("%s keeps the form and the password typed, and says so", async (_, answer, said) => {
    await reset(answer);
    expect(words()).toContain(said);
    expect(words()).not.toContain("expired");
    expect(field(PASSWORD).value).toBe("brand-new-secret");
    expect(pressable("Save and sign in")).not.toBeNull();
  });

  test("changed, it goes on to the sign-in", async () => {
    await reset();
    expect(session.asked).toEqual([["resetPassword", { newPassword: "brand-new-secret", token: "t1" }]]);
    expect(words()).toContain("Password changed.");
    await press("Go to sign in");
    expect(phone.opened).toEqual(["/sign-in"]);
  });

  test("Not now leaves for the sign-in, or for the app when signed in; not while it saves", async () => {
    await show(<ResetPasswordScreen token="t1" />, { state: signedOut() });
    await press("Not now");
    expect(phone.opened).toEqual(["/sign-in"]);
    await reset(() => new Promise(() => {}));
    expect(pressable("Not now")).toBeNull();
    await show(<ResetPasswordScreen token="t1" />);
    await press("Not now");
    expect(phone.opened).toEqual(["/"]);
  });
});

describe("signing in", () => {
  test("on a server the app runs on a computer, its owner's way in comes with the email, only to sign in", async () => {
    const state = signedOut({ ownerOnItsComputer: true });
    await show(<SignInScreen start="in" />, { state });
    expect(words()).toContain("Set up this server on your computer?");
    await press("Scan QR code");
    expect(phone.opened).toEqual(["/scan"]);
    await show(<SignInScreen start="up" />, { state });
    expect(words()).not.toContain("Set up this server");
    expect(pressable("Scan QR code")).toBeNull();
    await show(<SignInScreen start="in" />, { state: signedOut() });
    expect(words()).not.toContain("Set up this server");
    expect(pressable("Scan QR code")).toBeNull();
  });

  const steps = {
    "/sign-in/no-password": NoPasswordStep,
    "/sign-in/social": SocialStep,
    "/sign-in/email-code": EmailCodeStep,
  };
  /** Signs in with an address whose account has no password. */
  const passwordless = async (config: Partial<AuthConfig>, providers: SignInOptions["providers"] = []) => {
    // An iPhone offers the other providers only where Apple's is on.
    const state = signedOut({ socialProviders: { google: false, github: true, apple: true }, ...config });
    state.signInOptions = { account: true, password: false, providers, canSignUp: false };
    await show(<Stacked first={<SignInScreen start="in" />} screens={steps} />, { state });
    await type("Email", ADDRESS);
    await press("Continue");
  };

  describe.each([
    ["no provider", [], "Send a code"],
    ["GitHub", ["github"], "Email me a code instead"],
  ] as [string, SignInOptions["providers"], string][])("an account with no password and %s", (_, providers, send) => {
    test("gets a code at its address, and that code signs it in", async () => {
      await passwordless({}, providers);
      await press(send);
      expect(session.asked).toEqual([["/sign-in/email-code/send", { email: ADDRESS }]]);
      expect(words()).toContain("Type the code I emailed you.");
      await type("Code from the email", "123456");
      expect(session.asked.at(-1)).toEqual(["/sign-in/email-code", { email: ADDRESS, code: "123456" }]);
    });

    test("a code sent a moment ago still stands; another refusal is said and goes nowhere", async () => {
      await passwordless({}, providers);
      session.answer = () => ({ status: 500 });
      await press(send);
      expect(words()).toContain("Something went wrong. Try again.");
      session.answer = () => ({ status: 429, code: "reauth.code_wait" });
      await press(send);
      expect(words()).toContain("Type the code I emailed you.");
    });
  });

  test.each([
    ["a provider this server lacks", ["google"], "This account has no password yet."],
    ["no provider", [], "This account signs in from the agentes.chat app."],
  ] as [string, SignInOptions["providers"], string][])(
    "where no email goes out, an account with %s scans the code a signed-in computer shows",
    async (_, providers, title) => {
      await passwordless({ passwordReset: false }, providers);
      expect(words()).toContain(title);
      expect(words()).toContain("On a computer where you're signed in, click your name");
      expect(controls()).toEqual(["Scan QR code", "Use another email"]);
      await press("Scan QR code");
      expect(phone.opened.at(-1)).toBe("/scan");
    },
  );
});

/** What the three ways to make an account have in common: a name and a password. */
const LOOKS_LIKE_ONE = "That looks like a password. Your name goes here.";
const SAME = "Is this your name? It's the same as the password you typed.";
const TYPED = "S3cret-pass!";

describe("making an account", () => {
  test("a password typed as the name makes none: said beside the name, the password cleared", async () => {
    await show(<SignInScreen start="up" email={ADDRESS} />, { state: signedOut() });
    await type("Your name", TYPED);
    expect(words()).toContain(LOOKS_LIKE_ONE);
    await type("Create a password", TYPED);
    await press("Create account");
    expect(words()).toContain(SAME);
    expect(field("Create a password").value).toBe("");
    expect(session.asked).toEqual([]);
    await type("Your name", "Ana");
    await type("Create a password", TYPED);
    await press("Create account");
    expect(session.asked).toMatchObject([["signUp", { name: "Ana", email: ADDRESS, password: TYPED }]]);
  });
});

describe("an invitation's link, signed out", () => {
  const TOKEN = "00000000-0000-4000-8000-0000000000aa";
  const INVITED: InvitationPreview = { orgName: "Acme", email: ADDRESS, role: "member" };
  const LINK: InvitationPreview = { ...INVITED, kind: "link", email: "" };
  const open = async (preview: InvitationPreview, config: Partial<AuthConfig> = {}) => {
    const state = signedOut(config);
    state.previews = { [TOKEN]: preview };
    await show(
      <Stacked
        first={<InviteRoute />}
        screens={{
          "/invite/[token]/new-password": InviteNewPassword,
          "/invite/[token]/code": InviteCode,
          "/invite/[token]/you": InviteYou,
        }}
      />,
      { state, params: { token: TOKEN } },
    );
    return state;
  };
  /** The sign-up's answer: signed in. */
  const letIn = (state: ReturnType<typeof seedState>) => () => {
    session.user = ANA;
    const { me } = seedState();
    state.me = me && { ...me, user: { ...me.user, ...ANA, locale: "en", localeAuto: false } };
    return null;
  };

  test("the new address's password is made on its own screen; the first one then joins, once", async () => {
    const state = await open(INVITED);
    await type("Your name", "Ana");
    await press("Continue");
    await type("Create a password", TYPED);
    session.answer = letIn(state);
    await press("Join Acme");
    await settle(8);
    expect(session.asked).toMatchObject([["signUp", { name: "Ana", email: ADDRESS }]]);
    expect(phone.back).toBe(1);
    expect(asked(state, "orgs.acceptInvitation")).toHaveLength(1);
  });

  test.each([
    ["GitHub", { exists: true, password: false, providers: ["github"] }],
    ["Apple", { exists: false, password: false, providers: [] }],
  ] as const)("signed in with %s from it, the person joins, once", async (provider, account) => {
    const state = await open(
      { ...INVITED, account: { ...account, providers: [...account.providers] } },
      { socialProviders: { google: false, github: true, apple: true } },
    );
    session.answer = letIn(state);
    await press(`Continue with ${provider}`);
    await session.read();
    await settle(8);
    expect(asked(state, "orgs.acceptInvitation")).toHaveLength(1);
  });

  test("a session that came some other way joins nothing: the invitation waits for a tap", async () => {
    const state = await open({ ...INVITED, account: { exists: true, password: true, providers: [] } });
    session.answer = () => ({ status: 401 });
    await type("Password", "not-this-one");
    await press("Join Acme");
    letIn(state)();
    await session.read();
    await settle(8);
    expect(asked(state, "orgs.acceptInvitation")).toEqual([]);
  });

  test.each(["back", "session"])("the first screen joins once signed in and back on top: %s first", async (first) => {
    const state = await open(INVITED);
    await type("Your name", "Ana");
    await press("Continue");
    const step = inviteFlowNow(TOKEN);
    if (step?.kind === "email") step.onSigningIn();
    updateEmailInvite(TOKEN, { joinOnSession: true });
    const signIn = async () => {
      letIn(state)();
      await session.read();
      await settle(8);
    };
    const [sooner, later] = first === "back" ? [swipeBack, signIn] : [signIn, swipeBack];
    await sooner();
    expect(asked(state, "orgs.acceptInvitation")).toEqual([]);
    await later();
    await settle(8);
    expect(asked(state, "orgs.acceptInvitation")).toHaveLength(1);
  });

  test("a password typed as the name goes back to the name, which says so until it changes", async () => {
    await open(INVITED);
    await type("Your name", TYPED);
    expect(words()).toContain(LOOKS_LIKE_ONE);
    await press("Continue");
    await type("Create a password", TYPED);
    await press("Join Acme");
    expect(session.asked).toEqual([]);
    expect(phone.back).toBe(1);
    expect(field("Your name").value).toBe(TYPED);
    expect(words()).toContain(SAME);
    await type("Your name", "Ana");
    expect(words()).not.toContain(SAME);
  });

  /** Asks to join by the workspace's link, up to who the person is. */
  const proven = async () => {
    const state = await open(LINK);
    await type("Your email", ADDRESS);
    await press("Continue");
    await type("Code from the email", "123456");
    return state;
  };

  test("the address proven, the person's screen takes the code's place: back from it is the email", async () => {
    await proven();
    expect(field("Your name").value).toBe("");
    await swipeBack();
    expect(field("Your email").value).toBe(ADDRESS);
  });

  test("a password typed as the name asks nothing: said there, the password cleared", async () => {
    const state = await proven();
    await type("Your name", TYPED);
    expect(words()).toContain(LOOKS_LIKE_ONE);
    await type("Create a password", TYPED);
    await press("Ask to join");
    expect(words()).toContain(SAME);
    expect(field("Create a password").value).toBe("");
    expect(asked(state, "invites.ask")).toEqual([]);
  });

  test("asked, the person's screen closes and the first one waits for the answer", async () => {
    const state = await proven();
    state.claims = [{ status: "pending" }];
    await type("Your name", "Ana");
    await type("Create a password", TYPED);
    await press("Ask to join");
    expect(asked(state, "invites.ask")).toMatchObject([[TOKEN, { name: "Ana", email: ADDRESS, code: "123456" }]]);
    expect(phone.back).toBe(1);
    expect(pressable("Ask to join")).toBeNull();
    expect(words()).toContain("Waiting for an admin at Acme");
  });
});
